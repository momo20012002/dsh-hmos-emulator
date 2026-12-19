import { collectLogFaults, parseLogLines, stripAnsi } from './parsers/devecocli.js'
import { tailText } from './text.js'
import { abortedError, runCli } from './toolchain.js'
import type { LogFault } from './parsers/devecocli.js'
/**
 * Post-deploy verification: answers "did this change work", not "did the build finish".
 *
 * A deploy says build → install → launch succeeded, which is silent about the first frame: an app
 * can install, start and throw on its first screen. Reading that costs the caller two more calls
 * (`hmos_log`, then a screenshot), so this step does both and returns a verdict instead.
 */

/**
 * Stabilisation window before checking. Long enough for a first frame and a first throw, short
 * enough that the call still ends in a round: the point is to save the round-trips, not to wait
 * for a crash that needs minutes to appear.
 */
export const VERIFY_WAIT_MS = 8000
/** The most a caller may ask for: verification must not compete with the deploy's own wall time. */
export const VERIFY_WAIT_MAX_MS = 30000
/** Records read back from the device log; the window is time-based, this only bounds the answer. */
const LOG_TAIL = 400

/** What one verification found. `unknown` is a real answer: it means the check had no evidence. */
export interface VerifyResult {
  verdict: 'pass' | 'fail' | 'unknown'
  /** Fault records from the window: crash evidence and plain E noise alike, newest once each. */
  errors: LogFault[]
  /** Every fault occurrence, including repeats folded into one `errors` entry. */
  errorCount: number
  /** The subset of `errorCount` that is crash evidence; only this decides `fail`. */
  crashCount?: number
  /** Per-tag tally of the window's faults, top five: the noise's shape without all of its lines. */
  errorTags?: Record<string, number>
  /** Path of the capture, or null when no file was produced. */
  screenshot: string | null
  /** Why the capture is missing, so a null path does not read as "the screen was fine". */
  screenshotError?: string
  durationMs: number
  waitMs: number
  /** Parsed hilog records in the window; 0 means the read came back unusable, not clean. */
  logLines: number
  /** How far back the log read looked. */
  windowSec?: number
  /** The app the log was scoped to; absent when the project had no readable bundleName. */
  bundle?: string
  /** Why the verdict came out as it did; without one, any non-pass would read as a silent complaint. */
  reason?: string
}

/**
 * The wait a caller asked for, in milliseconds, clamped to the documented bounds. Seconds are the
 * parameter's unit because a model writing `8` means 8 s here, not 8 ms.
 */
export function verifyWaitOf(value: unknown): { waitMs: number; clamped: boolean } {
  const asked = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isFinite(asked)) return { waitMs: VERIFY_WAIT_MS, clamped: false }
  const askedMs = Math.round(asked * 1000)
  const waitMs = Math.round(Math.max(0, Math.min(VERIFY_WAIT_MAX_MS, askedMs)))
  return { waitMs, clamped: waitMs !== askedMs }
}

/** Sleep that a cancelled call can end early, instead of holding the turn for the whole wait. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      done()
      reject(abortedError())
    }
    timer = setTimeout(() => {
      done()
      resolve()
    }, ms)
    if (signal?.aborted) {
      done()
      reject(abortedError())
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Capture the current screen through the API the failure shots use (`auto-verify-*.png` in the
 * workspace `screenshots/` directory, pruned like every other automatic shot). Called directly
 * rather than through `autoShot` because the failure reason is part of this result, and `autoShot`
 * answers an empty path for both "no CLI" and "the device refused".
 */
async function capture(api: any, device: string, root: string): Promise<{ path: string | null; error?: string }> {
  try {
    const value = await api.screenshot({ device, root, auto: true, label: 'verify' })
    const path = typeof value?.path === 'string' ? value.path : ''
    return path ? { path } : { path: null, error: '截图命令没有返回文件路径' }
  } catch (error) {
    return { path: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Wait, read the deploy's own log window, capture the screen, and answer. Nothing here throws for a
 * failed check: a verification that cannot run reports `unknown` with its reason, because a
 * successful deploy must not be turned into an error by its own evidence gathering.
 */
export async function runDeployVerify(opts: {
  api: any
  device: string
  root: string
  cli: string
  waitMs: number
  /** When the run started, so the log window covers the launch rather than the newest N lines. */
  sinceMs: number
  /** The deployed app, from `AppScope/app.json5`: the log is read per app, never for the whole device. */
  bundle: string
  signal?: AbortSignal
}): Promise<VerifyResult> {
  const started = Date.now()
  const finish = (extra: Partial<VerifyResult>): VerifyResult => ({
    verdict: 'unknown',
    errors: [],
    errorCount: 0,
    screenshot: null,
    waitMs: opts.waitMs,
    logLines: 0,
    ...extra,
    durationMs: Date.now() - started,
  })
  try {
    await sleep(opts.waitMs, opts.signal)
  } catch {
    return finish({ reason: '已取消,未开始检查。' })
  }
  // Without the bundle name the read can only be device-wide, and an idle emulator writes ERROR
  // records of its own every few seconds — a verdict drawn from those would be about the system, not
  // this change. Say so and hand over the screen, which is still evidence.
  if (!opts.bundle) {
    const shot = await capture(opts.api, opts.device, opts.root)
    return finish({
      ...(shot.path ? { screenshot: shot.path } : { screenshot: null, screenshotError: shot.error }),
      reason: '未能从 AppScope/app.json5 读出 bundleName,整机日志里的 ERROR 多半是系统进程的,不能据此判断本次改动。',
    })
  }
  // The window starts at the run, not at "now": by the end of a wait an error thrown during launch
  // can be hundreds of records behind, and `--tail` alone would have lost it.
  const windowSec = Math.min(600, Math.max(10, Math.ceil((Date.now() - opts.sinceMs) / 1000) + 2))
  const r = await runCli(
    [process.execPath, opts.cli, 'log', '--device', opts.device, '--tail', String(LOG_TAIL), '--from', `${windowSec}s`, '--bundle-name', opts.bundle],
    { timeoutMs: 60000, signal: opts.signal },
  )
  if (r.aborted) return finish({ reason: '已取消,未完成检查。', windowSec, bundle: opts.bundle })
  const out = stripAnsi(r.output)
  const shot = await capture(opts.api, opts.device, opts.root)
  const shotFields = shot.path ? { screenshot: shot.path } : { screenshot: null, screenshotError: shot.error }
  if (r.code !== 0) {
    // `--bundle-name` reads the running process, so "no process" after a successful launch is the
    // app having died on its way up — the failure this check exists to catch, not a read failure.
    if (/No running process found/i.test(out)) {
      return finish({
        ...shotFields,
        windowSec,
        bundle: opts.bundle,
        verdict: 'fail',
        errorCount: 1,
        errors: [{ time: '', level: 'crash', tag: '', summary: `部署后设备上找不到 ${opts.bundle} 的进程,疑似启动即退出或崩溃`, count: 1 }],
      })
    }
    const why = r.timedOut ? '超时' : `退出码 ${r.code}`
    return finish({ ...shotFields, windowSec, bundle: opts.bundle, reason: `读取设备日志失败(${why}):${tailText(out, 2) || '无输出'}` })
  }
  const lines = parseLogLines(out)
  // An empty window is not a clean window: the app's own records are frequent, so nothing parsed means
  // the shape of the answer was unusable. Saying "pass" here would be the one failure this check exists to avoid.
  if (lines.length === 0) {
    return finish({ ...shotFields, windowSec, bundle: opts.bundle, reason: `日志窗口内没有可解析的 hilog 行(窗口 ${windowSec}s),这次检查没有依据,不能算通过。` })
  }
  const { faults, total, crashes, byTag } = collectLogFaults(out)
  // Only crash evidence fails the check. A healthy app on an emulator writes an armful of E records
  // from framework internals every launch (measured: 35 for one launch, ~1.9 KB in the result), so
  // "an E line exists" is a statement about the platform, not about this change — and a false `fail`
  // costs the caller a round chasing errors that are not there. With no crash evidence the list is
  // context, so it is folded to the five most telling entries plus a per-tag tally: the shape of the
  // noise survives (which subsystem is shouting, how often) without resending all 35 messages.
  const noiseOnly = crashes === 0 && total > 0
  const tagTally = Object.fromEntries(Object.entries(byTag).sort((a, b) => b[1] - a[1]).slice(0, 5))
  return finish({
    verdict: crashes > 0 ? 'fail' : 'pass',
    errors: noiseOnly ? faults.slice(0, 5) : faults,
    errorCount: total,
    ...(crashes > 0
      ? { crashCount: crashes }
      : noiseOnly
        ? {
            reason: `日志窗口 ${lines.length} 行里有 ${total} 条 E 级记录,没有崩溃特征(F 级或崩溃标记),按框架噪音处理,不改判结论;errors 只列前 5 条,各 tag 次数见 errorTags。`,
            errorTags: tagTally,
          }
        : {}),
    logLines: lines.length,
    windowSec,
    bundle: opts.bundle,
    ...shotFields,
  })
}

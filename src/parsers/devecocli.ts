/**
 * Parse what devecocli prints: ArkTS build errors, deploy stage markers, hilog lines.
 * Pure text parsing - the colour frames and `\r` redraws are stripped before anyone reads it.
 */
/** One ArkTS compiler error from a failed build. */
export interface BuildError { file: string; line: number; column: number; code: string; message: string }

/**
 * Parse the ArkTS error blocks hvigor prints on a failed build. Shape of a failure:
 *   1 ERROR: 10505001 ArkTS Compiler Error
 *   Error Message: Expression expected. At File: C:/…/PanelBody.ets:185:34
 *   COMPILE RESULT:FAIL {ERROR:2 WARN:27}
 * The rollup variant spells its tail "At file:" lower-case on the next line, and writes its header as
 * `> hvigor ERROR: 00305015 Rollup Error` — the count sits after `ERROR:` rather than before it — hence
 * the tolerant tail and the optional leading count.
 */
export function parseBuildErrors(text: string): { errors: BuildError[]; errorCount: number; warnCount: number } {
  const src = String(text || '')
  const errors: BuildError[] = []
  // Both `Error Message:` and `At file:` are still required, which is what keeps an unrelated line that
  // merely contains `ERROR:` from being read as one.
  const re = /(?:^|\n)[^\n]*?\bERROR:\s*(\d+)?\s*[^\n]*\nError Message:\s*([\s\S]*?)\s*At [Ff]ile:\s*([^\n]*?):(\d+)(?::(\d+))?/g
  let m
  while ((m = re.exec(src)) !== null) {
    errors.push({
      file: m[3].trim(),
      line: Number(m[4]),
      column: m[5] ? Number(m[5]) : 0,
      code: (m[1] || '').trim(),
      message: m[2].replace(/\s+/g, ' ').trim(),
    })
  }
  const counts = src.match(/COMPILE RESULT:\w*\s*\{ERROR:(\d+)\s+WARN:(\d+)\}/)
  return { errors, errorCount: counts ? Number(counts[1]) : errors.length, warnCount: counts ? Number(counts[2]) : 0 }
}

/**
 * hvigor prints errors and progress inside colour frames (`\u001b[31m…\u001b[39m`) and redraws
 * progress lines with `\r`. A tool result is read as plain text, so both are removed before the
 * output is parsed or tailed.
 */
export function stripAnsi(text: string): string {
  return String(text || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '')
}

/**
 * The toolchain checks the module's page list against disk while it assembles the entry list, and
 * throws `10906403 … Page '<path>' does not exist.` when the resolved name has no `.ets` file; a
 * routerMap entry whose buildFunction never got emitted fails the same way. That happens before any
 * page is compiled, so the page's own syntax and type errors are never printed and the build log
 * stops at a message that points away from the real problem.
 */
export function pageMissingHint(text: string): string {
  const src = String(text || '')
  if (!/10906403|Page '[^']*' does not exist|buildFunction[^\n]*does not exist|routerMap[^\n]*does not exist/i.test(src)) return ''
  return '工具链在装配入口页清单时找不到页面或它的 buildFunction(报 does not exist):这一步在页面开始编译之前,所以页面自身的语法/类型错误不会被打出来——先按报错里的路径核对页名与文件是否一致(重命名、挪目录、大小写,或页面在另一个 module),再回看页面源码。'
}

/**
 * Furthest deploy stage the output reached, from the stage markers `devecocli run` prints:
 *   `[hvigor build] Running...`      → `Build completed successfully.`
 *   `Installing artifacts to device` → `App installed successfully`
 *   `Launching <bundle>/<ability>...` → `start ability successfully.`
 * A failed run stops at the stage that failed, so the last marker seen is that stage.
 */
export function deployPhase(text: string): 'build' | 'install' | 'launch' {
  const src = String(text || '')
  if (/Launching\s+\S+/.test(src)) return 'launch'
  if (/Installing artifacts/.test(src)) return 'install'
  return 'build'
}

/** What the CLI's own post-launch smoke check reported, with the evidence it named. */
export interface SmokeResult {
  verdict: 'pass' | 'fail_crash' | 'fail_blank'
  /** `crash_log:` path on a crashed launch (FAIL_CRASH only). */
  crashLog?: string
  /** `screenshot:` path on a blank screen (FAIL_BLANK only). */
  screenshot?: string
}

/**
 * Parse the smoke check `devecocli run` performs after launching the app (present since 1.3.4,
 * measured on 1.3.10). It prints, on one line each:
 *   `Smoke: PASS` — or `Smoke: PASS (process check unavailable, smoke skipped)` / `… (screenshot
 *   unavailable, blank check skipped)` when half the check could not run;
 *   `Smoke: FAIL_CRASH` + a reason line + `crash_log: <path>` when the process died;
 *   `Smoke: FAIL_BLANK` + a reason line + `screenshot: <path>` when the screen is blank (pHash).
 * The CLI exits non-zero on a failure; this parse is what lets the tool report *why*, and it keeps
 * the same evidence paths the CLI wrote. Absent output means the check did not run at all.
 */
export function parseSmoke(text: string): SmokeResult | null {
  const src = String(text || '')
  const m = /Smoke:\s*(PASS|FAIL_CRASH|FAIL_BLANK)\b/.exec(src)
  if (m === null) return null
  const verdict = m[1] === 'PASS' ? 'pass' : m[1] === 'FAIL_CRASH' ? 'fail_crash' : 'fail_blank'
  const evidence = (label: string): string | undefined => {
    const hit = new RegExp(`^\\s*${label}:\\s*(.+)$`, 'm').exec(src)
    return hit === null ? undefined : hit[1].trim()
  }
  const crashLog = verdict === 'fail_crash' ? evidence('crash_log') : undefined
  const screenshot = verdict === 'fail_blank' ? evidence('screenshot') : undefined
  return {
    verdict,
    ...(crashLog ? { crashLog } : {}),
    ...(screenshot ? { screenshot } : {}),
  }
}

/** One hilog line, split into the fields a developer filters by. */
export interface LogLine { time: string; level: string; tag: string; message: string }

/** One fault line from a device log: an ERROR/FATAL record, or a crash line hilog could not parse. */
export interface LogFault { time: string; level: string; tag: string; summary: string; count: number }

/**
 * Markers of a crash report. hilog prints these as plain text between records, so `parseLogLines`
 * drops them — and they are exactly the lines a deploy check must not lose. Kept to words no
 * ordinary record carries: `error` alone appears in tag names and progress lines.
 */
const CRASH_MARK = /\b(?:SIGSEGV|SIGABRT|SIGBUS|SIGILL|JS Crash|jscrash|Uncaught|Fault thread|App died|Crash reason|TypeError|ReferenceError)\b/i

/**
 * Collect what went wrong after a deploy: every ERROR (E) and FATAL (F) record, plus crash lines
 * parsed records cannot carry. `count` folds repeats of one message, because a crash loop would
 * otherwise fill the whole list with copies of one line; `total` still counts every occurrence.
 *
 * `crashes` is the subset that means the app died or threw uncaught: F records and anything carrying
 * a crash marker. A plain E record is not evidence of that — measured on an emulator, a healthy app
 * writes 35 E records of framework noise per launch (`CONCUR apply qos failed`, `WMS root is null`,
 * `Ace ConfigParserBase read system file failed`), so counting those would report every healthy
 * deploy as a failure. They stay in `faults` as context; only `crashes` decides the verdict.
 */
export function collectLogFaults(text: string, limit = 20): { faults: LogFault[]; total: number; crashes: number; byTag: Record<string, number> } {
  const faults: LogFault[] = []
  const at = new Map<string, number>()
  const byTag: Record<string, number> = {}
  let total = 0
  let crashes = 0
  const push = (fault: Omit<LogFault, 'count'>, crash: boolean) => {
    total += 1
    if (crash) crashes += 1
    // Counted before the fold and before the cap: the per-tag totals have to cover every record, or
    // a caller folding the list would under-report what the window actually held.
    const tag = fault.tag || 'crash'
    byTag[tag] = (byTag[tag] ?? 0) + 1
    const key = `${fault.level}|${fault.summary}`
    const seen = at.get(key)
    if (seen !== undefined) {
      faults[seen].count += 1
      return
    }
    if (faults.length >= limit) return
    at.set(key, faults.length)
    faults.push({ ...fault, count: 1 })
  }
  for (const raw of String(text || '').split(/\r?\n/)) {
    if (!raw.trim()) continue
    const [line] = parseLogLines(raw)
    if (line) {
      const marked = CRASH_MARK.test(line.message)
      if (line.level === 'E' || line.level === 'F' || marked) {
        push({ time: line.time, level: line.level, tag: line.tag, summary: line.message.slice(0, 300) }, line.level === 'F' || marked)
      }
      continue
    }
    if (CRASH_MARK.test(raw)) push({ time: '', level: 'crash', tag: '', summary: raw.trim().slice(0, 300) }, true)
  }
  return { faults, total, crashes, byTag }
}

/**
 * Parse hilog lines. Line format:
 *   `09-13 21:49:14.737 10388 10388 W C02c02/PARAM: SystemReadParam failed!…`
 * `tag` is the part after the domain slash (`PARAM`), which is the name callers know.
 * Lines that do not match (devecocli's progress line, wrapped continuations) are dropped.
 */
export function parseLogLines(text: string): LogLine[] {
  const out: LogLine[] = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = raw.match(/^\s*(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+(\d+)\s+(\d+)\s+([DIWEF])\s+(\S+?):\s?(.*)$/)
    if (!m) continue
    const domainTag = m[5]
    out.push({
      time: m[1],
      level: m[4],
      tag: domainTag.includes('/') ? domainTag.slice(domainTag.lastIndexOf('/') + 1) : domainTag,
      message: m[6].trim(),
    })
  }
  return out
}

/**
 * Lines the CLI adds to an answer that are not part of it: the version notice
 * (`New docs version 1.3.10 available, run 'devecocli docs update' to upgrade`), and — while the doc
 * set is fetched on demand — a `Documentation is being prepared…` / `Documentation ready` pair.
 * Measured on 1.3.10: every command appends the notice, and a `docs search --limit 1` answered with
 * it as a *second entry* until this filter existed. Colour frames go with it.
 *
 * The notice comes in two wordings, and both must match: `New version 1.3.5 available, run
 * devecocli update to upgrade` (what `emulator list` appends) and `New cli version 1.3.13-alpha
 * available…` (what `ui window list` appended on 11-23, not caught by `new (docs )?version`).
 */
const CLI_NOTICE = /^(?:-?\s*documentation is being prepared|[-√✓]\s*documentation ready|new (?:\w+ )?version\b.*\bavailable)/i

/** One CLI answer with its own notices and colour frames removed. */
export function stripCliNotices(text: string): string {
  return stripAnsi(String(text ?? ''))
    .split(/\r?\n/)
    .filter((line) => !CLI_NOTICE.test(line.trim()))
    .join('\n')
}


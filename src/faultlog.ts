import { isAbsolute, resolve } from 'node:path'
import { readdirSync, statSync } from 'node:fs'
import { stripCliNotices } from './parsers/devecocli.js'
import { tailText } from './text.js'
import { runCli } from './toolchain.js'
/**
 * Local fault-log analysis: hand one file to the CLI and get a compact report back.
 *
 * Measured on devecocli 1.3.10 with a 27 625-byte jscrash: `--format report` answers 294 characters.
 * That is the whole point — reading the file into the conversation costs ~50x more, so one call
 * that returns a report replaces "pull the log, read it, work out what it says".
 */

/** One analysis, as the tools surface it. */
export interface FaultAnalysis {
  ok: boolean
  /** The compact Chinese report (`--format report`), CLI notices stripped. */
  report: string
  error?: string
}

/** Resolve a caller's `path` for a local log: absolute as given, relative against the session workspace. */
export function faultLogPathOf(input: unknown, workspace: string): string {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return ''
  return isAbsolute(raw) ? resolve(raw) : resolve(workspace, raw)
}

/** The file a directory input stands for, and how many candidates it had to choose from. */
export interface FaultLogPick {
  file: string
  candidates: number
}

/**
 * Choose the fault log a directory input means. Measured on devecocli 1.3.10: handed a directory, the
 * CLI analyses the *largest* file in it without saying which — in a real fault logger that was an
 * eight-day-old 456 KB cppcrash while the newest entry was a 27 KB jscrash, so a caller could believe
 * it was reading the crash it just triggered. The choice is made here instead: newest modification
 * time first (the crash you are chasing is the one that just happened), the larger file on a tie, and
 * the file name travels back in the result.
 */
export function pickFaultLog(dir: string): FaultLogPick | null {
  let names: string[] = []
  try {
    names = readdirSync(dir).filter((name) => /\.log$/i.test(name))
  } catch {
    return null
  }
  const files = names
    .map((name) => {
      const file = resolve(dir, name)
      try {
        const info = statSync(file)
        return info.isFile() ? { file, mtime: info.mtimeMs, size: info.size } : null
      } catch {
        return null
      }
    })
    .filter((entry): entry is { file: string; mtime: number; size: number } => entry !== null)
    .sort((a, b) => b.mtime - a.mtime || b.size - a.size)
  const first = files[0]
  return first ? { file: first.file, candidates: files.length } : null
}

/**
 * Analyze one fault log (`--crash --path`) or one sample-stack file (`--stack --path`).
 * Failures come back as data, never as a throw: the caller decides what to do with "no analysis".
 */
export async function analyzeFaultLog(opts: {
  cli: string
  file: string
  stack?: boolean
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<FaultAnalysis> {
  const argv = [
    process.execPath, opts.cli, 'log',
    ...(opts.stack ? ['--stack'] : ['--crash']),
    '--path', opts.file,
    // `report` is the compact form on purpose: `json` measured 1 131 characters for the same file,
    // and this text is read, not parsed.
    '--format', 'report',
  ]
  const r = await runCli(argv, { timeoutMs: opts.timeoutMs ?? 120000, signal: opts.signal })
  const out = stripCliNotices(r.output).trim()
  if (r.code !== 0) {
    const why = r.timedOut ? '超时' : `退出码 ${r.code}`
    return { ok: false, report: out, error: `本地故障日志分析失败(${why}):${tailText(out, 4) || '无输出'}` }
  }
  if (!out) return { ok: false, report: '', error: '本地故障日志分析没有输出' }
  return { ok: true, report: out }
}

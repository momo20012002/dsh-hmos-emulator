import { existsSync, statSync } from 'node:fs'
import { abortedError, firstRunningSerial, resolveDevecoCli, runCli, runCliStream, throwIfAborted } from '../toolchain.js'
import { parseLogLines, stripAnsi } from '../parsers/devecocli.js'
import { sessionWorkspace } from '../workspace.js'
import { tailText } from '../text.js'
import { TOOL_OUT_SCHEMA, shotFields, toolRender } from '../shots.js'
import { analyzeFaultLog, faultLogPathOf, pickFaultLog } from '../faultlog.js'
import { DEVICE_SERIAL } from './schema.js'
import type { ToolDeps } from './deps.js'
/** Device logs. */

/** A boolean parameter as prompts and scripts send it: a real boolean, or its word. */
function asBool(value: unknown): boolean {
  return value === true || value === 'true'
}

export function makeHmosLog(deps: ToolDeps) {
  const { api, ctx } = deps
  return {
      name: 'hmos_log',
      description: 'Read recent device logs via devecocli log, parsed into {time, level, tag, message}. since:"earliest" reads from the first line the device still holds instead of the newest ones. path: analyze a local fault log or stack file instead of the device. waitFor: block on log --follow until a line contains it or timeoutMs (default 30000) runs out.',
      parameters: {
        type: 'object',
        properties: {
          bundle: { type: 'string', description: 'bundle name filter' },
          level: { type: 'string', enum: ['D', 'I', 'W', 'E', 'F'], description: 'level filter' },
          keyword: { type: 'string', description: 'keyword filter' },
          crash: { type: 'boolean', description: 'crash logs only' },
          path: { type: 'string', description: 'path: local fault-log file, or a directory (the newest .log in it), analyzed instead of the device' },
          stack: { type: 'boolean', description: 'path: sample-stack file (freeze-cpuinfo-ext) instead of a fault log' },
          since: { type: 'string', description: 'only logs from this far back (30s, 5m), or "earliest" for the start of the buffer' },
          tail: { type: 'integer', description: 'latest N lines (50, max 500); with since:"earliest" it is the first N' },
          raw: { type: 'boolean', description: 'also return the raw text tail' },
          read: { type: 'boolean', description: 'crash: attach the screenshot taken with the crash log, not just its path' },
          waitFor: { type: 'string', description: 'blocking: follow the log until a line contains this text' },
          timeoutMs: { type: 'integer', description: 'waitFor: max wait in ms (default 30000, max 300000)' },
          device: DEVICE_SERIAL,
        },
        required: [],
      },
      output: { schema: TOOL_OUT_SCHEMA, render: toolRender },
      async execute(args, exec) {
        throwIfAborted(exec?.signal)
        const cli = resolveDevecoCli()
        if (!cli) return { ok: false, error: 'devecocli not found; install @deveco/deveco-cli or set DSH_HMOS_DEVECO_CLI' }
        // A local file is the one mode that touches no device: a file pulled from the fault logger is
        // analyzed in one call (~300 characters of report for a 27 KB log) instead of being read here.
        const file = faultLogPathOf(args?.path, sessionWorkspace(exec))
        if (file) {
          const stack = asBool(args?.stack)
          if (!existsSync(file)) {
            return { ok: false, mode: stack ? 'stack' : 'crash', path: file, error: `本地文件不存在:${file}(绝对路径,或按会话工作区解析的相对路径)` }
          }
          // A directory is resolved here, not left to the CLI: handed a directory the CLI analyses the
          // largest file silently, which need not be the crash the caller means.
          let target = file
          let candidates = 1
          if (statSync(file).isDirectory()) {
            const picked = pickFaultLog(file)
            if (!picked) {
              return { ok: false, mode: stack ? 'stack' : 'crash', path: file, error: `目录里没有 .log 故障日志:${file}` }
            }
            target = picked.file
            candidates = picked.candidates
          }
          const analysis = await analyzeFaultLog({ cli, file: target, stack })
          return {
            ok: analysis.ok,
            mode: stack ? 'stack' : 'crash',
            // The analysed file, always: with a directory input the CLI would not say which one it read.
            path: target,
            ...(candidates > 1 ? { candidates, picked: 'newest' } : {}),
            ...(analysis.report ? { report: analysis.report } : {}),
            ...(analysis.error ? { error: analysis.error } : {}),
          }
        }
        const device = (typeof args?.device === 'string' && args.device.trim() ? args.device.trim() : '') || await firstRunningSerial(cli)
        if (!device) return { ok: false, error: '没有正在运行的模拟器:先 hmos_emu {action:"start", name:"<实例名>"}' }
        const waitFor = typeof args?.waitFor === 'string' ? args.waitFor.trim() : ''
        if (waitFor) {
          const started = Date.now()
          const timeoutMs = Number.isFinite(args?.timeoutMs) ? Math.max(100, Math.min(300000, args.timeoutMs)) : 30000
          const keep = Number.isFinite(args?.tail) ? Math.max(1, Math.min(500, args.tail)) : 50
          const follow = ['log', '--device', device, '--follow']
          if (asBool(args?.crash)) follow.push('--crash')
          if (typeof args?.level === 'string' && args.level) follow.push('--level', String(args.level))
          if (typeof args?.bundle === 'string' && args.bundle.trim()) follow.push('--bundle-name', args.bundle.trim())
          if (typeof args?.keyword === 'string' && args.keyword.trim()) follow.push('--keyword', args.keyword.trim())
          const sinceArg = typeof args?.since === 'string' ? args.since.trim() : ''
          if (sinceArg && sinceArg.toLowerCase() !== 'earliest') follow.push('--from', sinceArg)
          // The follow never ends by itself: the read stops on the first matching line, the caller's
          // abort, or the timeout — each one kills the CLI through this controller.
          const ctl = new AbortController()
          let timedOut = false
          let matched = false
          let seen = ''
          const timer = setTimeout(() => { timedOut = true; ctl.abort() }, timeoutMs)
          const onAbort = () => ctl.abort()
          exec?.signal?.addEventListener('abort', onAbort, { once: true })
          let streamed
          try {
            streamed = await runCliStream([process.execPath, cli, ...follow], {
              timeoutMs: timeoutMs + 5000,
              signal: ctl.signal,
              onChunk: (chunk) => {
                if (matched || timedOut) return
                seen += stripAnsi(chunk)
                if (seen.length > 240000) seen = seen.slice(seen.length - 240000)
                if (seen.includes(waitFor)) { matched = true; ctl.abort() }
              },
            })
          } finally {
            clearTimeout(timer)
            exec?.signal?.removeEventListener('abort', onAbort)
          }
          if (!matched && exec?.signal?.aborted) throw abortedError()
          const elapsedMs = Date.now() - started
          if (matched) {
            const parsed = parseLogLines(seen)
            const hits = parsed.filter((line) => `${line.tag} ${line.message}`.includes(waitFor))
            const lines = (hits.length > 0 ? hits : parsed).slice(-keep)
            const result: any = { ok: true, device, waitFor, matched: true, elapsedMs, count: lines.length, lines }
            if (lines.length === 0) result.rawTail = seen.length > 2000 ? seen.slice(-2000) : seen
            else if (asBool(args?.raw)) result.rawTail = seen.length > 8000 ? seen.slice(-8000) : seen
            return result
          }
          if (timedOut) {
            const lines = parseLogLines(seen).slice(-keep)
            return {
              ok: false, device, waitFor, matched: false, timedOut: true, elapsedMs, timeoutMs,
              count: lines.length, lines,
              ...(lines.length === 0 && seen.trim() ? { rawTail: seen.length > 2000 ? seen.slice(-2000) : seen } : {}),
              error: `等待 ${timeoutMs}ms 内没有出现关键字「${waitFor}」:已停止 log --follow(可加大 timeoutMs、放宽 since,或检查 bundle/level/keyword 过滤条件)`,
            }
          }
          if (streamed?.timedOut) {
            return { ok: false, device, waitFor, matched: false, timedOut: true, elapsedMs, error: `等待关键字「${waitFor}」超时:log --follow 在时限内没有结束` }
          }
          return { ok: false, device, waitFor, matched: false, elapsedMs, error: `log --follow 提前退出(退出码 ${streamed?.code ?? '未知'}):${tailText(seen, 8)}` }
        }
        const tail = Number.isFinite(args?.tail) ? Math.max(1, Math.min(500, args.tail)) : 50
        // `earliest` is not a window the CLI can express: `--tail` always means the newest N of whatever
        // window it is given, so the start of the buffer is read by asking for no window at all and keeping
        // the head of the answer instead (runCli's default cap keeps the tail, which would drop it).
        const sinceArg = typeof args?.since === 'string' ? args.since.trim() : ''
        const fromStart = sinceArg.toLowerCase() === 'earliest'
        const argv = fromStart ? ['log', '--device', device] : ['log', '--device', device, '--tail', String(tail)]
        if (asBool(args?.crash)) argv.push('--crash')
        if (typeof args?.level === 'string' && args.level) argv.push('--level', String(args.level))
        if (typeof args?.bundle === 'string' && args.bundle.trim()) argv.push('--bundle-name', args.bundle.trim())
        if (typeof args?.keyword === 'string' && args.keyword.trim()) argv.push('--keyword', args.keyword.trim())
        if (sinceArg && !fromStart) argv.push('--from', sinceArg)
        const r = await runCli([process.execPath, cli, ...argv], { timeoutMs: 60000, ...(fromStart ? { headChars: 240000 } : {}) })
        // The CLI colours its own banners and errors (measured: `No active devices found` arrives wrapped in
        // red), and this output goes to a model, which has no use for escape codes — the same reason `emu`
        // and `hmos_device` strip theirs.
        const out = stripAnsi(r.output)
        if (r.code !== 0) return { ok: false, device, error: tailText(out, 8) }
        const text = out.trim()
        const parsed = parseLogLines(out)
        const lines = fromStart ? parsed.slice(0, tail) : parsed.slice(-tail)
        const result: any = { ok: true, device, tail, ...(fromStart ? { fromStart: true } : {}), count: lines.length, lines }
        // Parsed lines are the point of this tool, but a run that parses to nothing (a wrapped or
        // unexpected format) must not look like "no logs", so hand back the raw tail instead.
        if (lines.length === 0) result.rawTail = text.length > 2000 ? text.slice(-2000) : text
        else if (asBool(args?.raw)) result.rawTail = text.length > 8000 ? text.slice(-8000) : text
        // A crash log names the failure; the screenshot shows what the app was doing when it happened.
        if (asBool(args?.crash) && lines.length > 0) {
          Object.assign(result, await shotFields(api, device, sessionWorkspace(exec), 'crash', ctx, asBool(args?.read)))
        }
        return result
      },
  }
}

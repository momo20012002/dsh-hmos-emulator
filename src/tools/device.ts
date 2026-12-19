import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { firstRunningSerial, resolveDevecoCli, runCli, throwIfAborted } from '../toolchain.js'
import { stripCliNotices } from '../parsers/devecocli.js'
import { localPathFor } from '../local-path.js'
import { sessionWorkspace } from '../workspace.js'
import { tailText } from '../text.js'
import { TOOL_OUT_SCHEMA, toolRender } from '../shots.js'
import type { ToolDeps } from './deps.js'
/**
 * The device side of a running emulator: what it is, files in and out, and a database on it.
 *
 * Three verbs of one subject, each one command: `device view` (details as JSON), `device file
 * exist` (is a path on the device), `device file send|recv` (one file), `device sqlite3` (SQL against
 * a database on the device). All take a device
 * and none take a project, so this tool never touches the workspace except to resolve the local half
 * of a transfer — a relative path there means "under this session's workspace", the same rule
 * `projectPath` follows, because that is the directory the caller can see.
 *
 * `sqlite3` hands its arguments over word by word: the CLI passes them to hdc as separate argv and
 * hdc joins them into the device-side command line. A value containing a space therefore cannot be
 * expressed through this path at all — no layer along it interprets quotes.
 */

/** Trimmed string, or empty. */
const asText = (value: unknown): string => (typeof value === 'string' && value.trim() ? value.trim() : '')

/** The one device verb per action; named here so the refusal can print the list. */
const DEVICE_ACTIONS = ['view', 'exists', 'send', 'recv', 'sqlite3', 'start', 'stop', 'cleardata']

/** Actions that drive one installed app and therefore need its bundle name. */
const APP_ACTIONS = ['start', 'stop', 'cleardata']

/** One device verb plus a file transfer or a database query; the device defaults to the running one. */
export function makeHmosDevice(_deps: ToolDeps) {
  return {
      name: 'hmos_device',
      description: 'A running device: view (details), exists (path), send/recv (file), sqlite3 (SQL), app start/stop/cleardata (need bundle; start also needs ability). Whole files only. Device defaults to first running emulator.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['view', 'exists', 'send', 'recv', 'sqlite3', 'start', 'stop', 'cleardata'], description: 'view | exists (path) | send (host→device) | recv (device→host) | sqlite3 | start/stop/cleardata (app, need bundle)' },
          device: { type: 'string', description: 'serial or name (default: first running emulator)' },
          bundle: { type: 'string', description: 'start/stop/cleardata: app bundle name' },
          ability: { type: 'string', description: 'start: Ability name to launch (required; e.g. EntryAbility)' },
          local: { type: 'string', description: 'send: the file to upload — recv: where to save it (relative means under the session workspace)' },
          remote: { type: 'string', description: 'path on the device: send destination, recv source, or the sqlite3 database' },
          sql: { type: 'string', description: 'sqlite3: SQL or a dot-command, one word per argument as a shell would pass it (default: .tables)' },
        },
        required: ['action'],
      },
      output: { schema: TOOL_OUT_SCHEMA, render: toolRender },
      async execute(args, exec) {
        throwIfAborted(exec?.signal)
        const cli = resolveDevecoCli()
        if (!cli) return { ok: false, code: null, timedOut: false, error: 'devecocli not found; install @deveco/deveco-cli or set DSH_HMOS_DEVECO_CLI' }
        const action = String(args?.action || '')
        // The action decides which verb this is, so an unknown one is answered before anything is
        // probed: a device lookup that ran first would report "no device" to a caller whose mistake
        // was the action, and it would cost a spawn on every such call.
        if (!DEVICE_ACTIONS.includes(action)) {
          // The list is named: "unknown action" alone leaves the caller guessing at the vocabulary,
          // which costs the round this tool was supposed to save.
          return { ok: false, action, code: null, timedOut: false, error: `unknown action ${action};可用:${DEVICE_ACTIONS.join(', ')}。` }
        }
        const appBundle = APP_ACTIONS.includes(action) ? asText(args?.bundle) : ''
        if (APP_ACTIONS.includes(action) && !appBundle) {
          return { ok: false, action, code: null, timedOut: false, error: `${action} 需要 bundle:应用包名(如 com.example.app)` }
        }
        const appAbility = action === 'start' ? asText(args?.ability) : ''
        if (action === 'start' && !appAbility) {
          return { ok: false, action, code: null, timedOut: false, error: 'start 需要 ability:要启动的 Ability 名(如 EntryAbility);devecocli 带 bundle 启动时必须传 --ability' }
        }
        const device = asText(args?.device) || await firstRunningSerial(cli)
        // That lookup cannot be cancelled (the helper takes no signal), so a call aborted inside it
        // has to say so rather than read as "there is no device".
        if (exec?.signal?.aborted) return { ok: false, action, code: null, timedOut: false, aborted: true, error: 'tool call aborted' }
        if (!device) return { ok: false, action, code: null, timedOut: false, error: '没有正在运行的模拟器:先 hmos_emu {action:"start", name:"<实例名>"}' }
        if (APP_ACTIONS.includes(action)) {
          const argv = [process.execPath, cli, 'device', 'app', action, '--device', device, '--bundle', appBundle]
          if (action === 'start') argv.push('--ability', appAbility)
          const r = await runCli(argv, { timeoutMs: 60000, signal: exec?.signal })
          return {
            ok: r.code === 0, action, device, bundle: appBundle, ...(action === 'start' ? { ability: appAbility } : {}), code: r.code, timedOut: r.timedOut === true,
            ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 6) }),
          }
        }
        if (action === 'view') {
          const r = await runCli([process.execPath, cli, 'device', 'view', '-t', device, '--format', 'json'], { timeoutMs: 30000, signal: exec?.signal })
          let info: unknown
          try { info = JSON.parse(r.output) } catch { info = undefined }
          // A view that answered in prose is still an answer: keep the text rather than reporting
          // success with an empty body, which the caller cannot tell from "no device fields".
          const raw = info === undefined && r.code === 0 ? { output: tailText(stripCliNotices(r.output), 12) } : {}
          return {
            ok: r.code === 0, action, device, code: r.code, timedOut: r.timedOut === true,
            ...(info === undefined ? {} : { info }), ...raw,
            ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 5) }),
          }
        }
        if (action === 'exists') {
          const path = asText(args?.remote)
          if (!path) return { ok: false, action, code: null, timedOut: false, error: 'exists 需要 remote:设备上要检查的路径' }
          const r = await runCli([process.execPath, cli, 'device', 'file', 'exist', '--device', device, path], { timeoutMs: 30000, signal: exec?.signal })
          const out = stripCliNotices(r.output)
          // "there is no such file" is the answer to this question, not a failure of it: the CLI says
          // so and exits 1, so both true and false are a normal result here. Only a real error (a
          // device that dropped off, a path the CLI rejects) keeps ok false, and that is where the
          // exit code still carries meaning. Measured on 1.3.12: `exists: <path>` / exit 0 and
          // `not found: <path>` / exit 1.
          const missing = /^not found:/m.test(out) || /not found:/i.test(r.output)
          const found = r.code === 0 && !missing
          if (!found && !missing) {
            return { ok: false, action, device, remote: path, exists: null, code: r.code, timedOut: r.timedOut === true, error: tailText(out || stripCliNotices(r.output), 6) }
          }
          // The answer is the boolean, so the exit code is not part of it: `not found` exits 1 and
          // that is a normal answer, and a `code: 1` beside `exists: false` reads as a failure.
          return { ok: true, action, device, remote: path, exists: found }
        }
        if (action === 'send' || action === 'recv') {
          const remote = asText(args?.remote)
          const asked = asText(args?.local)
          if (!remote || !asked) return { ok: false, action, code: null, timedOut: false, error: `${action} 需要 local 与 remote 两个路径` }
          const local = localPathFor(asked, sessionWorkspace(exec))
          // Uploading a path that is not there is worth saying before a device round trip; a download
          // into a directory that does not exist yet is not the caller's problem to solve.
          if (action === 'send' && !existsSync(local)) return { ok: false, action, local, code: null, timedOut: false, error: `本地文件不存在:${local}` }
          if (action === 'recv') { try { mkdirSync(dirname(local), { recursive: true }) } catch { /* the CLI reports what it cannot write */ } }
          const argv = action === 'send'
            ? [process.execPath, cli, 'device', 'file', 'send', '--device', device, local, remote]
            : [process.execPath, cli, 'device', 'file', 'recv', '--device', device, remote, local]
          const r = await runCli(argv, { timeoutMs: 5 * 60 * 1000, signal: exec?.signal })
          return { ok: r.code === 0, action, device, local, remote, code: r.code, timedOut: r.timedOut === true, ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 6) }) }
        }
        const database = asText(args?.remote)
        if (!database) return { ok: false, action, code: null, timedOut: false, error: 'sqlite3 需要 remote:设备上数据库的路径' }
        const sql = asText(args?.sql) || '.tables'
        const r = await runCli([process.execPath, cli, 'device', 'sqlite3', '--device', device, database, ...sql.split(/\s+/)], { timeoutMs: 60000, signal: exec?.signal })
        const out = stripCliNotices(r.output)
        // The device joins these words into its own shell command, so a syntax error or a database it
        // cannot open is printed and still exits 0: read the text, not the exit code.
        const failed = r.code !== 0 || /^(\/bin\/sh:|Error:)/m.test(out)
        return { ok: !failed, action, device, database, sql, code: r.code, timedOut: r.timedOut === true, output: tailText(out, 40), ...(failed ? { error: tailText(out, 6) } : {}) }
      },
  }
}

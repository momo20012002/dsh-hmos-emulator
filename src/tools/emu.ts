import { ensureImageReady, firstRunningSerial, parseJsonArray, resolveDevecoCli, runCli, throwIfAborted, waitDeviceReady } from '../toolchain.js'
import { stripCliNotices } from '../parsers/devecocli.js'
import { tailText } from '../text.js'
import { TOOL_OUT_SCHEMA, toolRender } from '../shots.js'
import type { ToolDeps } from './deps.js'
/**
 * Emulator instances: list, start and stop through devecocli — plus the device controls that belong to
 * the same subject (rotate, power, volume, battery, geolocation, shake).
 *
 * The controls are separate CLI verbs under the same group, all shaped `<verb> --target <name>` and
 * all finished in seconds: they inject a state and return, so nothing here streams and nothing needs
 * the project. The instance must already be running, and the CLI applies its own version gate (Studio
 * 6.1.0 / Emulator 7.0) — both of which it reports in words, so the call passes that through rather
 * than inventing its own message.
 */

/** The actions that drive a running instance rather than start or stop one. */
const CONTROL_ACTIONS = ['rotate', 'power', 'volume', 'battery', 'geolocation', 'shake', 'fold', 'scene']

/** Trimmed string, or empty. */
const asText = (value: unknown): string => (typeof value === 'string' && value.trim() ? value.trim() : '')

/** A finite number, accepting the numeric strings a model sometimes sends. */
function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/**
 * Whether a value was supplied at all — as opposed to supplied and unreadable.
 *
 * The two are different answers: an absent value is a missing argument, while a present `'abc'` is a
 * mistake that must not be silently dropped (a half-injected position still reports success).
 */
function suppliedButNotNumber(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && asNumber(value) === undefined
}

export function makeEmu(_deps: ToolDeps) {
  return {
      name: 'hmos_emu',
      // The first clause names what this acts on, because that is the choice a caller makes before
      // reading a single parameter: the machine, never the controls on its screen (that is hmos_ui).
      description: 'The emulator machine itself: instances (list, start, stop) and their hardware (rotate, power, volume, battery, geolocation, shake, fold, scene). Emulator only — a physical device is not listed here, and nothing on the screen is touched; use hmos_ui for that.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'start', 'stop', ...CONTROL_ACTIONS],
            description: 'list | start | stop | one of the control verbs',
          },
          name: { type: 'string', description: 'instance name, or serial; controls accept either' },
          direction: { type: 'string', enum: ['left', 'right', 'up', 'down'], description: 'rotate: left|right — volume: up|down' },
          level: { type: 'number', description: 'battery: charge level 0-100' },
          status: { type: 'string', enum: ['charging', 'discharging'], description: 'battery: charging state' },
          longitude: { type: 'number', description: 'geolocation: longitude' },
          latitude: { type: 'number', description: 'geolocation: latitude' },
          altitude: { type: 'number', description: 'geolocation: metres' },
          heading: { type: 'number', description: 'geolocation: degrees' },
          state: { type: 'string', description: 'fold: folded shape — open|half-open|close, vertical-open (2-in-1), single|double|triple (triple fold)' },
          type: { type: 'string', description: 'scene: outdoorRunning|outdoorCycling|drivingNavigation' },
        },
        required: ['action'],
      },
      output: { schema: TOOL_OUT_SCHEMA, render: toolRender },
      async execute(args, exec) {
        throwIfAborted(exec?.signal)
        const cli = resolveDevecoCli()
        if (!cli) return { ok: false, error: 'devecocli not found; install @deveco/deveco-cli or set DSH_HMOS_DEVECO_CLI' }
        const action = String(args?.action || '')
        // The action comes first: without it, an unknown one would be answered as a missing instance
        // name, which names the wrong mistake.
        if (!['list', 'start', 'stop', ...CONTROL_ACTIONS].includes(action)) {
          return { ok: false, error: `unknown action ${action};可用:list, start, stop, ${CONTROL_ACTIONS.join(', ')}。` }
        }
        if (action === 'list') {
          const r = await runCli([process.execPath, cli, 'emulator', 'list', '--format', 'json'], { timeoutMs: 30000, signal: exec?.signal })
          const instances = parseJsonArray(r.output).map((it) => ({ name: it.name, status: it.status, serial: it.serial ?? null, osVersion: it.osVersion }))
          return { ok: r.code === 0, instances, ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 5) }) }
        }
        // Controls and stop take an instance name or its serial, and both honour the same default the
        // other tools use; only `start` genuinely needs a name, since a serial cannot launch one.
        const name = asText(args?.name) || (action === 'start' ? '' : await firstRunningSerial(cli))
        if (CONTROL_ACTIONS.includes(action)) {
          if (!name) return { ok: false, action, error: `没有正在运行的模拟器可 ${action}:传 name,或先 hmos_emu {action:"start", name:"<实例名>"}` }
          const argv = [process.execPath, cli, 'emulator', action, '--target', name]
          if (action === 'rotate' || action === 'volume') {
            const direction = asText(args?.direction)
            if (!direction) return { ok: false, action, error: `${action} 需要 direction:rotate 取 left|right,volume 取 up|down` }
            // The CLI narrows each verb to its own two choices, so a cross pairing (`volume left`) is
            // rejected by it after a spawn; saying so here costs one comparison and no round trip.
            const allowed = action === 'rotate' ? ['left', 'right'] : ['up', 'down']
            if (!allowed.includes(direction)) return { ok: false, action, error: `${action} 只接受 ${allowed.join('|')},收到 ${direction}` }
            argv.push(direction)
          }
          if (action === 'battery') {
            if (suppliedButNotNumber(args?.level)) return { ok: false, action, error: `level 要是数字,收到 ${JSON.stringify(args?.level)}` }
            const level = asNumber(args?.level)
            const status = asText(args?.status)
            if (level === undefined && !status) return { ok: false, action, error: 'battery 需要 level(0-100)、status(charging|discharging),或两者都给' }
            // Validated here the way `direction` is above: the CLI refuses both of these anyway, after a
            // spawn and in its own words, and a range the caller can be told about costs no round trip.
            if (level !== undefined && (level < 0 || level > 100)) return { ok: false, action, error: `level 要在 0-100 之间,收到 ${level}` }
            const allowedStatus = ['charging', 'discharging']
            if (status && !allowedStatus.includes(status)) return { ok: false, action, error: `status 只接受 ${allowedStatus.join('|')},收到 ${status}` }
            if (level !== undefined) argv.push('--level', String(level))
            if (status) argv.push('--status', status)
          }
          if (action === 'geolocation') {
            // The CLI wants at least one of the four; say so here rather than letting it report a
            // missing option, which reads like a mistake in how we called it. A value that was given
            // but does not read as a number is its own answer: dropping it would inject half a
            // position and still report success.
            const named: [string, unknown][] = [['longitude', args?.longitude], ['latitude', args?.latitude], ['altitude', args?.altitude], ['heading', args?.heading]]
            for (const [key, value] of named) {
              if (suppliedButNotNumber(value)) return { ok: false, action, error: `${key} 要是数字,收到 ${JSON.stringify(value)}` }
            }
            const parts: [string, number | undefined][] = [
              ['--longitude', asNumber(args?.longitude)],
              ['--latitude', asNumber(args?.latitude)],
              ['--altitude', asNumber(args?.altitude)],
              ['--direction', asNumber(args?.heading)],
            ]
            if (parts.every(([, value]) => value === undefined)) {
              return { ok: false, action, error: 'geolocation 至少要给 longitude、latitude、altitude、heading 里的一个' }
            }
            for (const [flag, value] of parts) if (value !== undefined) argv.push(flag, String(value))
          }
          if (action === 'fold' || action === 'scene') {
            // A foldable's accepted shapes depend on its model, so a bad value is answered by the CLI's own
            // mapping — printed with the request — rather than by a list kept here that could go stale. The
            // three motion scenes are fixed and named in the parameter.
            const value = asText(action === 'fold' ? args?.state : args?.type)
            if (!value) return { ok: false, action, error: `${action} 需要 ${action === 'fold' ? 'state:折叠形态(如 open、half-open、close)' : 'type:outdoorRunning、outdoorCycling 或 drivingNavigation'}` }
            argv.push(value)
          }
          const r = await runCli(argv, { timeoutMs: 60000, signal: exec?.signal })
          return { ok: r.code === 0, action, target: name, code: r.code, ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 5) }) }
        }
        if (!name) return { ok: false, error: 'start 需要 name:要启动的模拟器实例名' }
        if (action === 'start') {
          try { await ensureImageReady(cli, name, exec?.signal) } catch (error) { return { ok: false, stage: 'image', error: error instanceof Error ? error.message : String(error), code: error?.code } }
          const r = await runCli([process.execPath, cli, 'emulator', 'start', name], { timeoutMs: 240000, signal: exec?.signal })
          if (r.code !== 0) return { ok: false, stage: 'start', code: r.code, error: tailText(stripCliNotices(r.output), 8) }
          const { ready, serial, aborted } = await waitDeviceReady(cli, name, { signal: exec?.signal })
          return { ok: !aborted, aborted, ready, serial, ...(aborted ? { error: 'tool call aborted' } : {}) }
        }
        if (action === 'stop') {
          // `emulator stop <unknown>` exits 0 without touching anything, so the exit code alone reports a
          // stop that never happened. Ask the list whether that name or serial exists at all first.
          const listed = await runCli([process.execPath, cli, 'emulator', 'list', '--format', 'json'], { timeoutMs: 30000, signal: exec?.signal })
          const known = parseJsonArray(listed.output).some((it) => it.name === name || it.serial === name)
          if (listed.code === 0 && !known) {
            return { ok: false, action, target: name, code: 1, error: `未找到模拟器实例“${name}”:emulator list 里没有这个名字或串号。` }
          }
          const r = await runCli([process.execPath, cli, 'emulator', 'stop', name], { timeoutMs: 60000, signal: exec?.signal })
          return { ok: r.code === 0, code: r.code, ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 5) }) }
        }
        return { ok: false, action, error: `unknown action ${action};可用:list, start, stop, ${CONTROL_ACTIONS.join(', ')}。` }
      },
  }
}

/**
 * A stand-in for `@deveco/deveco-cli`, so `emu_ui` can be exercised without a device.
 *
 * It is NOT loaded by vitest: the plugin spawns it as a child process (`node <this file> ui …`),
 * so it must stay a plain Node program — dependency-free, no types, nothing that needs a transform.
 *
 * The plugin only ever talks to devecocli through the path in `DSH_HMOS_DEVECO_CLI`, so pointing
 * that variable here drives the real execute path — the argv the plugin builds, the parsing it
 * does on the answer, and the cross-call state it keeps. Answers come from environment variables
 * so one fixture serves every case.
 *
 * Wording captured from devecocli 1.3.0-stable, re-checked against 1.3.10 on 2026-11-04: the
 * fixture lines below still matched that version's output, so nothing was re-recorded. Say here
 * which version the wording came from whenever it is re-recorded, so a later drift has a baseline.
 *
 *   DSH_FAKE_STATE           file whose length counts `ui layout` calls (absent/poll behaviour)
 *   DSH_FAKE_LAYOUT_FIRST    stdout for the first layout call
 *   DSH_FAKE_LAYOUT_LATER    stdout from the second call on (defaults to FIRST)
 *   DSH_FAKE_INSTANCES       stdout for `emulator list --format json`
 *   DSH_FAKE_IMAGES          stdout for `emulator image list --format json`
 *   DSH_FAKE_DEVICES         stdout for `device list --format json`
 *   DSH_FAKE_WINDOWS/_CODE   stdout and exit code for `ui window list --format json`
 *   DSH_FAKE_DEVICE_VIEW/_CODE   stdout and exit code for `device view --format json`
 *   DSH_FAKE_DEVICE_OUT/_CODE    stdout and exit code for `device file …` and `device sqlite3 …`
 *   DSH_FAKE_START/_CODE     stdout and exit code for `emulator start`
 *   DSH_FAKE_STOP/_CODE      stdout and exit code for `emulator stop`
 *   DSH_FAKE_EMU/_CODE       stdout and exit code for the emulator control verbs (rotate, power,
 *                            volume, battery, geolocation, shake)
 *   DSH_FAKE_UPDATE/_CODE    stdout and exit code for `update`
 *   DSH_FAKE_PNG             bytes written for `ui screenshot`
 *   DSH_FAKE_LOG             stdout for `log` (with DSH_FAKE_LOG_CODE as its exit code)
 *   DSH_FAKE_LOG_HOLD_MS     with `--follow`: stay alive this long (emitting DSH_FAKE_LOG_EXTRA
 *                            every 100 ms, `{n}` replaced by a counter) instead of exiting after one
 *                            write, so a test can prove the tool stops the follow on a match
 *   DSH_FAKE_BUILD           stdout for `build` (with DSH_FAKE_BUILD_CODE as its exit code)
 *   DSH_FAKE_RUN/_CODE       stdout and exit code for `run` (the deploy path + the CLI smoke check)
 *   DSH_FAKE_ARGV_LOG        file each invocation's argv is appended to (one JSON array per line)
 *   DSH_FAKE_AUTH/_CODE      stdout and exit code for `auth status` (0 = signed in)
 *   DSH_FAKE_SIGN/_CODE      stdout and exit code for `signature generate`
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const argv = process.argv.slice(2)
const [group, verb] = argv
const out = (text) => { process.stdout.write(text); process.exit(0) }
let followHolding = false

// A verb only answers the flags the plugin is known to build. Without this the fake answers any argv
// at all, which is how a route sending `build --module` and a boolean read as `=== true` stayed green.
// Verbs left out of the table stay permissive: the guard covers the ones with real substance.
const FLAGS = {
  build: ['--modules', 'clean', '--build-mode'],
  run: ['--device', '--module', '--skip-build', '--build-mode', '--ability', '--uninstall'],
  log: ['--device', '--tail', '--crash', '--level', '--bundle-name', '--keyword', '--from', '--follow', '--path', '--stack', '--format'],
  device: ['list', 'view', 'file', 'exist', 'sqlite3', 'send', 'recv', 'app', '--device', '--bundle', '--ability', '-t', '--format'],
  emulator: [
    'list', 'start', 'stop', 'create', 'delete', 'image', 'rotate', 'power', 'volume', 'battery', 'geolocation', 'shake', 'fold', 'scene',
    '--target', '--format', '--all', '--level', '--status', '--longitude', '--latitude', '--altitude', '--direction',
    '--device-type', '--os-version', '--force',
    'left', 'right', 'up', 'down', 'charging', 'discharging',
  ],
}
const known = FLAGS[group]
if (known) {
  const stray = argv.filter((arg) => arg.startsWith('-') && !known.includes(arg))
  if (stray.length) {
    process.stderr.write(`error: unknown option '${stray[0]}'\n`)
    process.exit(1)
  }
}

// Record the exact argv the plugin built, so a test can assert what was *asked for* — a depth, a
// flag — rather than inferring it from the answer.
if (process.env.DSH_FAKE_ARGV_LOG) {
  try { appendFileSync(process.env.DSH_FAKE_ARGV_LOG, `${JSON.stringify(argv)}\n`) } catch { /* best effort */ }
}

if (group === 'emulator' && verb === 'list') out(process.env.DSH_FAKE_INSTANCES || '[]')

// `--version` reports which build is installed, so an upgrade's dist-tag can be asserted: the plugin
// reads this to decide the channel it follows.
if (argv[0] === '--version') out(process.env.DSH_FAKE_VERSION || '1.3.0-stable')

// `auth status` exits 0 while an account is signed in and non-zero when nobody is, which is the read the
// panel and a failed `sign` both lean on: DSH_FAKE_AUTH_CODE drives both sides.
if (group === 'auth' && verb === 'status') {
  if (process.env.DSH_FAKE_AUTH) process.stdout.write(process.env.DSH_FAKE_AUTH)
  process.exit(Number(process.env.DSH_FAKE_AUTH_CODE || '0'))
}

// `signature generate` succeeds by default; the failure it can produce is the one whose cause is not in its
// own output (no signed-in account), which is what the plugin now answers.
if (group === 'signature' && verb === 'generate') {
  if (process.env.DSH_FAKE_SIGN) process.stdout.write(process.env.DSH_FAKE_SIGN)
  process.exit(Number(process.env.DSH_FAKE_SIGN_CODE || '0'))
}

// System images back the pre-start check: an instance whose image is missing must not be started.
if (group === 'emulator' && verb === 'image') out(process.env.DSH_FAKE_IMAGES || '[]')

// Emulator lifecycle: the caller asserts the argv and the exit code, never a window.
if (group === 'emulator' && (verb === 'start' || verb === 'stop')) {
  const text = process.env[verb === 'start' ? 'DSH_FAKE_START' : 'DSH_FAKE_STOP']
  if (text) process.stdout.write(text)
  process.exit(Number(process.env[verb === 'start' ? 'DSH_FAKE_START_CODE' : 'DSH_FAKE_STOP_CODE'] || '0'))
}

// Emulator controls (rotate/power/volume/battery/geolocation/shake): one verb, one injected state, so
// the argv the tool built is the assertion. DSH_FAKE_EMU / _CODE simulate the version gate refusing.
if (group === 'emulator' && ['rotate', 'power', 'volume', 'battery', 'geolocation', 'shake'].includes(verb)) {
  if (process.env.DSH_FAKE_EMU) process.stdout.write(process.env.DSH_FAKE_EMU)
  process.exit(Number(process.env.DSH_FAKE_EMU_CODE || '0'))
}

// Device enumeration: the same JSON shape the real CLI prints for `device list --format json`.
if (group === 'device' && verb === 'list') out(process.env.DSH_FAKE_DEVICES || '[]')

// Device detail (`device view --format json`) and the two device verbs whose value is the argv they
// were given: a transfer and a database query. Canned stdout, chosen exit code.
if (group === 'device' && verb === 'view') {
  if (process.env.DSH_FAKE_DEVICE_VIEW) process.stdout.write(process.env.DSH_FAKE_DEVICE_VIEW)
  process.exit(Number(process.env.DSH_FAKE_DEVICE_VIEW_CODE || '0'))
}
// `device file exist` answers on stdout and says "not found" on stderr with exit 1, so it gets its
// own canned answer rather than sharing the transfer's. The sub-verb sits at argv[2] (`device file
// exist …`), not argv[1].
if (group === 'device' && verb === 'file' && argv[2] === 'exist') {
  const path = argv[argv.length - 1]
  if (process.env.DSH_FAKE_EXIST_CODE) {
    process.stderr.write(`not found: ${path}\n`)
    process.exit(Number(process.env.DSH_FAKE_EXIST_CODE))
  }
  process.stdout.write(`exists: ${path}\n`)
  process.exit(0)
}
if (group === 'device' && (verb === 'file' || verb === 'sqlite3')) {
  if (process.env.DSH_FAKE_DEVICE_OUT) process.stdout.write(process.env.DSH_FAKE_DEVICE_OUT)
  process.exit(Number(process.env.DSH_FAKE_DEVICE_CODE || '0'))
}

// App lifecycle (`device app start|stop|cleardata --device … --bundle …`): canned output and exit code,
// so the argv the tool built and its failure wording are both asserted.
if (group === 'device' && verb === 'app') {
  // Real CLI 1.3.12 refuses `start` with a bundle but no ability, before touching the device.
  if (argv[2] === 'start' && argv.includes('--bundle') && !argv.includes('--ability')) {
    process.stderr.write('--ability is required when --bundle is specified.\n')
    process.exit(1)
  }
  if (process.env.DSH_FAKE_DEVICE_OUT) process.stdout.write(process.env.DSH_FAKE_DEVICE_OUT)
  process.exit(Number(process.env.DSH_FAKE_DEVICE_CODE || '0'))
}

// `update` reinstalls the CLI; here it only reports what the caller asked to see.
if (group === 'update') {
  if (process.env.DSH_FAKE_UPDATE) process.stdout.write(process.env.DSH_FAKE_UPDATE)
  process.exit(Number(process.env.DSH_FAKE_UPDATE_CODE || '0'))
}

// `ui window list` answers the ids every window-scoped action takes, as the JSON the real CLI prints.
// `DSH_FAKE_WINDOWS_CODE` simulates the list failing, where the notice arrives with no JSON at all.
if (group === 'ui' && verb === 'window') {
  if (process.env.DSH_FAKE_WINDOWS) process.stdout.write(process.env.DSH_FAKE_WINDOWS)
  process.exit(Number(process.env.DSH_FAKE_WINDOWS_CODE || '0'))
}

// `check arkts` / `check compat` answer canned text with a chosen exit code. `compat versions` is what a
// compat call without versions is answered with, so a caller learns the strings the CLI would accept.
if (group === 'check' && verb === 'compat' && argv[2] === 'versions') out(process.env.DSH_FAKE_COMPAT_VERSIONS || '5.0.0(12)\n6.1.1(24)\n')
if (group === 'check') {
  if (process.env.DSH_FAKE_CHECK) process.stdout.write(process.env.DSH_FAKE_CHECK)
  process.exit(Number(process.env.DSH_FAKE_CHECK_CODE || '0'))
}

if (group === 'ui' && verb === 'layout') {
  const state = process.env.DSH_FAKE_STATE
  let seen = 0
  if (state) {
    try { seen = readFileSync(state, 'utf8').length } catch { seen = 0 }
    appendFileSync(state, 'x')
  }
  // A numbered variant: the nth dump (1-based) answers its own tree. Lets a test hand back a
  // narrower dump first and the full one after, which is the order that used to bump the version.
  const nth = process.env.DSH_FAKE_LAYOUT_NTH ? JSON.parse(process.env.DSH_FAKE_LAYOUT_NTH) : null
  if (nth) {
    out(nth[Math.min(seen, nth.length - 1)] || '')
  } else {
    out(seen === 0
      ? (process.env.DSH_FAKE_LAYOUT_FIRST || '')
      : (process.env.DSH_FAKE_LAYOUT_LATER ?? process.env.DSH_FAKE_LAYOUT_FIRST ?? ''))
  }
}

// `ui find` answers the JSON the real CLI prints: one object without `--all`, an array with it.
// `DSH_FAKE_FIND_CODE` simulates a selector nothing matched (exit 1 and a timeout line).
if (group === 'ui' && verb === 'find') {
  out(process.env.DSH_FAKE_FIND || '{"type":"Text","text":"设置","bounds":[100,200,300,260],"clickable":true}')
  process.exit(Number(process.env.DSH_FAKE_FIND_CODE || '0'))
}

if (group === 'ui' && verb === 'screenshot') {
  const at = argv.indexOf('--path')
  const path = at >= 0 ? argv[at + 1] : ''
  if (path) {
    mkdirSync(dirname(path), { recursive: true })
    // `DSH_FAKE_PNG_B64` carries real PNG bytes (base64) for the tests that decode the capture.
    const body = process.env.DSH_FAKE_PNG_B64
      ? Buffer.from(process.env.DSH_FAKE_PNG_B64, 'base64')
      : Buffer.from(process.env.DSH_FAKE_PNG || 'fake-png-bytes')
    writeFileSync(path, body)
  }
  out('screenshot ok')
}

// `docs` answers one search hit and a two-line body, so a search+open call can be asserted without
// the real offline doc set.
if (group === 'docs' && verb === 'search') {
  out(process.env.DSH_FAKE_DOCS_SEARCH || 'sample/doc-1\n  Title: Sample doc\n  Content: A short snippet about the subject.\n')
}
if (group === 'docs' && verb === 'read') {
  out(process.env.DSH_FAKE_DOCS_READ || 'line one\nline two\n')
}

// `log` answers canned hilog lines, so `observe {log:…}` can be asserted. `DSH_FAKE_LOG_CODE` lets a
// case simulate a log read that failed outright (an unreadable device), which must not read as clean.
if (group === 'log') {
  if (process.env.DSH_FAKE_LOG) process.stdout.write(process.env.DSH_FAKE_LOG)
  if (argv.includes('--follow') && process.env.DSH_FAKE_LOG_HOLD_MS) {
    followHolding = true
    const extra = process.env.DSH_FAKE_LOG_EXTRA
    let tick = 0
    const timer = setInterval(() => {
      if (extra) process.stdout.write(extra.replaceAll('{n}', String(++tick)))
    }, 100)
    timer.unref?.()
    setTimeout(() => process.exit(Number(process.env.DSH_FAKE_LOG_CODE || '0')), Number(process.env.DSH_FAKE_LOG_HOLD_MS))
  } else {
    process.exit(Number(process.env.DSH_FAKE_LOG_CODE || '0'))
  }
}

// `build` answers canned build output with a chosen exit code, so a failed `hmos_deploy` can be
// asserted (colour frames, error wording) without running hvigor.
if (group === 'build') {
  if (process.env.DSH_FAKE_BUILD) process.stdout.write(process.env.DSH_FAKE_BUILD)
  process.exit(Number(process.env.DSH_FAKE_BUILD_CODE || '0'))
}

// `run` answers the whole deploy path's output — build/install/launch lines plus the CLI's own
// smoke check — with a chosen exit code. Unset, it stays silent and exits 0 (the shape the deploy
// cases written before the smoke check assume). `DSH_FAKE_SLEEP_MS` keeps its long-run meaning, so
// the cancellation cases still cancel a live child instead of a finished one.
if (group === 'run' && !process.env.DSH_FAKE_SLEEP_MS) {
  if (process.env.DSH_FAKE_RUN) process.stdout.write(process.env.DSH_FAKE_RUN)
  process.exit(Number(process.env.DSH_FAKE_RUN_CODE || '0'))
}

// A stand-in for a long build. `DSH_FAKE_STUBBORN` makes it ignore SIGTERM, so only the caller's
// SIGKILL escalation ends it — the case that matters when a cancelled build would otherwise keep
// holding the device.
if (followHolding) {
  // held by the log follow timer set above
} else if (process.env.DSH_FAKE_SLEEP_MS) {
  if (process.env.DSH_FAKE_STUBBORN) process.on('SIGTERM', () => { /* hold on until SIGKILL */ })
  setTimeout(() => process.exit(0), Number(process.env.DSH_FAKE_SLEEP_MS))
} else {
  // Interaction verbs (click/text/swipe/...) succeed silently: argv shape is asserted by the caller.
  out('')
}

/**
 * Tool-call behavior driven end to end through `execute()` with a stand-in devecocli
 * (`fake-devecocli.js`); shared fixtures live in `tools-helpers.ts`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CAN_SPAWN, INSTANCES, dir, mountAll, exec, installToolsHooks } from './tools-helpers.js'

installToolsHooks()

describe.skipIf(!CAN_SPAWN)('hmos_setup', () => {
  const setup = () => mountAll().find((def) => def.name === 'hmos_setup')
  const argvLines = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))

  it('scaffolds an app, signs a project, and creates an instance', async () => {
    const argvLog = join(dir, 'setup-argv.log')
    process.env.DSH_FAKE_ARGV_LOG = argvLog
    try {
      const scaffolded = await setup().execute({ action: 'app', appName: 'Demo', apiLevel: 21 }, exec)
      expect(scaffolded.ok).toBe(true)
      expect(argvLines()[0]).toEqual(['create', '--app-name', 'Demo', '--api-level', '21'])
      // `signature generate` has no --project: it signs the project it is standing in.
      mkdirSync(join(dir, 'signme'), { recursive: true })
      writeFileSync(join(dir, 'signme', 'build-profile.json5'), '{}')
      const signed = await setup().execute({ action: 'sign', projectPath: 'signme', force: true }, exec)
      expect(signed.ok).toBe(true)
      expect(argvLines()[1]).toEqual(['signature', 'generate', '--force'])
      const created = await setup().execute({ action: 'create-instance', name: 'Pura X View', deviceType: 'foldable', osVersion: 'HarmonyOS 6.0.1(21)' }, exec)
      expect(created.ok).toBe(true)
      expect(argvLines()[2]).toEqual([
        'emulator', 'create', 'Pura X View', '--device-type', 'foldable', '--os-version', 'HarmonyOS 6.0.1(21)',
      ])
    } finally {
      delete process.env.DSH_FAKE_ARGV_LOG
    }
  })

  it('names the missing login when a signature fails without an account', async () => {
    // Without an account `signature generate` cannot write signing materials, and its own output does not say
    // so. The failure carries the login state and the command that fixes it, so the caller needs no second
    // question — and the account is asked about only after the failure, never on the happy path.
    mkdirSync(join(dir, 'nosign'), { recursive: true })
    writeFileSync(join(dir, 'nosign', 'build-profile.json5'), '{}')
    const argvLog = join(dir, 'nosign-argv.log')
    process.env.DSH_FAKE_ARGV_LOG = argvLog
    process.env.DSH_FAKE_SIGN = 'Error: no certificate available\n'
    process.env.DSH_FAKE_SIGN_CODE = '1'
    // The CLI prints this and still exits 0, which is exactly why the exit code is not the signal.
    process.env.DSH_FAKE_AUTH = 'Not logged in\n'
    try {
      const failed = await setup().execute({ action: 'sign', projectPath: 'nosign' }, exec)
      expect(failed.ok).toBe(false)
      expect(failed.signedIn).toBe(false)
      expect(failed.error).toContain('devecocli auth login')
      expect(argvLines().map((line) => line.slice(0, 2))).toEqual([['signature', 'generate'], ['auth', 'status']])
    } finally {
      delete process.env.DSH_FAKE_ARGV_LOG
      delete process.env.DSH_FAKE_SIGN
      delete process.env.DSH_FAKE_SIGN_CODE
      delete process.env.DSH_FAKE_AUTH
      delete process.env.DSH_FAKE_AUTH_CODE
    }
  })

  it('does not blame the account when the login state could not be read', async () => {
    // The extra read is what turns a bare "signature failed" into a diagnosis; when that read itself fails the
    // cause stays open, so neither the account nor its fix may be named.
    mkdirSync(join(dir, 'nosign2'), { recursive: true })
    writeFileSync(join(dir, 'nosign2', 'build-profile.json5'), '{}')
    process.env.DSH_FAKE_SIGN = 'Error: no certificate available\n'
    process.env.DSH_FAKE_SIGN_CODE = '1'
    process.env.DSH_FAKE_AUTH_CODE = '1'
    try {
      const failed = await setup().execute({ action: 'sign', projectPath: 'nosign2' }, exec)
      expect(failed.ok).toBe(false)
      expect(failed.signedIn).toBe(null)
      expect(failed.error).not.toContain('未登录华为开发者账号')
      expect(failed.error).toContain('未能确认登录状态')
    } finally {
      delete process.env.DSH_FAKE_SIGN
      delete process.env.DSH_FAKE_SIGN_CODE
      delete process.env.DSH_FAKE_AUTH_CODE
    }
  })

  it('asks for a release build, a named ability and a fresh install when told to', async () => {
    // Three flags the CLI has: they are the difference between a debug artifact and a shipped one, and
    // between launching the entry ability and a named one.
    mkdirSync(join(dir, 'rel'), { recursive: true })
    writeFileSync(join(dir, 'rel', 'build-profile.json5'), '{"modules":[{"name":"entry"}]}')
    const argvLog = join(dir, 'rel-argv.log')
    process.env.DSH_FAKE_ARGV_LOG = argvLog
    try {
      const deploy = mountAll().find((def) => def.name === 'hmos_deploy')
      const built = await deploy.execute({ projectPath: 'rel', buildOnly: true, buildMode: 'release' }, exec)
      expect(built.ok).toBe(true)
      const ran = await deploy.execute({ projectPath: 'rel', device: 'emulator-5554', skipBuild: true, ability: 'EntryAbility', uninstall: true }, exec)
      expect(ran.ok).toBe(true)
      const lines = readFileSync(argvLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      // The flags are echoed back: without that a release build and a debug one look identical.
      expect(built.buildMode).toBe('release')
      expect(ran.buildMode).toBe('debug')
      expect(ran.ability).toBe('EntryAbility')
      expect(ran.uninstall).toBe(true)
      expect(lines[0]).toEqual(['build', '--build-mode', 'release', '--modules', 'entry'])
      expect(lines[1]).toEqual([
        'run', '--device', 'emulator-5554', '--module', 'entry', '--ability', 'EntryAbility', '--uninstall', '--skip-build',
      ])
      // A mode the CLI does not have is refused here rather than after a build.
      expect((await deploy.execute({ projectPath: 'rel', buildOnly: true, buildMode: 'fast' }, exec)).error)
        .toContain('debug、release')
    } finally {
      delete process.env.DSH_FAKE_ARGV_LOG
    }
  })

  it('answers a missing name or app name before spawning anything', async () => {
    const noApp = await setup().execute({ action: 'app' }, exec)
    expect(noApp.ok).toBe(false)
    expect(noApp.error).toContain('appName')
    const noName = await setup().execute({ action: 'delete-instance' }, exec)
    expect(noName.ok).toBe(false)
    expect(noName.error).toContain('name')
    expect((await setup().execute({ action: 'nonsense' }, exec)).error).toContain('unknown action')
  })
})

// The window list is what every window-scoped action needs before it can name a window.

describe.skipIf(!CAN_SPAWN)('emu controls', () => {
  const argvLines = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const lastArgv = () => argvLines()[argvLines().length - 1]
  const emu = () => mountAll().find((def) => def.name === 'hmos_emu')

  afterEach(() => {
    delete process.env.DSH_FAKE_EMU
    delete process.env.DSH_FAKE_EMU_CODE
  })

  it('lists the instances the CLI reports alongside its own notices', async () => {
    // Measured: the CLI appends a version notice after its JSON (`New version 1.3.5 available` on 1.3.4), and
    // that trailing line made the whole output unparseable — so this list came back empty on a real machine
    // while the clean-JSON fixture kept the tests green.
    const saved = process.env.DSH_FAKE_INSTANCES
    process.env.DSH_FAKE_INSTANCES = '[\n  {"name":"Pura 90","status":"running","serial":"127.0.0.1:5555","deviceType":"phone","osVersion":"HarmonyOS 6.1.1(24)"}\n]\n\nNew version 1.3.5 available, run `devecocli update` to upgrade\n'
    try {
      const result = await emu().execute({ action: 'list' }, exec)
      expect(result.ok).toBe(true)
      expect(result.instances).toEqual([
        { name: 'Pura 90', status: 'running', serial: '127.0.0.1:5555', osVersion: 'HarmonyOS 6.1.1(24)' },
      ])
    } finally {
      if (saved === undefined) delete process.env.DSH_FAKE_INSTANCES
      else process.env.DSH_FAKE_INSTANCES = saved
    }
  })

  it('rotates a running instance with the direction it was given', async () => {
    const result = await emu().execute({ action: 'rotate', name: 'Pixel', direction: 'left' }, exec)
    expect(result.ok).toBe(true)
    expect(lastArgv()).toEqual(['emulator', 'rotate', '--target', 'Pixel', 'left'])
  })

  it('sets a folded shape and a motion scene as the verbs name them', async () => {
    // Both take a value, so the value is the last argv entry. `fold`'s accepted shapes depend on the
    // device model — the CLI prints its own mapping on a bad one — while `scene`'s three are fixed.
    const folded = await emu().execute({ action: 'fold', name: 'Pixel', state: 'half-open' }, exec)
    expect(folded.ok).toBe(true)
    expect(lastArgv()).toEqual(['emulator', 'fold', '--target', 'Pixel', 'half-open'])
    const moving = await emu().execute({ action: 'scene', name: 'Pixel', type: 'drivingNavigation' }, exec)
    expect(moving.ok).toBe(true)
    expect(lastArgv()).toEqual(['emulator', 'scene', '--target', 'Pixel', 'drivingNavigation'])
    // The value is the action's whole meaning, so a missing one is answered here, before a spawn.
    const empty = await emu().execute({ action: 'fold', name: 'Pixel' }, exec)
    expect(empty.ok).toBe(false)
    expect(empty.error).toContain('state')
  })

  it('refuses a control without the value that gives it meaning, before spawning anything', async () => {
    const noDirection = await emu().execute({ action: 'volume', name: 'Pixel' }, exec)
    expect(noDirection.ok).toBe(false)
    expect(noDirection.error).toContain('需要 direction')
    // Each verb accepts its own two choices, not the union: `volume left` is a CLI error otherwise.
    const crossed = await emu().execute({ action: 'volume', name: 'Pixel', direction: 'left' }, exec)
    expect(crossed.ok).toBe(false)
    expect(crossed.error).toContain('up|down')
    const emptyBattery = await emu().execute({ action: 'battery', name: 'Pixel' }, exec)
    expect(emptyBattery.ok).toBe(false)
    expect(emptyBattery.error).toContain('level')
    const emptyGeo = await emu().execute({ action: 'geolocation', name: 'Pixel' }, exec)
    expect(emptyGeo.ok).toBe(false)
    expect(emptyGeo.error).toContain('longitude')
    // Nothing was asked of the CLI: the log file was never created.
    expect(existsSync(process.env.DSH_FAKE_ARGV_LOG)).toBe(false)
  })

  it('maps a partial geolocation onto the flags the CLI names, heading included', async () => {
    const result = await emu().execute({ action: 'geolocation', name: 'Pixel', latitude: 31.23, longitude: 121.47, heading: 90 }, exec)
    expect(result.ok).toBe(true)
    expect(lastArgv()).toEqual([
      'emulator', 'geolocation', '--target', 'Pixel',
      '--longitude', '121.47', '--latitude', '31.23', '--direction', '90',
    ])
  })

  it('targets the running instance when a control is given no name', async () => {
    // `name` is optional in the schema and both sibling tools already default to the running instance.
    const result = await emu().execute({ action: 'rotate', direction: 'left' }, exec)
    expect(result.ok).toBe(true)
    expect(lastArgv()[0]).toBe('emulator')
    expect(lastArgv().slice(0, 4)).toEqual(['emulator', 'rotate', '--target', lastArgv()[3]])
    expect(lastArgv()[4]).toBe('left')
  })

  it('fails a stop whose instance does not exist instead of reporting success', async () => {
    // `emulator stop <unknown>` exits 0 without touching anything: the list is what decides.
    const saved = process.env.DSH_FAKE_INSTANCES
    process.env.DSH_FAKE_INSTANCES = '[]'
    try {
      const result = await emu().execute({ action: 'stop', name: 'NoSuchInst' }, exec)
      expect(result.ok).toBe(false)
      expect(result.error).toContain('NoSuchInst')
    } finally {
      process.env.DSH_FAKE_INSTANCES = saved
    }
  })

  it('strips colour frames from what a failing control reports', async () => {
    process.env.DSH_FAKE_EMU = '\u001b[31m--level must be in [0, 100].\u001b[39m'
    process.env.DSH_FAKE_EMU_CODE = '1'
    const result = await emu().execute({ action: 'battery', name: 'Pixel', level: 50 }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('--level must be in [0, 100].')
    expect(result.error).not.toContain('\u001b')
  })

  it('rejects a number it cannot read instead of injecting half a position', async () => {
    // `latitude: 'abc'` used to look like "latitude not given", so the call injected only longitude
    // and reported success: a wrong position with a green result.
    const result = await emu().execute({ action: 'geolocation', name: 'Pixel', longitude: 121.4, latitude: 'abc' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('latitude')
    expect(existsSync(process.env.DSH_FAKE_ARGV_LOG)).toBe(false)
  })

  it('presses power without needing a value', async () => {
    const result = await emu().execute({ action: 'power', name: 'Pixel' }, exec)
    expect(result.ok).toBe(true)
    expect(lastArgv()).toEqual(['emulator', 'power', '--target', 'Pixel'])
  })

  it('answers an unknown action before asking for a name', async () => {
    const result = await emu().execute({ action: 'rotatee' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('unknown action')
  })

  it('passes the version gate through in the CLI words rather than inventing one', async () => {
    process.env.DSH_FAKE_EMU = 'Emulator scene control commands require Emulator 7.0 or later.'
    process.env.DSH_FAKE_EMU_CODE = '1'
    const result = await emu().execute({ action: 'shake', name: 'Pixel' }, exec)
    expect(result.ok).toBe(false)
    expect(result.code).toBe(1)
    expect(result.error).toContain('Emulator 7.0 or later')
  })
})

// `build clean` and a narrowed `--modules` are the two build options whose value is entirely in the
// argv: clean must not touch a device, and a narrowed build must name every module it was given.

describe.skipIf(!CAN_SPAWN)('hmos_device', () => {
  const argvLines = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const lastArgv = () => argvLines()[argvLines().length - 1]
  const device = () => mountAll().find((def) => def.name === 'hmos_device')
  const DEVICES = '["127.0.0.1:5555"]'

  beforeEach(() => { process.env.DSH_FAKE_DEVICES = DEVICES })
  afterEach(() => {
    delete process.env.DSH_FAKE_DEVICES
    delete process.env.DSH_FAKE_DEVICE_VIEW
    delete process.env.DSH_FAKE_DEVICE_VIEW_CODE
    delete process.env.DSH_FAKE_DEVICE_OUT
    delete process.env.DSH_FAKE_DEVICE_CODE
    delete process.env.DSH_FAKE_EXIST_CODE
  })

  it('answers the device detail as JSON, from the device it was told to use', async () => {
    process.env.DSH_FAKE_DEVICE_VIEW = JSON.stringify({ name: 'Pixel', serial: '127.0.0.1:5555', kind: 'emulator', deviceType: 'phone', osVersion: 'HarmonyOS 6.0.1' })
    const result = await device().execute({ action: 'view' }, exec)
    expect(result.ok).toBe(true)
    expect(result.info).toMatchObject({ serial: '127.0.0.1:5555', kind: 'emulator' })
    expect(lastArgv()).toEqual(['device', 'view', '-t', '127.0.0.1:5555', '--format', 'json'])
  })

  it('keeps a prose answer from view instead of reporting an empty success', async () => {
    // A view that did not print JSON is still an answer; an empty body would read as "nothing to say".
    process.env.DSH_FAKE_DEVICE_VIEW = 'No connected device found.'
    const result = await device().execute({ action: 'view' }, exec)
    expect(result.info).toBeUndefined()
    expect(result.output).toContain('No connected device found')
  })

  // Every command appends the CLI's own upgrade notice, and a caller reading `sqlite3` rows cannot tell
  // it from the answer: `1.3.13-alpha` once arrived as a row of the database.
  it('keeps the CLI upgrade notice out of the rows a query answers', async () => {
    process.env.DSH_FAKE_DEVICE_OUT = 't_palace\nt_palace_room\nNew cli version 1.3.13-alpha available, run devecocli update to upgrade\n'
    const result = await device().execute({ action: 'sqlite3', remote: '/data/local/tmp/test.db' }, exec)
    expect(result.ok).toBe(true)
    expect(result.output).toBe('t_palace\nt_palace_room')
    expect('error' in result).toBe(false)
  })

  it('refuses an upload whose local file is not there, before asking the device', async () => {
    const result = await device().execute({ action: 'send', remote: '/data/local/tmp/x.db', local: 'missing.db' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('本地文件不存在')
    // The device lookup itself is a CLI call, so the assertion is that no transfer was asked for.
    expect(argvLines().some((a) => a[0] === 'device' && a[1] === 'file')).toBe(false)
  })

  it('sends a workspace-relative file as an absolute path, and receives into a directory it makes', async () => {
    writeFileSync(join(dir, 'app.db'), 'bytes')
    const sent = await device().execute({ action: 'send', remote: '/data/local/tmp/app.db', local: 'app.db' }, exec)
    expect(sent.ok).toBe(true)
    expect(lastArgv()).toEqual(['device', 'file', 'send', '--device', '127.0.0.1:5555', join(dir, 'app.db'), '/data/local/tmp/app.db'])

    // `nested/` does not exist yet: a download is allowed to be the thing that creates it.
    const got = await device().execute({ action: 'recv', remote: '/data/local/tmp/app.db', local: 'nested/app.db' }, exec)
    expect(got.ok).toBe(true)
    expect(got.local).toBe(join(dir, 'nested', 'app.db'))
    expect(existsSync(join(dir, 'nested'))).toBe(true)
    expect(lastArgv()).toEqual(['device', 'file', 'recv', '--device', '127.0.0.1:5555', '/data/local/tmp/app.db', join(dir, 'nested', 'app.db')])
  })

  it('runs a query as the words a shell would hand over, defaulting to a table list', async () => {
    process.env.DSH_FAKE_DEVICE_OUT = 'users\norders\n'
    const listed = await device().execute({ action: 'sqlite3', remote: '/data/app/db/base.db' }, exec)
    expect(listed.ok).toBe(true)
    expect(listed.output).toContain('users')
    expect(lastArgv()).toEqual(['device', 'sqlite3', '--device', '127.0.0.1:5555', '/data/app/db/base.db', '.tables'])

    const queried = await device().execute({ action: 'sqlite3', remote: '/data/app/db/base.db', sql: 'select count(*) from users' }, exec)
    expect(queried.ok).toBe(true)
    expect(lastArgv()).toEqual(['device', 'sqlite3', '--device', '127.0.0.1:5555', '/data/app/db/base.db', 'select', 'count(*)', 'from', 'users'])
  })

  it('normalizes a forward-slash drive path before the CLI joins it with its own cwd', async () => {
    // devecocli reads `E:/x` as relative and lands under `<cwd>\E:/x`; native separators are expected.
    if (process.platform !== 'win32') return
    const real = join(process.cwd(), 'package.json')
    const sent = await device().execute({ action: 'send', local: real.replace(/\\/g, '/'), remote: '/data/local/tmp/package.json' }, exec)
    expect(sent.ok).toBe(true)
    expect(lastArgv()).toEqual(['device', 'file', 'send', '--device', '127.0.0.1:5555', real, '/data/local/tmp/package.json'])
  })

  it('answers exists true for a path the device has, and false for one it does not', async () => {
    const there = await device().execute({ action: 'exists', remote: '/system/bin/ls' }, exec)
    expect(there.ok).toBe(true)
    expect(there.exists).toBe(true)
    expect(lastArgv()).toEqual(['device', 'file', 'exist', '--device', '127.0.0.1:5555', '/system/bin/ls'])

    // The CLI exits 1 for a missing path, but "no such file" is the answer, not a failed question.
    process.env.DSH_FAKE_EXIST_CODE = '1'
    const gone = await device().execute({ action: 'exists', remote: '/nope/missing.db' }, exec)
    expect(gone.ok).toBe(true)
    expect(gone.exists).toBe(false)
  })

  it('requires a path for exists, before asking the device', async () => {
    const result = await device().execute({ action: 'exists' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('exists 需要 remote')
    expect(argvLines().some((a) => a[0] === 'device' && a[1] === 'file')).toBe(false)
  })

  it('drives one installed app with device app start/stop/cleardata and its bundle', async () => {
    for (const action of ['start', 'stop', 'cleardata']) {
      const args: any = { action, bundle: 'com.example.app' }
      if (action === 'start') args.ability = 'EntryAbility'
      const result = await device().execute(args, exec)
      expect(result.ok).toBe(true)
      expect(result.bundle).toBe('com.example.app')
      if (action === 'start') expect(result.ability).toBe('EntryAbility')
      expect(lastArgv()).toEqual([
        'device', 'app', action, '--device', '127.0.0.1:5555', '--bundle', 'com.example.app',
        ...(action === 'start' ? ['--ability', 'EntryAbility'] : []),
      ])
    }
  })

  it('refuses start without ability, before calling the device', async () => {
    const log = process.env.DSH_FAKE_ARGV_LOG
    const before = existsSync(log) ? argvLines().length : 0
    const result = await device().execute({ action: 'start', bundle: 'com.example.app' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('start 需要 ability')
    expect(existsSync(log) ? argvLines().length : 0).toBe(before)
  })

  it('refuses an app action without bundle, before asking the device', async () => {
    const result = await device().execute({ action: 'cleardata' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('cleardata 需要 bundle')
    const log = process.env.DSH_FAKE_ARGV_LOG
    expect(existsSync(log) ? argvLines().some((a) => a[0] === 'device' && a[1] === 'app') : false).toBe(false)
  })

  it('reports a failed app action with the CLI error and without its colour', async () => {
    process.env.DSH_FAKE_DEVICE_OUT = '\u001b[31merror: bundle not installed\u001b[39m'
    process.env.DSH_FAKE_DEVICE_CODE = '1'
    const result = await device().execute({ action: 'start', bundle: 'com.missing.app', ability: 'EntryAbility' }, exec)
    expect(result.ok).toBe(false)
    expect(result.action).toBe('start')
    expect(result.code).toBe(1)
    expect(result.error).toContain('bundle not installed')
    expect(result.error).not.toContain('\u001b')
  })

  it('fails a database the device could not run, and strips colour from a failed transfer', async () => {
    // The transport exits 0 while the device-side shell rejects the words it was handed.
    process.env.DSH_FAKE_DEVICE_OUT = '/bin/sh: syntax error: unexpected ('
    const shell = await device().execute({ action: 'sqlite3', remote: '/data/app/db/base.db', sql: 'select count(*) from users' }, exec)
    expect(shell.ok).toBe(false)
    expect(shell.error).toContain('/bin/sh:')
    process.env.DSH_FAKE_DEVICE_OUT = 'Error: unable to open database "/data/app/db/base.db"'
    const missing = await device().execute({ action: 'sqlite3', remote: '/data/app/db/base.db' }, exec)
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('unable to open database')
    process.env.DSH_FAKE_DEVICE_OUT = '\u001b[31mno such file\u001b[39m'
    process.env.DSH_FAKE_DEVICE_CODE = '1'
    const failed = await device().execute({ action: 'recv', remote: '/data/local/tmp/x', local: 'x' }, exec)
    expect(failed.ok).toBe(false)
    expect(failed.error).not.toContain('\u001b')
    delete process.env.DSH_FAKE_DEVICE_OUT
    delete process.env.DSH_FAKE_DEVICE_CODE
  })

  it('keeps a device-shaped local path inside the workspace instead of the drive root', async () => {
    // On Windows a leading slash is absolute and `resolve` reads it against the current drive's root:
    // `recv` would write to `C:\data\x.db`. On POSIX the same string really is absolute, so the
    // assertion splits rather than pretending the two platforms agree.
    const got = await device().execute({ action: 'recv', remote: '/data/local/tmp/x.db', local: '/data/x.db' }, exec)
    expect(got.ok).toBe(true)
    expect(got.local).toBe(process.platform === 'win32' ? join(dir, 'data', 'x.db') : '/data/x.db')
  })

  it('reports a failed transfer with the fields a caller reads', async () => {
    process.env.DSH_FAKE_DEVICE_OUT = 'adb: device offline'
    process.env.DSH_FAKE_DEVICE_CODE = '1'
    const result = await device().execute({ action: 'sqlite3', remote: '/data/app/db/base.db', sql: '.tables' }, exec)
    expect(result.ok).toBe(false)
    expect(result.code).toBe(1)
    expect(result.timedOut).toBe(false)
    expect(result.error).toContain('device offline')
  })

  it('answers an unknown action before probing for a device', async () => {
    // No instance is running here, so a check that ran second would report "no running emulator" to a
    // caller whose mistake was the action — and would spend a spawn doing it.
    process.env.DSH_FAKE_INSTANCES = '[]'
    try {
      const result = await device().execute({ action: 'shell' }, exec)
      expect(result.ok).toBe(false)
      expect(result.error).toContain('unknown action')
      expect(existsSync(process.env.DSH_FAKE_ARGV_LOG)).toBe(false)
    } finally {
      process.env.DSH_FAKE_INSTANCES = INSTANCES
    }
  })

  it('says there is no device instead of letting the CLI report one', async () => {
    // The running-serial lookup reads `emulator list`, so an empty instance list is what "no device"
    // means here — the device list is a different question.
    process.env.DSH_FAKE_INSTANCES = '[]'
    try {
      const result = await device().execute({ action: 'view' }, exec)
      expect(result.ok).toBe(false)
      expect(result.error).toContain('没有正在运行的模拟器')
    } finally {
      process.env.DSH_FAKE_INSTANCES = INSTANCES
    }
  })
})

/**
 * Tool-call behavior driven end to end through `execute()` with a stand-in devecocli
 * (`fake-devecocli.js`); shared fixtures live in `tools-helpers.ts`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CAN_SPAWN, INSTANCES, dir, mountAll, exec, installToolsHooks } from './tools-helpers.js'

installToolsHooks()

describe.skipIf(!CAN_SPAWN)('deploy module list', () => {
  it('passes an explicit module through and says the list was unreadable', async () => {
    mkdirSync(join(dir, 'proj'), { recursive: true })
    // Legal JSON5 (single-quoted keys) that `stripJson5` does not cover, so the list cannot be read.
    writeFileSync(join(dir, 'proj', 'build-profile.json5'), "{ 'modules': [ { 'name': 'entry' } ] }")
    const deploy = mountAll().find((def) => def.name === 'hmos_deploy')
    const result = await deploy.execute({ projectPath: 'proj', buildOnly: true, module: 'entry' }, exec)
    expect(result.ok).toBe(true)
    expect(result.note).toContain('未能从 build-profile.json5 读出模块名')
    const argv = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const build = argv.find((a) => a[0] === 'build')
    expect(build).toContain('entry')
  })

  it('still rejects a module the project really lacks', async () => {
    mkdirSync(join(dir, 'proj2'), { recursive: true })
    writeFileSync(join(dir, 'proj2', 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    const deploy = mountAll().find((def) => def.name === 'hmos_deploy')
    const result = await deploy.execute({ projectPath: 'proj2', buildOnly: true, module: 'nope' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('不属于该工程')
    expect(result.error).toContain('entry')
  })

  it('reads a module list whose trailing comma is followed by a comment', async () => {
    // Real project files carry both. The trailing-comma lookahead runs before comments are stripped, so it
    // has to skip them too — otherwise the whole configuration reads as unparsable and the list comes back
    // empty, which the panel shows as a project with no modules.
    mkdirSync(join(dir, 'proj3'), { recursive: true })
    writeFileSync(join(dir, 'proj3', 'build-profile.json5'), '{ "modules": [ { "name": "entry" }, /* added later */ ] }')
    const deploy = mountAll().find((def) => def.name === 'hmos_deploy')
    const accepted = await deploy.execute({ projectPath: 'proj3', buildOnly: true, module: 'entry' }, exec)
    expect(accepted.ok).toBe(true)
    expect(accepted.note ?? '').not.toContain('未能从 build-profile.json5 读出模块名')
    // The decisive half: a name the project does not have is refused, which is only possible if the list was
    // actually read.
    const rejected = await deploy.execute({ projectPath: 'proj3', buildOnly: true, module: 'nope' }, exec)
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('不属于该工程')
  })
})

// A failed build reaches the caller twice — the parsed errors and the tail — and hvigor writes
// both inside colour frames. Its entry-list check also stops the build with a message that hides
// the page's own diagnostics, so the message has to carry that warning itself.

describe.skipIf(!CAN_SPAWN)('deploy failure output', () => {
  it('strips the colour frames and explains the page-missing message', async () => {
    mkdirSync(join(dir, 'proj3'), { recursive: true })
    writeFileSync(join(dir, 'proj3', 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    process.env.DSH_FAKE_BUILD = [
      '\u001b[31m10906403 ArkTS Compiler Error',
      "Error Message: Page 'C:/Temp/proj3/entry/src/main/ets/pages/Gone.ets' does not exist. \u001b[39m",
      '\u001b[32mBUILD FAILED\u001b[39m',
    ].join('\r\n')
    process.env.DSH_FAKE_BUILD_CODE = '1'
    const deploy = mountAll().find((def) => def.name === 'hmos_deploy')
    const result = await deploy.execute({ projectPath: 'proj3', buildOnly: true, module: 'entry' }, exec)
    delete process.env.DSH_FAKE_BUILD
    delete process.env.DSH_FAKE_BUILD_CODE
    expect(result.ok).toBe(false)
    expect(result.tail).not.toContain('\u001b')
    expect(result.tail).toContain('does not exist')
    expect(result.note).toContain('页面开始编译之前')
  })

  // A failed build should not cost a round of "what now": the answer names the next step.
  it('names the next step when the build failed with ArkTS errors', async () => {
    mkdirSync(join(dir, 'proj4'), { recursive: true })
    writeFileSync(join(dir, 'proj4', 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    process.env.DSH_FAKE_BUILD = [
      '1 ERROR: 10505001 ArkTS Compiler Error',
      'Error Message: Expression expected. At File: entry/src/main/ets/pages/A.ets:3:7',
      'COMPILE RESULT:FAIL {ERROR:1 WARN:0}',
    ].join('\n')
    process.env.DSH_FAKE_BUILD_CODE = '1'
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: 'proj4', buildOnly: true }, exec)
    delete process.env.DSH_FAKE_BUILD
    delete process.env.DSH_FAKE_BUILD_CODE
    expect(result.errorCount).toBe(1)
    expect(result.note).toContain('hmos_lint')
  })
})

// `verify` answers "is this change right", which the build result cannot: the app can install, launch
// and throw on its first screen. The cases below are the answers that must never be silent — an
// unreadable log is not a clean log, and a deploy nobody verified is not a pass.

describe.skipIf(!CAN_SPAWN)('deploy verify', () => {
  const SERIAL = '127.0.0.1:5555'
  const deploy = () => mountAll().find((def) => def.name === 'hmos_deploy')
  const argvLines = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  // `bundle` defaults to what AppScope/app.json5 carries: the log is read per app, so the project
  // fixture needs one. An empty value plants the project without it (the unknown-verdict case).
  const project = (name = 'vproj', bundle = 'com.example.vproj') => {
    mkdirSync(join(dir, name, 'AppScope'), { recursive: true })
    writeFileSync(join(dir, name, 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    if (bundle) writeFileSync(join(dir, name, 'AppScope', 'app.json5'), `{ "app": { "bundleName": "${bundle}" } }`)
    return name
  }
  // One hilog ERROR record, one FATAL, and the launch line that shows the deploy reached the app.
  const LOG_FAULTS = [
    '10-31 13:20:01.123 1000 1000 I C02c02/App: started',
    '10-31 13:20:02.000 1000 1000 E C02c02/JSApp: TypeError: undefined is not a function',
    '10-31 13:20:03.000 1000 1000 F C02c02/Render: FATAL: frame dropped',
  ].join('\n')

  beforeEach(() => { process.env.DSH_FAKE_DEVICES = `["${SERIAL}"]` })
  afterEach(() => {
    delete process.env.DSH_FAKE_DEVICES
    delete process.env.DSH_FAKE_LOG
    delete process.env.DSH_FAKE_LOG_CODE
  })

  it('leaves a call without verify exactly as it was', async () => {
    const result = await deploy().execute({ projectPath: project(), device: SERIAL }, exec)
    expect(result.ok).toBe(true)
    expect(result.verify).toBeUndefined()
    expect(result.note ?? '').not.toContain('verify')
    // The check costs work: neither a log read nor a capture may happen when nobody asked for one.
    const argv = argvLines()
    expect(argv.some((a) => a[0] === 'log')).toBe(false)
    expect(argv.some((a) => a[0] === 'ui' && a[1] === 'screenshot')).toBe(false)
  })

  it('fails on crash evidence, with the screen that was showing', async () => {
    process.env.DSH_FAKE_LOG = LOG_FAULTS
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.ok).toBe(true)
    expect(result.verify.verdict).toBe('fail')
    expect(result.verify.errorCount).toBe(2)
    expect(result.verify.crashCount).toBe(2)
    expect(result.verify.errors.map((e) => e.tag)).toEqual(['JSApp', 'Render'])
    expect(result.verify.screenshot).toContain('screenshots')
    expect(existsSync(result.verify.screenshot)).toBe(true)
    expect(result.verify.waitMs).toBe(0)
    expect(result.verify.bundle).toBe('com.example.vproj')
    expect(result.verify.durationMs).toBeGreaterThanOrEqual(0)
    // The log read is scoped to the app: an idle emulator writes its own ERROR records every few seconds.
    const log = argvLines().find((a) => a[0] === 'log')
    expect(log).toContain('--bundle-name')
    expect(log).toContain('com.example.vproj')
  })

  // Measured for real: a healthy deploy on the emulator carried 35 E records, all framework noise
  // (CONCUR qos, WMS root is null, Ace config parser, ResourceManager id -1). Reporting that as a
  // failure costs the caller a round hunting errors that are not the app's.
  it('passes a healthy window that carries framework ERROR noise', async () => {
    process.env.DSH_FAKE_LOG = [
      '10-31 13:20:01.123 1000 1000 I C02c02/App: started',
      '10-31 13:20:02.000 1000 1000 E C02c02/CONCUR: [Interface] task 15870 apply qos failed, errno = 4',
      '10-31 13:20:02.100 1000 1000 E C02c02/WMSAttribute: UpdateConfigurationSyncForAll: root is null',
    ].join('\n')
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('pass')
    expect(result.verify.crashCount).toBeUndefined()
    // The records are still handed over as context, and the verdict says why it ignored them.
    expect(result.verify.errorCount).toBe(2)
    expect(result.verify.errors.map((e) => e.tag)).toEqual(['CONCUR', 'WMSAttribute'])
    expect(result.verify.reason).toContain('没有崩溃特征')
    expect(result.verify.screenshot).toContain('screenshots')
  })

  // A healthy launch carries ~35 E records (measured, ~1.9 KB of result). They are context, not a
  // verdict, so only five survive as lines and the rest are folded into a per-tag tally.
  it('folds framework noise to five lines plus a tag tally', async () => {
    const lines = ['10-31 13:20:01.123 1000 1000 I C02c02/App: started']
    for (let i = 0; i < 12; i += 1) lines.push(`10-31 13:20:02.${String(i).padStart(3, '0')} 1000 1000 E C02c02/CONCUR: apply qos failed ${i}`)
    for (let i = 0; i < 9; i += 1) lines.push(`10-31 13:20:03.${String(i).padStart(3, '0')} 1000 1000 E C02c02/Ace: read system file failed ${i}`)
    process.env.DSH_FAKE_LOG = lines.join('\n')
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('pass')
    expect(result.verify.errorCount).toBe(21)
    expect(result.verify.errors).toHaveLength(5)
    expect(result.verify.errorTags).toEqual({ CONCUR: 12, Ace: 9 })
    expect(result.verify.reason).toContain('只列前 5 条')
    // Roughly what this saves: the folded answer is well under half the lines it summarises.
    expect(JSON.stringify(result.verify.errors).length).toBeLessThan(JSON.stringify(lines).length)
  })

  it('passes a log window that holds records but no fault', async () => {
    process.env.DSH_FAKE_LOG = '10-31 13:20:01.123 1000 1000 I C02c02/App: started'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('pass')
    expect(result.verify.errors).toEqual([])
    expect(result.verify.logLines).toBe(1)
  })

  it('answers unknown, not pass, when the log read fails', async () => {
    process.env.DSH_FAKE_LOG_CODE = '1'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('unknown')
    expect(result.verify.reason).toContain('读取设备日志失败')
    // The screen is still evidence, even when the log is not.
    expect(existsSync(result.verify.screenshot)).toBe(true)
  })

  it('answers unknown, not pass, when the log window is empty', async () => {
    // No DSH_FAKE_LOG: the read succeeds and returns nothing, which cannot be told from "checked, fine".
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('unknown')
    expect(result.verify.reason).toContain('没有可解析')
  })

  it('answers unknown, not pass, when the project carries no bundle name', async () => {
    // Device-wide ERROR records belong to system processes too, so without the app's bundle there is
    // nothing this check can honestly attribute to the change — and no log read is worth making.
    const result = await deploy().execute({ projectPath: project('nobundle', ''), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('unknown')
    expect(result.verify.reason).toContain('bundleName')
    expect(argvLines().some((a) => a[0] === 'log')).toBe(false)
  })

  it('fails when the app has no process after a successful launch', async () => {
    // `--bundle-name` reads the running process: no process is the app having died on its way up,
    // which is a failure of the change, not a failure to read.
    process.env.DSH_FAKE_LOG = "No running process found for bundle 'com.example.vproj'. Ensure the app is launched on the device before fetching logs."
    process.env.DSH_FAKE_LOG_CODE = '1'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('fail')
    expect(result.verify.errors[0].summary).toContain('找不到')
    expect(result.verify.screenshot).toContain('screenshots')
  })

  it('says verify did not run when the deploy failed', async () => {
    // The device pre-check refuses before anything is installed, so the app was never on screen.
    delete process.env.DSH_FAKE_DEVICES
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.ok).toBe(false)
    expect(result.verify).toBeUndefined()
    expect(result.note).toContain('未执行 verify')
    // The two no-device shapes are told apart: this one is "the device is not online", not "none exists".
    expect(result.note).toContain('设备未在线')
  })

  it('says verify does not apply without a device', async () => {
    process.env.DSH_FAKE_INSTANCES = '[]'
    try {
      const result = await deploy().execute({ projectPath: project(), verify: true }, exec)
      expect(result.ok).toBe(false)
      expect(result.error).toContain('没有正在运行的模拟器')
      expect(result.note).toContain('没有运行中的模拟器')
    } finally {
      process.env.DSH_FAKE_INSTANCES = INSTANCES
    }
  })

  it('says verify does not apply to clean and to buildOnly', async () => {
    const cleaned = await deploy().execute({ projectPath: project(), action: 'clean', verify: true }, exec)
    expect(cleaned.verify).toBeUndefined()
    expect(cleaned.note).toContain('action=clean')

    const built = await deploy().execute({ projectPath: project(), buildOnly: true, verify: true }, exec)
    expect(built.verify).toBeUndefined()
    expect(built.note).toContain('buildOnly=true')
  })

  it('reports the wait it actually used when the request is out of range', async () => {
    process.env.DSH_FAKE_LOG = '10-31 13:20:01.123 1000 1000 I C02c02/App: started'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: -5 }, exec)
    expect(result.verify.waitMs).toBe(0)
    expect(result.note).toContain('按 0 秒执行')
  })
})

// `devecocli run` performs its own smoke check after launching (process alive + pHash blank screen)
// and names the evidence it wrote. That verdict is already in the output of every deploy, so the
// tool reports it rather than making the caller read `tail` line by line.

describe.skipIf(!CAN_SPAWN)('deploy smoke check', () => {
  const SERIAL = '127.0.0.1:5555'
  const deploy = () => mountAll().find((def) => def.name === 'hmos_deploy')
  const project = () => {
    mkdirSync(join(dir, 'sproj', 'AppScope'), { recursive: true })
    writeFileSync(join(dir, 'sproj', 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    writeFileSync(join(dir, 'sproj', 'AppScope', 'app.json5'), '{ "app": { "bundleName": "com.example.sproj" } }')
    return 'sproj'
  }

  beforeEach(() => { process.env.DSH_FAKE_DEVICES = `["${SERIAL}"]` })
  afterEach(() => {
    delete process.env.DSH_FAKE_DEVICES
    delete process.env.DSH_FAKE_RUN
    delete process.env.DSH_FAKE_RUN_CODE
    delete process.env.DSH_FAKE_LOG
  })

  it('reports the CLI smoke failure and the crash log it wrote', async () => {
    process.env.DSH_FAKE_RUN = [
      'Launching com.example.sproj/EntryAbility...',
      'Smoke: FAIL_CRASH',
      '(bundle=com.example.sproj, device=127.0.0.1:5555).',
      'crash_log: /proj/.hvigor/smoke/run-1/crash.log',
    ].join('\n')
    process.env.DSH_FAKE_RUN_CODE = '1'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL }, exec)
    expect(result.ok).toBe(false)
    expect(result.smoke).toEqual({ verdict: 'fail_crash', crashLog: '/proj/.hvigor/smoke/run-1/crash.log' })
    expect(result.note).toContain('冒烟检查未通过')
  })

  it('reports a passing check without inventing one', async () => {
    process.env.DSH_FAKE_RUN = 'Smoke: PASS'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL }, exec)
    expect(result.ok).toBe(true)
    expect(result.smoke).toEqual({ verdict: 'pass' })
    expect(result.note ?? '').not.toContain('冒烟检查未通过')
  })

  // `--hotreload` starts a foreground watch session, so the two parameters were removed. The
  // parameter root is open, so an old prompt can still send them — a normal deploy running under that
  // name would be the caller believing a hot apply happened when nothing was hot.
  it('refuses the removed hot-reload parameters instead of silently deploying', async () => {
    process.env.DSH_FAKE_RUN = 'Smoke: PASS'
    for (const extra of [{ hotReload: 'start' }, { hotReloadApply: 'changed.list' }]) {
      const result = await deploy().execute({ projectPath: project(), device: SERIAL, ...extra }, exec)
      expect(result.ok).toBe(false)
      expect(result.error).toContain('热重载参数已移除')
    }
    // Nothing reached the CLI: this is a refusal, not a deploy that quietly ignored the request.
    const argv = existsSync(process.env.DSH_FAKE_ARGV_LOG)
      ? readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : []
    expect(argv.some((a) => a[0] === 'run')).toBe(false)
  })

  it('lets a smoke failure outrank a clean verify window', async () => {
    // Defensive: the CLI exits non-zero on a smoke failure, so this path only matters for a CLI
    // that does not — but the two answers must never contradict each other.
    process.env.DSH_FAKE_RUN = 'Smoke: FAIL_BLANK\nblank screen.\nscreenshot: /proj/.hvigor/smoke/run-2/blank.png'
    process.env.DSH_FAKE_LOG = '10-31 13:20:01.123 1000 1000 I C02c02/App: started'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL, verify: true, verifyWaitSec: 0 }, exec)
    expect(result.verify.verdict).toBe('fail')
    expect(result.verify.errors[0].summary).toContain('冒烟检查未通过')
    expect(result.verify.errors[0].summary).toContain('blank.png')
  })

  it('analyzes the local crash log the CLI wrote, in the same call', async () => {
    // The crash log is already on this machine, so one spawn returns the report — otherwise the
    // caller would spend a round pulling and reading 27 KB to learn one line.
    const crash = join(dir, 'smoke-crash.log')
    writeFileSync(crash, 'fake crash log body')
    process.env.DSH_FAKE_LOG = '【基本信息】\n故障原因：TypeError\n错误信息：Cannot read property id of null'
    process.env.DSH_FAKE_RUN = ['Smoke: FAIL_CRASH', '(bundle=com.example.sproj, device=127.0.0.1:5555).', `crash_log: ${crash}`].join('\n')
    process.env.DSH_FAKE_RUN_CODE = '1'
    const result = await deploy().execute({ projectPath: project(), device: SERIAL }, exec)
    expect(result.ok).toBe(false)
    expect(result.smoke.verdict).toBe('fail_crash')
    expect(result.smoke.crashReport).toContain('TypeError')
    expect(result.note).toContain('就地分析')
  })

  // The CLI writes its crash log under the project's `.hvigor/smoke/`, and the path it names is not
  // guaranteed to be absolute. Testing the string as-is would skip the analysis in silence, so a
  // relative path is taken against the project root.
  it('resolves a project-relative crash log path before analyzing it', async () => {
    const name = project()
    const rel = join('.hvigor', 'smoke', 'run-3', 'crash.log')
    mkdirSync(join(dir, name, '.hvigor', 'smoke', 'run-3'), { recursive: true })
    writeFileSync(join(dir, name, rel), 'fake crash log body')
    process.env.DSH_FAKE_LOG = '【基本信息】\n故障原因：TypeError\n错误信息：relative path'
    process.env.DSH_FAKE_RUN = ['Smoke: FAIL_CRASH', `crash_log: ${rel.split('\\').join('/')}`].join('\n')
    process.env.DSH_FAKE_RUN_CODE = '1'
    const result = await deploy().execute({ projectPath: name, device: SERIAL }, exec)
    // The CLI's own wording is kept as it came; only the analysis resolves it.
    expect(result.smoke.crashLog).toBe(rel.split('\\').join('/'))
    expect(result.smoke.crashReport).toContain('relative path')
  })
})

// `depth` and `full` are measured differently (`--mode full` keeps window/root), so a
// small depth on a full dump can show containers only — which reads as "the page is empty".

describe.skipIf(!CAN_SPAWN)('projectPath resolution', () => {
  it('resolves a relative path against the session workspace and says where it looked', async () => {
    // It exists but is not a project root: the answer must name the directory it searched, instead
    // of leaving the caller to guess where a relative path was resolved.
    mkdirSync(join(dir, 'not-a-project'), { recursive: true })
    const lint = mountAll().find((def) => def.name === 'hmos_lint')
    const result = await lint.execute({ projectPath: 'not-a-project' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('build-profile.json5')
    expect(result.error).toContain(join(dir, 'not-a-project'))
  })

  it('accepts a project directory that really has build-profile.json5', async () => {
    mkdirSync(join(dir, 'proj'), { recursive: true })
    writeFileSync(join(dir, 'proj', 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    const lint = mountAll().find((def) => def.name === 'hmos_lint')
    const result = await lint.execute({ projectPath: 'proj' }, exec)
    expect(result.error ?? '').not.toContain('未找到')
  })

  it('does not call a check clean when the run produced no verdict', async () => {
    // This CLI uses a nonzero exit code to report findings as well, so `ok` cannot be read off the exit code
    // alone: a run that exited without parsing anything is stated as a failure, with its own message.
    mkdirSync(join(dir, 'proj'), { recursive: true })
    writeFileSync(join(dir, 'proj', 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    process.env.DSH_FAKE_CHECK = 'linter: cannot start\n'
    process.env.DSH_FAKE_CHECK_CODE = '2'
    try {
      const lint = mountAll().find((def) => def.name === 'hmos_lint')
      const failed = await lint.execute({ projectPath: 'proj' }, exec)
      expect(failed.ok).toBe(false)
      expect(failed.error).toContain('代码检查未能完成')
    } finally {
      delete process.env.DSH_FAKE_CHECK
      delete process.env.DSH_FAKE_CHECK_CODE
    }
  })

  it('runs the other two project checks through the same tool', async () => {
    // kind=arkts / kind=compat are the checks `check` also offers on the same subject, so they ride this
    // tool rather than becoming tools of their own: a caller already holds this one.
    mkdirSync(join(dir, 'proj'), { recursive: true })
    writeFileSync(join(dir, 'proj', 'build-profile.json5'), '{ "modules": [{ "name": "entry" }] }')
    const argvLog = join(dir, 'check-argv.log')
    process.env.DSH_FAKE_ARGV_LOG = argvLog
    const lint = mountAll().find((def) => def.name === 'hmos_lint')
    const arkts = await lint.execute({ projectPath: 'proj', kind: 'arkts', fix: true }, exec)
    expect(arkts.ok).toBe(true)
    expect(arkts.kind).toBe('arkts')
    expect(readFileSync(argvLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      ['check', 'arkts', '--project', join(dir, 'proj'), '--fix'],
    ])
    // `--fix` is the linter's own repair pass too — the same one the panel's "代码修复" button runs.
    const fixed = await lint.execute({ projectPath: 'proj', fix: true }, exec)
    expect(fixed.ok).toBe(true)
    const fixedLines = readFileSync(argvLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    // The fixture is not a git project, so `scope: changed` escalates to a full check — hence no
    // `--incremental`. That escalation is the documented answer to "incremental would inspect nothing".
    expect(fixedLines[fixedLines.length - 1]).toEqual(['check', 'lint', join(dir, 'proj'), '--fix'])
    // An unknown kind is refused instead of quietly becoming a lint run — with `fix:true` that would have
    // rewritten the project's files before anyone could tell. No spawn at all is the proof.
    const typo = await lint.execute({ projectPath: 'proj', kind: 'nonsense', fix: true }, exec)
    expect(typo.ok).toBe(false)
    expect(typo.error).toContain('kind 只接受 lint、arkts、compat')
    expect(readFileSync(argvLog, 'utf8').trim().split('\n')).toHaveLength(fixedLines.length)
    // The lint branch names itself too, so a caller can tell which check answered. `scope` has the same
    // shape: an unknown value is refused rather than quietly becoming `changed`.
    expect((await lint.execute({ projectPath: 'proj' }, exec)).kind).toBe('lint')
    expect((await lint.execute({ projectPath: 'proj', scope: 'nonsense' }, exec)).error).toContain('scope 只接受 changed、all')
    // A compat call without the two versions answers with the list the CLI accepts, not a complaint.
    const missing = await lint.execute({ projectPath: 'proj', kind: 'compat' }, exec)
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('sourceVersion')
    expect(missing.versions).toContain('6.1.1(24)')
    const compat = await lint.execute({ projectPath: 'proj', kind: 'compat', sourceVersion: '5.0.0(12)', targetVersion: '6.1.1(24)' }, exec)
    expect(compat.ok).toBe(true)
    expect(compat.targetVersion).toBe('6.1.1(24)')
    delete process.env.DSH_FAKE_ARGV_LOG
  })
})

// The once-per-project jobs: scaffolding, signing and the two instance verbs. They are rare enough to
// live in a tool of their own, so the argv each one builds is the thing worth pinning down.

describe.skipIf(!CAN_SPAWN)('deploy clean and module selection', () => {
  const argvLines = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const lastArgv = () => argvLines()[argvLines().length - 1]
  const project = (name, modules = 'entry') => {
    mkdirSync(join(dir, name), { recursive: true })
    writeFileSync(join(dir, name, 'build-profile.json5'), `{ "modules": [${modules.split(',').map((m) => `{ "name": "${m}" }`).join(', ')}] }`)
    return name
  }

  it('cleans build outputs without needing a running device', async () => {
    // No DSH_FAKE_DEVICES is set in this file, so a device check would fail — clean has to skip it.
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: project('clean-proj'), action: 'clean' }, exec)
    expect(result.ok).toBe(true)
    expect(result.phase).toBe('clean')
    expect(lastArgv()).toEqual(['build', 'clean'])
  })

  it('builds every module it was given, in the order given', async () => {
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: project('multi', 'entry,feature'), modules: ['feature', 'entry'], buildOnly: true }, exec)
    expect(result.ok).toBe(true)
    expect(result.modules).toEqual(['feature', 'entry'])
    const build = argvLines().find((a) => a[0] === 'build')
    expect(build).toEqual(['build', '--modules', 'feature', 'entry'])
  })

  it('still accepts the single module name older prompts send', async () => {
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: project('legacy'), module: 'entry', buildOnly: true }, exec)
    expect(result.ok).toBe(true)
    expect(result.modules).toEqual(['entry'])
  })

  it('says which module a full deploy narrowed a multi-module request to', async () => {
    // The full deploy path goes through the host API, which checks the device is online first — so
    // this case needs one, unlike `clean`.
    process.env.DSH_FAKE_DEVICES = '["127.0.0.1:5555"]'
    try {
      const result = await mountAll().find((def) => def.name === 'hmos_deploy')
        .execute({ projectPath: project('narrow', 'entry,feature'), modules: ['entry', 'feature'], device: '127.0.0.1:5555' }, exec)
      expect(result.modules).toEqual(['entry', 'feature'])
      expect(result.note).toContain('只构建第一个模块')
    } finally {
      delete process.env.DSH_FAKE_DEVICES
    }
  })

  it('does not name the hap a failed build left behind', async () => {
    // A failure leaves the previous build's hap in the standard output directory, so a path would read
    // as "this call produced that file". The stale file is planted here, or the case proves nothing.
    project('nohap')
    const stale = join(dir, 'nohap', 'entry', 'build', 'default', 'outputs', 'default')
    mkdirSync(stale, { recursive: true })
    writeFileSync(join(stale, 'entry-default-unsigned.hap'), 'stale-hap')
    process.env.DSH_FAKE_BUILD = 'COMPILE RESULT:FAIL\n> hvigor ERROR: BUILD FAILED'
    process.env.DSH_FAKE_BUILD_CODE = '1'
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: 'nohap', modules: ['entry'], buildOnly: true }, exec)
    delete process.env.DSH_FAKE_BUILD
    delete process.env.DSH_FAKE_BUILD_CODE
    expect(result.ok).toBe(false)
    expect(result.error).toContain('BUILD FAILED')
    expect(result.hapPath).toBeUndefined()
  })

  it('rejects an action it does not have instead of deploying anyway', async () => {
    // A misspelt action used to fall through to the deploy branch, which builds and installs for
    // real: an unknown word must not have a side effect.
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: project('typo'), action: 'cleen', buildOnly: true }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('unknown action')
    expect(existsSync(process.env.DSH_FAKE_ARGV_LOG)).toBe(false)
  })

  it('rejects a module the project really lacks, naming the ones it has', async () => {
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: project('bad'), modules: ['entry', 'nope'], buildOnly: true }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('nope')
    expect(result.error).toContain('entry')
  })

  it('accepts the module@target form as the module it names', async () => {
    // The CLI documents `module@target` for targeting a build, so the guard judges the module the spec names
    // while the whole spec is what travels to the CLI.
    const result = await mountAll().find((def) => def.name === 'hmos_deploy')
      .execute({ projectPath: project('targeted'), modules: ['entry@phone'], buildOnly: true }, exec)
    expect(result.error ?? '').not.toContain('不属于该工程')
  })
})

// The device verbs take no project: a device, and for a transfer the two ends of it. The local end
// resolves against the session workspace for the same reason `projectPath` does — that is the
// directory the caller can see — and a download makes its own directory while an upload refuses a
// path that is not there.

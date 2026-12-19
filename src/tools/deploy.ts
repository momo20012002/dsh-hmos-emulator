import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { deployPhase, pageMissingHint, parseBuildErrors, parseSmoke, stripCliNotices } from '../parsers/devecocli.js'
import { firstRunningSerial, resolveDevecoCli, runCli, throwIfAborted } from '../toolchain.js'
import { PROJECT_MARK, bundleNameOf, hapPathOf, moduleName, projectRootOf, readModules, relativeTo, sessionWorkspace } from '../workspace.js'
import { tailText } from '../text.js'
import { TOOL_OUT_SCHEMA, shotFields, toolRender } from '../shots.js'
import { analyzeFaultLog } from '../faultlog.js'
import { runDeployVerify, verifyWaitOf } from '../verify.js'
import { PROJECT_ROOT } from './schema.js'
import type { ToolDeps } from './deps.js'
/** Build and install a project on the emulator. */

/** A boolean parameter as prompts and scripts send it: a real boolean, or its word. */
function asBool(value: unknown): boolean {
  return value === true || value === 'true'
}

/** Trimmed string, or empty. */
const asTextArg = (value: unknown): string => (typeof value === 'string' && value.trim() ? value.trim() : '')

/** Append one note to a result that may already carry one. */
function addNote(result: any, text: string) {
  result.note = result.note ? `${result.note} ${text}` : text
}

/**
 * Why a requested `verify` produced no verdict. The combinations that cannot verify are named, and
 * so is a deploy that never succeeded — leaving the field out silently would read as "checked, fine".
 */
function verifySkipReason(args: any, result: any): string {
  const action = typeof args?.action === 'string' && args.action.trim() ? args.action.trim() : 'deploy'
  if (action === 'clean') return 'verify 只在 action=deploy 且非 buildOnly 时生效,本次 action=clean,未执行。'
  if (action !== 'deploy') return 'verify 只在 action=deploy 且非 buildOnly 时生效,本次调用没有执行验证。'
  if (asBool(args?.buildOnly)) return 'verify 只在 action=deploy 且非 buildOnly 时生效,本次 buildOnly=true,未执行。'
  // The two no-device shapes say which one it was: they are the cases a caller is most likely to read
  // as "checked anyway", and the fix differs (start an emulator vs. reconnect the device).
  const failure = String(result.error ?? '')
  if (/no running emulator/i.test(failure) || /没有正在运行的模拟器/.test(failure)) return '未执行 verify:没有运行中的模拟器。'
  if (result.errorCode === 'device-offline' || /未在线/.test(failure)) return '未执行 verify:设备未在线。'
  if (!result.ok) return `未执行 verify:部署未成功${result.phase ? `(phase=${result.phase})` : ''}。`
  // A successful deploy always carries a verdict, so this only fires if a future path forgets one.
  return '未执行 verify:本次部署没有产生验证结论。'
}

/** Attach the "verify did not run" note to every exit path, for a caller that asked for one. */
function annotateVerify(args: any, result: any) {
  if (!asBool(args?.verify) || !result || typeof result !== 'object' || result.verify) return result
  const why = verifySkipReason(args, result)
  return why ? { ...result, note: result.note ? `${result.note} ${why}` : why } : result
}

export function makeHmosDeploy(deps: ToolDeps) {
  const { api, ctx } = deps
  return {
      name: 'hmos_deploy',
      description: 'Build and deploy a project via devecocli: deploy builds -> installs -> launches, clean runs hvigor clean. buildOnly builds without a device; modules narrows a build; buildMode picks debug or release; on a deploy, ability names the ability to launch and uninstall removes the installed app first. verify (deploy only) waits verifyWaitSec, reads the app log for crash evidence (F level, JS Crash/SIGSEGV/Uncaught; plain E records are context only) and captures the screen, adding verify{verdict: pass|fail|unknown, errors, screenshot, durationMs}. Returns phase, duration, ArkTS errors with file/line, hap path and a tail.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['deploy', 'clean'], description: 'deploy (default) | clean (hvigor clean; no device needed)' },
          projectPath: PROJECT_ROOT,
          device: { type: 'string', description: 'serial (default: first running emulator)' },
          modules: { type: 'array', items: { type: 'string' }, description: 'modules to build (default: the entry). A full deploy takes one; use buildOnly for several.' },
          buildOnly: { type: 'boolean', description: 'build only: no device, no install/launch' },
          skipBuild: { type: 'boolean', description: 'run --skip-build: install + launch existing artifacts' },
          buildMode: { type: 'string', enum: ['debug', 'release'], description: '--build-mode (default: debug). release builds what you ship.' },
          ability: { type: 'string', description: 'deploy: the ability to launch (--ability)' },
          uninstall: { type: 'boolean', description: 'deploy: uninstall the installed app first (--uninstall)' },
          verify: { type: 'boolean', description: 'deploy only: after launch check the log and the screen' },
          verifyWaitSec: { type: 'integer', description: 'verify: seconds to wait first (default 8, max 30)' },
          read: { type: 'boolean', description: 'attach the failure screenshot when the deploy fails, not just its path' },
        },
        required: ['projectPath'],
      },
      output: { schema: TOOL_OUT_SCHEMA, render: toolRender },
      async execute(args, exec) {
        // The note for a verify request that never reached a deployed app belongs to every exit path,
        // so it is attached once here rather than repeated at each return below.
        return annotateVerify(args, await deployOnce(api, ctx, args, exec))
      },
  }
}

/** One deploy (or clean), with its build errors, its failure shot and, when asked, its verification. */
async function deployOnce(api: any, ctx: any, args: any, exec: any) {
  const verifyAsked = asBool(args?.verify)
  const verifyWait = verifyWaitOf(args?.verifyWaitSec)
  throwIfAborted(exec?.signal)
  const cli = resolveDevecoCli()
  if (!cli) return { ok: false, error: 'devecocli not found; install @deveco/deveco-cli or set DSH_HMOS_DEVECO_CLI' }
  const projectPath = projectRootOf(args?.projectPath, exec)
  if (!projectPath) return { ok: false, error: 'projectPath 必填:工程根目录' }
  // `clean` answers the one build failure whose fix is not in the code: stale outputs.
  // A misspelt action is refused before the project is probed: the project checks below can fail
  // first and name a directory for what is really a typo, and the actions are known without them.
  const action = typeof args?.action === 'string' && args.action.trim() ? args.action.trim() : 'deploy'
  if (action !== 'deploy' && action !== 'clean') {
    return { ok: false, error: `unknown action ${action};可用:deploy, clean。` }
  }
  // Name the directory that was actually searched. Without this, a relative path that resolved
  // somewhere else surfaced later as `模块"entry"不属于该工程(可选:无)` — an error about modules
  // for what was really a missing `build-profile.json5`.
  if (!existsSync(join(projectPath, PROJECT_MARK))) {
    return { ok: false, error: `未找到 ${PROJECT_MARK}:已按 ${projectPath} 查找(传目录时请给工程根,相对路径按会话工作区解析)。` }
  }
  // Two intents that cannot both be served. The note says which one ran, so a caller that sent
  // both learns the other was ignored instead of assuming both happened.
  const conflictNote = action === 'clean' && asBool(args?.buildOnly) ? '本次按 action=clean 执行,忽略了 buildOnly。' : ''
  // `--build-mode` is only passed when release was asked for: debug is the CLI's own default, and
  // spelling it out would change the argv every existing caller already sends.
  const askedMode = typeof args?.buildMode === 'string' && args.buildMode.trim() ? args.buildMode.trim() : 'debug'
  if (askedMode !== 'debug' && askedMode !== 'release') {
    return { ok: false, error: `buildMode 只接受 debug、release,收到 ${askedMode}` }
  }
  const release = askedMode === 'release' ? ['--build-mode', 'release'] : []
  if (action === 'clean') {
    const started = Date.now()
    const r = await runCli([process.execPath, cli, 'build', 'clean'], { cwd: projectPath, timeoutMs: 10 * 60 * 1000, signal: exec?.signal })
    const text = stripCliNotices(r.output)
    return {
      ok: r.code === 0,
      code: r.code,
      timedOut: r.timedOut === true,
      phase: 'clean',
      durationMs: Date.now() - started,
      tail: tailText(text, r.code === 0 ? 4 : 12),
      ...(r.code === 0 ? {} : { error: tailText(text, 8) }),
      ...(conflictNote ? { note: conflictNote } : {}),
    }
  }
  const buildOnly = asBool(args?.buildOnly)
  const skipBuild = asBool(args?.skipBuild)
  // The hot-reload parameters were removed (the CLI's `--hotreload` is a foreground watch session, so
  // a request/response call could never return). The parameter root is open, so an old prompt can
  // still send them; saying so beats silently running a normal deploy that the caller believes was a
  // hot apply.
  if (args?.hotReload !== undefined || args?.hotReloadApply !== undefined) {
    return {
      ok: false,
      error: '热重载参数已移除:devecocli run --hotreload 会进常驻 watch 会话等文件变化,一次工具调用无法等到它结束。改用普通部署(本机增量构建+安装+启动实测 16.9 秒)。',
    }
  }
  const device = buildOnly
    ? ''
    : (typeof args?.device === 'string' && args.device.trim() ? args.device.trim() : '') || await firstRunningSerial(cli)
  if (!buildOnly && !device) return { ok: false, error: '没有正在运行的模拟器:先 hmos_emu {action:"start", name:"<实例名>"}' }
  const modules = readModules(projectPath)
  // `modules` is the declared parameter; the older single `module` still arrives from prompts and
  // scripts written before it, and the parameter root is open, so accept it rather than ignore a
  // request that used to work.
  // A string arrives from prompts that spell the list out; splitting it is what keeps a named
  // module from being dropped as "not an array" and the build falling back to the entry module.
  const rawList = Array.isArray(args?.modules) ? args.modules : typeof args?.modules === 'string' ? args.modules.split(/[,、]/) : []
  const listed = rawList.map((m) => String(m).trim()).filter(Boolean)
  const legacy = typeof args?.module === 'string' ? args.module.trim() : ''
  const askedList = listed.length ? listed : (legacy ? [legacy] : [])
  const asked = askedList.join('、')
  // The marker file is checked to exist above, so an empty list means the names could not be
  // READ (an extreme JSON5 literal `stripJson5` does not cover). Rejecting an explicit
  // module with "模块 X 不属于该工程(可选:无)" was a misleading answer to a readable request:
  // pass it through to hvigor instead, and say the list was unreadable.
  const modulesUnreadable = modules.length === 0
  // `module@target` is the form the CLI documents for targeting a build, so the comparison uses the
  // module it names and the full spec is what travels to the CLI.
  const unknown = modulesUnreadable ? [] : askedList.filter((m) => !modules.includes(moduleName(m)))
  if (unknown.length) {
    return { ok: false, error: `模块“${unknown.join('、')}”不属于该工程。可选:${modules.join('、')}` }
  }
  // One module drives the run path and the HTTP deploy path; a build-only call may take several.
  const chosenList = askedList.length ? askedList : (modules.includes('entry') ? ['entry'] : modules.slice(0, 1))
  const chosen = chosenList[0] ?? ''
  const unreadNote = modulesUnreadable
    ? `未能从 build-profile.json5 读出模块名(stripJson5 只覆盖常见 JSON5 写法),本次${asked ? `按你指定的 modules=“${asked}”` : '不传 --modules'};要精确定位请显式传 modules。`
    : ''
  // Two module names were given two ways: `modules` wins, and the older one is said to be
  // ignored rather than dropped in silence.
  const legacyNote = listed.length && legacy ? `本次以 modules=${listed.join('、')} 为准,忽略 module=“${legacy}”。` : ''
  const narrowedNote = chosenList.length > 1 && !skipBuild
    ? (buildOnly
      ? ''
      : `本次 deploy 只构建第一个模块(${chosen});要一次构建多个模块请用 buildOnly=true。`)
    : ''
  const givenNote = chosenList.length > 1 && skipBuild
    ? `安装与启动只涉及第一个模块(${chosen})。`
    : ''
  const started = Date.now()
  let output = ''
  let code: number | null = null
  let timedOut = false
  let note = ''
  try {
    if (buildOnly || skipBuild) {
      // The official stage switches, as listed in `build --help` / `run --help`. There is no
      // "install without launching", so that combination is deliberately not offered.
      const argv = buildOnly
        ? [process.execPath, cli, 'build', ...release, ...(chosenList.length ? ['--modules', ...chosenList] : [])]
        : [process.execPath, cli, 'run', '--device', device, ...(chosen ? ['--module', chosen] : []), ...release, ...(asTextArg(args?.ability) ? ['--ability', asTextArg(args?.ability)] : []), ...(asBool(args?.uninstall) ? ['--uninstall'] : []), ...(skipBuild ? ['--skip-build'] : [])]
      const r = await runCli(argv, { cwd: projectPath, timeoutMs: 20 * 60 * 1000, signal: exec?.signal })
      output = r.output
      code = r.code
      timedOut = r.timedOut
    } else {
      // Reuse the HTTP API's non-streaming path: it already validates the project, checks the
      // device is online and picks the entry module.
      const r = await api.deploy({
        projectPath, device, module: chosen,
        ...(release.length ? { buildMode: 'release' } : {}),
        ...(asTextArg(args?.ability) ? { ability: asTextArg(args?.ability) } : {}),
        ...(asBool(args?.uninstall) ? { uninstall: true } : {}),
      }, undefined, { signal: exec?.signal })
      output = String(r.output || '')
      code = r.code ?? null
      timedOut = r.timedOut === true
      note = r.note
    }
  } catch (error) {
    const errorCode = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'internal'
    return { ok: false, device, phase: 'build', durationMs: Date.now() - started, errorCode, error: error instanceof Error ? error.message : String(error) }
  }
  // Colour frames and `\r` redraws are noise once the output is a tool result: strip them
  // before both the error parse and the tail see it.
  output = stripCliNotices(output)
  const { errors, errorCount, warnCount } = parseBuildErrors(output)
  const ok = code === 0
  const result: any = {
    ok,
    code,
    timedOut,
    device: device || null,
    module: chosen || null,
    modules: chosenList,
    // Echoed because the two branches above are invisible to the caller: a release build and a debug
    // one used to come back identical, so "did my --build-mode reach the CLI?" had no answer.
    buildMode: release.length ? 'release' : 'debug',
    ...(asTextArg(args?.ability) ? { ability: asTextArg(args?.ability) } : {}),
    ...(asBool(args?.uninstall) ? { uninstall: true } : {}),
    phase: buildOnly ? 'build' : deployPhase(output),
    durationMs: Date.now() - started,
    errors: errors.map((e) => ({ ...e, file: relativeTo(projectPath, e.file) })),
    errorCount,
    warnCount,
  }
  // The spec may carry a target (`entry@default`), which is not a directory: the hap is looked up under
  // the module it names.
  const hap = chosen ? hapPathOf(projectPath, moduleName(chosen)) : null
  // Only a build that succeeded produced the artifact this call names. A failure leaves the
  // previous build's hap in the standard output directory, so reporting that path would read as
  // "this call produced that file".
  if (ok && hap) result.hapPath = hap
  if (!ok && note) result.note = note
  // A failed build can end at the entry-list check, whose message hides the page's own
  // diagnostics; say so next to it rather than letting it read as the real error.
  if (!ok) {
    const masked = pageMissingHint(output)
    if (masked) addNote(result, masked)
    // One sentence of next step, so a failed build does not cost a round of "what do I do now".
    if (errorCount > 0) addNote(result, '按上面的 file:line 直接修;要单独复核改过的文件可用 hmos_lint {kind:"arkts"}。')
  }
  // A readable-looking project whose module list could not be parsed is worth saying out loud,
  // on success too: the caller cannot otherwise tell why `--modules` was or was not passed.
  if (unreadNote) addNote(result, unreadNote)
  if (legacyNote) addNote(result, legacyNote)
  if (narrowedNote) addNote(result, narrowedNote)
  if (givenNote) addNote(result, givenNote)
  result.tail = tailText(output, ok ? 6 : 30)
  // The CLI runs its own smoke check after launching (process alive + pHash blank-screen check) and
  // writes the evidence to `.hvigor/smoke/`. That answer is already in hand — reporting it costs
  // nothing and is the one signal available when the caller did not ask for `verify`.
  const smoke = buildOnly ? null : parseSmoke(output)
  if (smoke) {
    result.smoke = smoke
    if (smoke.verdict !== 'pass') {
      const why = smoke.crashLog ? `,崩溃日志 ${smoke.crashLog}` : smoke.screenshot ? `,空白屏截图 ${smoke.screenshot}` : ''
      addNote(result, `devecocli 冒烟检查未通过(${smoke.verdict}${why})。`)
      // The crash log the CLI just wrote is local, so analyzing it rides this same call: otherwise
      // the caller spends a round pulling the file and reading 27 KB to learn one line. The path is
      // taken as absolute unless it is not, in which case it is the project's (`.hvigor/smoke/…`):
      // a relative path tested as-is would skip the analysis in silence. A FAIL_BLANK names a
      // screenshot instead, so there is nothing to resolve.
      if (smoke.crashLog) {
        const crashLog = isAbsolute(smoke.crashLog) ? smoke.crashLog : resolve(projectPath, smoke.crashLog)
        if (existsSync(crashLog)) {
          const analysis = await analyzeFaultLog({ cli, file: crashLog, signal: exec?.signal })
          if (analysis.ok && analysis.report) {
            result.smoke = { ...smoke, crashReport: analysis.report }
            addNote(result, '崩溃日志已就地分析,见 smoke.crashReport。')
          }
        }
      }
    }
  }
  // Both failure paths of this tool carry `error`, so a caller that reads only that field sees
  // the same thing whether the build failed or `clean` did.
  if (!ok) result.error = tailText(output, 8)
  // A failed install/launch leaves the device showing whatever the app did — the one thing the
  // build log cannot tell. A build-only failure has nothing to look at.
  if (!ok && !buildOnly && device) {
    Object.assign(result, await shotFields(api, device, sessionWorkspace(exec), `deploy-${deployPhase(output)}`, ctx, asBool(args?.read)))
  }
  // "Built, installed, launched" is not "the change works": an app can reach its first screen and
  // throw there. One wait, one log window and one capture answer that without a second call.
  if (verifyAsked && !buildOnly && ok) {
    const v = await runDeployVerify({
      api,
      device,
      root: sessionWorkspace(exec),
      cli,
      waitMs: verifyWait.waitMs,
      sinceMs: started,
      // The log is read per app, not per device: an idle emulator writes its own ERROR records.
      bundle: bundleNameOf(projectPath),
      signal: exec?.signal,
    })
    result.verify = v
    // The CLI's smoke check and this verification answer the same question. A smoke failure wins:
    // it is taken at launch time, names the evidence file, and a pHash blank-screen test is a
    // sharper statement than "the log window held no crash marker".
    if (smoke && smoke.verdict !== 'pass' && v.verdict !== 'fail') {
      const why = smoke.crashLog ? `,崩溃日志 ${smoke.crashLog}` : smoke.screenshot ? `,空白屏截图 ${smoke.screenshot}` : ''
      v.verdict = 'fail'
      v.errorCount = (v.errorCount ?? 0) + 1
      v.errors = [{ time: '', level: 'crash', tag: '', summary: `devecocli 冒烟检查未通过:${smoke.verdict}${why}`, count: 1 }, ...(v.errors ?? [])]
    }
    // A clamped wait is said out loud: the caller asked for a number that was not used as given.
    if (verifyWait.clamped) addNote(result, `verifyWaitSec 超出 0–30 秒,按 ${v.waitMs / 1000} 秒执行。`)
  }
  return result
}

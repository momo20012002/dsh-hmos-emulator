/**
 * The shape of what this plugin delivers to the host: the tools it registers, the JSON schema they
 * must keep (a lowercase subset, `additionalProperties` boolean, inside a size budget), and the
 * registration contract. Nothing here drives a device or a screen.
 */
import { describe, it, expect, vi } from 'vitest'
import { apply } from '../lib/index.js'
import { createHostContext, mountPlugin } from './harness.js'

/** Every tool the plugin registers, in order. */
function mountTools() {
  return mountPlugin().tools
}

describe('tool surface', () => {
  it('registers hmos_lint next to the existing tools', () => {
    const names = mountTools().map((d) => d.name)
    expect(names).toEqual(['hmos_emu', 'hmos_ui', 'hmos_deploy', 'hmos_device', 'hmos_log', 'hmos_docs', 'hmos_lint', 'hmos_setup'])
  })

})

describe('hmos_ui batch surface', () => {
  it('exposes steps, waitForChange and changedOnly', () => {
    const emuUi = mountTools().find((d) => d.name === 'hmos_ui')
    for (const action of ['steps', 'waitForChange', 'changedOnly']) {
      if (action === 'changedOnly') expect(emuUi.parameters.properties).toHaveProperty('changedOnly')
      else expect(emuUi.parameters.properties.action.enum).toContain(action)
    }
    expect(emuUi.parameters.properties.steps.type).toBe('array')
    expect(emuUi.parameters.properties.onFail.enum).toEqual(['stop', 'continue'])
  })

  it('keeps the resident emulator schema inside its budget', () => {
    // The resident schema (every tool name, description and parameter list) is spent on every
    // request, so it has a budget test. The bound is not a goal: a necessary capability may raise
    // it, but the same commit must say what the extra text buys, and wording that gets shorter
    // keeps the bound honest. The bound covers the layout window scope (`window` /
    // `allWindows`: a focused-window dump leaves out system pickers and UIExtension panels
    // entirely), the gesture-speed fixes
    // (`swipe`/`fling` never forwarded it, a speedless drag moved nothing) and the two capability
    // notes; measured 8 237 after `thenWaitFor` stopped restating `waitFor`'s fields.
    //
    // Raised to 10 200 for the debugging capabilities devecocli already had and this plugin did not:
    // `emu` gained six device controls (rotate, power, volume, battery, geolocation, shake),
    // `hmos_deploy` gained a clean action plus a module list, and `hmos_device` is new — the device's
    // details, one file in or out, and SQL against a database on it. Six verbs and fourteen parameters
    // the model can call directly, measured 10 126, about 650 tokens per request. The wording is the
    // shortest form that still names every flag; the flags themselves are the purchase.
    //
    // What it buys in rounds, not only tokens: the control verbs live in the tool the model is
    // already calling, so using one costs no extra round. Split into its own tool they would have to
    // be discovered first — and a deferred declaration is not offered until something activates it —
    // so the 700 characters saved there are paid back by a single retry: output is priced around
    // 200x cached input on the same route (deepseek-flash: 0.02 vs 4 yuan per million), and one
    // retry spends far more than the whole 900 characters cost across thousands of requests. Merged
    // is the cheaper arrangement at any realistic volume; the schema is resident, the round is not.
    // Raised to 12 800 for capabilities reached through a tool a caller already holds, plus one new tool:
    // `emu` gained fold/scene (a foldable's physical shape, whose accepted values differ by model, and the
    // three motion scenes a navigation or fitness app reads), `hmos_lint` grew from a linter into the
    // project-check tool (kind=lint | arkts | compat), `hmos_ui` gained windows — the list its own `window`
    // parameter used to assume — and `hmos_setup` carries the jobs that come up about once per project
    // rather than once per round (scaffold an app, sign it, create or delete an instance). The first three
    // are new verbs inside tools already in hand, so none of them costs the extra round a separate tool
    // would; `hmos_setup` is separate precisely because those jobs are rare, and a capability the model
    // cannot see is one it cannot ask for. Its description opens with the rule that gates it — call only
    // when the user asks — which is not a saving but a safeguard: those verbs write to disk, so an
    // unasked scaffold or instance costs a cleanup round, not just a call. Raised again to 13 450 for
    // `hmos_log`'s `since:"earliest"`: `--tail` only ever means the newest N, so reading a device's buffer
    // from its first line was reachable only by guessing a window wide enough and retrying — one sentence
    // and a two-word parameter replace that guesswork.
    // Measured: total rose 13 203 → 13 387 with this read (only `hmos_log` grew, 913 → 1 097), while
    // hmos_emu stays 1 317, hmos_lint 1 297, hmos_ui 4 866, hmos_setup 1 538 and deploy 1 570.
    // Raised to 13 750 for `hmos_deploy`'s `verify` (measured 13 668 in total, deploy 1 570 → 1 954):
    // the parameter, its wait override and the shape it returns — verdict, errors, screenshot,
    // duration. What that buys is rounds, not text: a verification used to cost `hmos_log` (and often a
    // second read after the first window showed nothing) plus a screenshot, then the picture's own
    // look — all of which now ride the deploy call that was happening anyway.
    // The hot-reload pair (`hotReload` / `hotReloadApply`) was tried and then removed, so deploy fell
    // 2 229 → 2 020. Measured on the emulator: `devecocli run --hotreload` keeps a watch session in
    // the foreground, so a request/response call never returns — one attempt hung 18 minutes until it
    // was stopped — and `--hotreload stop` cannot kill the daemon here because it shells out to
    // wmic/powershell, neither of which is on its PATH. A normal incremental build+install+launch
    // measured 16.9 s, so the session would have saved seconds of waiting, not rounds.
    // Raised to 14 350 for `hmos_log`'s local fault-log analysis (measured 14 236, log 1 097 → 1 390):
    // the `path` / `stack` pair. This one buys rounds *and* tokens — the CLI answers a 27 KB crash log
    // with a ~294-character report, so one call replaces pull + read + interpret.
    //
    // These caps are this repository's own resident-schema budget, not a DSH limit: the point is that
    // every tool name, description and parameter is spent on every turn, so growth has to be argued
    // for rather than waved through.
    //
    // Raised to 14 480 (hmos_ui 4 900 → 5 030) for two things a caller cannot work around, approved
    // by the user: `dircfling` stopped reporting a false success (it now dumps before and after and
    // answers ok only when the page really moved, because devecocli exits 0 without scrolling), and
    // `fling` with a direction and no coordinates now scrolls the Scroll area itself instead of making
    // the caller read two bounds and derive the points by hand. The wording was already trimmed here
    // (clip, log, filter) before asking; the remaining cost is information, so it is paid rather than
    // squeezed out of the descriptions.
    //
    // Raised to 14 700 (hmos_ui 5 200 → 5 300) for `find`: `layout` answers the whole tree, so "is this
    // node there" cost a dump plus a text scan by the caller, while `ui find` answers it with one
    // structured node (bounds as numbers, clickable as a boolean) or a definite "not found".
    //
    // Raised to 14 860 (hmos_ui 5 300 → 5 460) for `pinch`, the two-finger zoom no single-point gesture
    // can express, measured working on a photo viewer after an earlier "it does nothing" verdict turned
    // out to be the test page (a static list answers no pinch). The description's old line said the
    // gesture was unsupported, so this replaces a wrong statement with the capability itself.
    //
    // Raised to 15 280 (hmos_device 1 010 → 1 075) for `exists`, a read-only question the tool had no
    // way to ask: the device half of a path check.
    const total = mountTools()
      .reduce((sum, def) => sum + JSON.stringify({ name: def.name, description: def.description, parameters: def.parameters }).length, 0)
    expect(total).toBeLessThan(15281)
  })

  it('keeps every tool inside its own share of the budget', () => {
    // One composite tool carries the whole action surface, so it gets the only large share; every
    // other tool is a single-purpose wrapper and must stay small. Caps sit just above the measured
    // cost (hmos_ui 4 866, hmos_log 1 097, hmos_deploy 1 570, hmos_docs 771, hmos_lint 1 297, emu 1 317,
    // hmos_device 904, hmos_setup 1 538 — the middle three rose with the control group, the build options
    // and the device verbs, hmos_lint with the other two checks, hmos_ui/emu with windows and fold/scene,
    // hmos_setup with the once-per-project jobs, and hmos_log with the buffer-start read, as the budget
    // test above explains), so a message that grows them has to be a deliberate edit here.
    // deploy 1 570 → 2 020 with `verify`: the verdict, the crash evidence behind it, the screen's path
    // and the wait actually used — the calls that used to answer "did this change work", folded into
    // the deploy that already held the device. (A `hotReload` pair briefly sat here too; gone, see the
    // budget test above.)
    // hmos_log 1 097 → 1 390 with `path` / `stack`: the local fault-log analysis that replaces
    // "pull the 27 KB log, read it, work out what it says" with one ~294-character report.
    // Tool boundaries cost a line each, and they are what a caller picks by: hmos_emu 1 317 → 1 369
    // and hmos_deploy name the sibling tool that does the other job (hmos_ui drives the screen), so
    // "which one do I call" is answered by the schema instead of a wrong first call plus a round to
    // recover. The descriptions name only tools this plugin registers: a pointer to another plugin's
    // tool lands on unknown tool whenever the caller's preset does not expose it. Renaming the tools
    // would have cost a deprecated alias for every one of them, which is the same budget spent on two
    // names instead of one sentence.
    // hmos_ui 4 900 → 5 030 with the honest `dircfling` and the coordinate-free `fling`; see the total
    // budget test above for why that was worth its characters rather than another trim.
    // hmos_emu 1 369 → 1 442 when emu was renamed: its opening sentence now says what the pair splits
    // on (the machine, not the screen) and that a physical device is not listed here. That sentence is
    // what a caller reads before any parameter, and it is cheaper than one wrong first call.
    // hmos_ui 5 031 → 5 200 with `pressKey` and `clearText`: two jobs nothing else in the tool reached
    // (system keys and combinations; emptying a field, since `text` only appends). `press_key` takes
    // only numeric KeyCodes and the CLI's own pointer to a key table is a dead command, so the name
    // table and the `key` description are what make the action usable at all.
    // hmos_ui 5 200 → 5 300 with `find`; see the total budget test above. `selector` was widened from
    // clearText-only to name the DSL forms, because it is the one parameter a caller must get right.
    // hmos_ui 5 300 → 5 460 with `pinch` and its own `scale` parameter: the bounds and the direction are
    // what a caller has to know before the gesture does the opposite of what it meant.
    // hmos_device 1 010 → 1 075 with `exists`: "is this path on the device" was a device round trip the
    // caller could not ask for at all, and it is where a sqlite3 path or a pulled file gets checked first.
    // hmos_log 1 390 → 1 655 with `waitFor` / `timeoutMs`: the blocking keyword wait on `log --follow`
    // (it stops on the match, the timeout or the caller's abort), measured total 15 045 under the
    // 15 281 bound. No extra tool: it is one more read mode of the log tool a caller already holds.
    // hmos_device 1 008 → 1 106 for `bundle` + app `start`/`stop`/`cleardata` ("device app" verbs already
    // in devecocli); hmos_log growth above leaves the total at 15 143, 138 under the 15 281 bound.
    // hmos_device 1 106 → 1 218 for `ability`: devecocli 1.3.12 refuses app start with a bundle but
    // no ability; the parameter and its requirement are part of the action's contract. Total 15 255,
    // 26 under the 15 281 bound.
    const caps = { hmos_ui: 5460, hmos_log: 1700, hmos_deploy: 2160, hmos_device: 1250, hmos_docs: 1000, hmos_lint: 1400, hmos_emu: 1450, hmos_setup: 1650 }
    const over = mountTools()
      .map((def) => ({ name: def.name, cost: JSON.stringify({ name: def.name, description: def.description, parameters: def.parameters }).length }))
      .filter((tool) => tool.cost >= caps[tool.name])
    expect(over).toEqual([])
  })
})

describe('hmos_ui resident schema', () => {
  it('keeps every additionalProperties boolean so no tool degrades to unknown', () => {
    const offenders = []
    const walk = (node, path) => {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) return node.forEach((child, index) => walk(child, `${path}[${index}]`))
      for (const [key, value] of Object.entries(node)) {
        if (key === 'additionalProperties' && typeof value !== 'boolean') offenders.push(`${path}.additionalProperties`)
        walk(value, `${path}.${key}`)
      }
    }
    walk(mountTools().find((def) => def.name === 'hmos_ui').parameters, 'hmos_ui.parameters')
    expect(offenders).toEqual([])
  })
})

describe('tool registration resilience', () => {
  it('registers each name once per registry and keeps going when one name is taken', () => {
    // A live patch reload reuses the registry instance, so a second mount must not re-register; and
    // one taken name must not strand the tools that come after it.
    const registered = []
    const registry = {
      register: (def) => {
        if (def.name === 'hmos_log') throw new Error('name already taken')
        registered.push(def)
        return () => {}
      },
    }
    const { ctx } = createHostContext({ tools: registry })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      apply(ctx, {})
      const afterFirstMount = registered.map((d) => d.name)
      apply(ctx, {})
      expect(afterFirstMount).toEqual(['hmos_emu', 'hmos_ui', 'hmos_deploy', 'hmos_device', 'hmos_docs', 'hmos_lint', 'hmos_setup'])
      expect(registered.map((d) => d.name)).toEqual(afterFirstMount)
    } finally {
      logged.mockRestore()
    }
  })
})

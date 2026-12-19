import { capLines, diffLines, tailText } from '../text.js'
import { stripCliNotices } from '../parsers/devecocli.js'
import { abortedError, firstRunningSerial, resolveDevecoCli, runCli, throwIfAborted } from '../toolchain.js'
import { LayoutLine, cleanLayout, nodeLabel, parseLayoutLine, rawKeys, renderLines } from '../parsers/layout.js'
import { sessionWorkspace } from '../workspace.js'
import { TOOL_OUT_SCHEMA, toolRender } from '../shots.js'
import { DEVICE_SERIAL } from './schema.js'
import type { ToolDeps } from './deps.js'
import { asBool, UiRuntime } from './emu-ui/shared.js'
import { handleFind, handleLayout, handleObserve, handleWindows } from './emu-ui/read.js'
import { handleClearText, handlePress, handlePressKey, handleText } from './emu-ui/press.js'
import { handleDragFling, handlePinch, handleScrollTo, handleSwipe } from './emu-ui/gesture.js'
import { handleScreenshot } from './emu-ui/screenshot.js'
import { handleWaitFor, handleWaitForChange, handleWaitForIdle } from './emu-ui/wait.js'
import { handleSteps } from './emu-ui/batch.js'

export { stepSummary, scrollFlingPoints } from './emu-ui/shared.js'

/** Screen driving: layout queries, taps, gestures, waits, batched steps and screenshots. */

/** Every action the tool accepts; the schema enum and the unknown-action answer both read it. */const ACTIONS = ['layout', 'observe', 'find', 'windows', 'click', 'text', 'clearText', 'pressKey', 'swipe', 'pinch', 'screenshot', 'waitFor', 'waitForChange', 'waitForIdle', 'longPress', 'doubleTap', 'drag', 'fling', 'scrollToStart', 'scrollToEnd', 'steps'] as const

export function makeEmuUi(deps: ToolDeps) {
  const { api, ctx, lastLayout, layoutGen, lastLayoutNames, lastRender, lastDump, lastShot, hmosLog } = deps
  return {
    name: 'hmos_ui',
    // Same opening rule as hmos_emu: what it acts on first, so the pair is told apart before any
    // parameter is read. `ui` carries read, tap and wait alike, and works on either an emulator or a
    // physical device, so no narrower word (screen, click, inspect) would name all of it.
    description: 'The interface on a running device (emulator or physical): layout reads the node tree and page title (window/allWindows reach system and UIExtension windows), find answers one selector with one node; click/longPress/doubleTap by label, id or x/y (an id takes the layoutVersion it came from); pressKey for system keys and combos, clearText to empty a field; waitFor/waitForChange/waitForIdle; pinch zooms by scale (>1 in, <1 out); steps batches actions. Screenshots are static frames only.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'UI action' },
        all: { type: 'boolean', description: 'windows: include system windows too' },
        steps: { type: 'array', items: { type: 'object' }, description: 'steps: [{action,...}] in order (see onFail)' },
        onFail: { type: 'string', enum: ['stop', 'continue'], description: 'steps: stop (default, returns stoppedAt) | continue (returns failedAt)' },
        changedOnly: { type: 'boolean', description: 'layout: only lines changed since the last render (total is the whole tree)' },
        device: DEVICE_SERIAL,
        id: { type: 'integer', description: 'press: node id from a layout (needs layoutVersion)' },
        layoutVersion: { type: 'integer', description: 'press with id: required; the layoutVersion that layout returned' },
        label: { type: 'string', description: 'press: node text; exact first, else smallest clickable ancestor' },
        labelIndex: { type: 'integer', description: 'press: candidate index when label repeats (see matchCount)' },
        depth: { type: 'integer', description: 'layout/waitFor: depth (0=unlimited, 1=root)' },
        filter: { type: 'object', description: 'layout: node filter', properties: { type: { type: 'string' }, textRegex: { type: 'string' }, clickableOnly: { type: 'boolean' } } },
        full: { type: 'boolean', description: 'layout: include unlabeled/inert nodes (--mode full)' },
        asJson: { type: 'boolean', description: 'layout: flat JSON nodes (label: inherited text)' },
        window: { type: 'integer', description: 'layout: window id from `devecocli ui window list`' },
        allWindows: { type: 'boolean', description: 'layout: every window incl. system/UIExtension ones (--all-windows; pickers, dialogs)' },
        textRegex: { type: 'string', description: 'waitFor: JS regex on node text' },
        clickableOnly: { type: 'boolean', description: 'waitFor: clickable only' },
        absent: { type: 'boolean', description: 'waitFor: succeed when the match is gone instead of present' },
        timeoutMs: { type: 'integer', description: 'wait: total ms (5000); one dump cannot be interrupted (~3-4s), so smaller values all behave alike' },
        scale: { type: 'number', description: 'pinch: 0.1-10, never 1; >1 zooms in, <1 zooms out; centre is x/y, else the screen centre' },
        pollMs: { type: 'integer', description: 'wait: poll ms (200)' },
        stablePolls: { type: 'integer', description: 'waitForIdle: stable dumps (2)' },
        thenLayout: { type: 'boolean', description: 'click: layout after the tap (honours filter/changedOnly)' },
        thenWaitFor: {
          type: 'object',
          additionalProperties: true,
          description: 'click: wait for this condition after the tap, then dump (fields of waitFor)',
        },
        waitMs: { type: 'integer', description: 'thenLayout ms (600, max 5000); thenWaitFor timeout floor' },
        x: { type: 'integer', description: 'press/swipe/drag: start x' },
        y: { type: 'integer', description: 'press/swipe/drag: start y' },
        x2: { type: 'integer', description: 'swipe/drag: end x' },
        y2: { type: 'integer', description: 'swipe/drag: end y' },
        velocity: { type: 'integer', description: 'drag/swipe/fling: px/s; drag defaults to 400 (speedless drag moves nothing)' },
        direction: { type: 'string', description: 'fling: up|down|left|right, scrolls the Scroll area when x/y omitted' },
        text: { type: 'string', description: 'text: string to type, or the waitFor match' },
        key: { type: 'string', description: 'pressKey: up to 3 names (back/home/power/enter/escape/backspace/delete/tab/space/ctrl/shift/alt/arrows) or KeyCodes, space-separated; escape closes the soft keyboard' },
        selector: { type: 'string', description: 'find/clearText: selector, e.g. text=保存, text*=训练, text/=^我的, text=登录,type=Button, xpath=//Button[@id="login"]' },
        root: { type: 'string', description: 'screenshot: dir for the PNG (default: workspace)' },
        baseline: { type: 'string', description: 'screenshot: PNG path or "last" to compare' },
        read: { type: 'boolean', description: 'attach the image; a failed click/wait also attaches its shot' },
        keep: { type: 'boolean', description: 'screenshot: keep the PNG (default true); false deletes it once attached' },
        clip: {
          type: 'object',
          properties: { x: { type: 'integer' }, y: { type: 'integer' }, w: { type: 'integer' }, h: { type: 'integer' } },
          required: ['x', 'y', 'w', 'h'],
          additionalProperties: false,
          description: 'screenshot/observe: crop to this device-pixel rect (layout coords) for a 1:1 preview; not with baseline',
        },
        log: {
          type: 'object',
          properties: {
            level: { type: 'string' },
            keyword: { type: 'string' },
            tail: { type: 'integer' },
            crash: { type: 'boolean' },
          },
          additionalProperties: true,
          description: 'observe: also return device logs in the same call (hmos_log params)',
        },
      },
      required: ['action'],
    },
    output: { schema: TOOL_OUT_SCHEMA, render: toolRender },
    async execute(args, exec) {
      throwIfAborted(exec?.signal)
      const cli = resolveDevecoCli()
      if (!cli) return { ok: false, error: 'devecocli not found; install @deveco/deveco-cli or set DSH_HMOS_DEVECO_CLI' }
      const device = (typeof args?.device === 'string' && args.device.trim() ? args.device.trim() : '') || await firstRunningSerial(cli)
      if (!device) return { ok: false, error: '没有正在运行的模拟器:先 hmos_emu {action:"start", name:"<实例名>"}' }
      // One place threads the caller's signal, and one place turns an aborted run into the error
      // that stops every polling loop below instead of letting them spin to their deadline.
      const run = async (argv, timeoutMs) => {
        const r = await runCli([process.execPath, cli, ...argv], { timeoutMs, signal: exec?.signal })
        if (r.aborted) throw abortedError()
        return r
      }
      const depth = Number.isFinite(args?.depth) ? Math.max(0, Math.floor(args.depth)) : 0
      /**
       * The depth one call should dump at. A `steps` entry carries its own arguments ("same
       * parameters as a normal call" is what `steps` promises), so a per-step `depth` has to reach
       * `--depth`.
       */
      const depthOf = (step: any) => (Number.isFinite(step?.depth) ? Math.max(0, Math.floor(step.depth)) : depth)
      /** Where screenshots go: the session workspace, so the path it hands back can be read again. */
      const shotRoot = sessionWorkspace(exec)

      /** devecocli takes integer screen coordinates; a node centre lands on .5, so round on the way out. */
      const px = (n: number) => String(Math.round(Number(n)))

      /**
       * A step's own window selection wins, otherwise the call's — the same rule `depth` follows.
       * Returned as a scope object because the caller also needs it to report the depth override
       * `allWindows` forces.
       */
      const windowScope = (step?: Record<string, unknown>) => ({
        win: Number.isFinite(step?.window) ? Number(step?.window) : (Number.isFinite(args?.window) ? Number(args.window) : undefined),
        every: typeof step?.allWindows === 'boolean' ? step.allWindows : asBool(args?.allWindows),
      })

      /**
       * Dump the tree and remember it. A dump taken right after a navigation can come back with
       * only the progress line, so retry briefly before believing it. `full` switches devecocli to `--mode full`, the only mode that keeps
       * unlabeled and inert containers (much longer than the default mode for the same screen) — the
       * default prunes the very node that can be swallowing a tap.
       */
      const dumpLayout = async (full = false, atDepth = depth, step?: Record<string, unknown>): Promise<{ ok: boolean; lines: LayoutLine[]; error?: string }> => {
        const { win, every } = windowScope(step)
        // Any positive depth answers with the window roots alone, whose subtrees are empty — which
        // reads as "this screen has nothing on it". All windows means the content, so depth is 0.
        const at = every ? 0 : atDepth
        const argv = ['ui', 'layout', '--device', device, '--depth', String(at)]
        if (full) argv.push('--mode', 'full')
        // Other windows (system pickers, permission dialogs, UIExtension panels) are simply absent
        // from a focused-window dump; `--all-windows` is the only way to see them at all.
        if (every) argv.push('--all-windows')
        else if (win !== undefined) argv.push('--window', String(Math.floor(win)))
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const r = await run(argv, 30000)
          if (r.code !== 0) return { ok: false, lines: [], error: tailText(stripCliNotices(r.output), 6) }
          const lines = cleanLayout(r.output).split(/\r?\n/).map(parseLayoutLine).filter((l) => l.bounds)
          if (lines.length > 0) {
            lastLayout.set(device, lines)
            // A new dump is a new id space, so the previous ids may now name other nodes — unless
            // this dump is the same screen under another view (`filter` narrows the rows, it does
            // not move anything). Bumping the version for a read-only look would invalidate the
            // token a caller just used to learn the tree, and make it pay a second dump for a
            // press it was already holding the id for.
            const previous = lastDump.get(device)
            const current = lines.map((l) => l.raw.trim())
            // Same means same set of nodes, not same screenful: a narrower `depth` is a subtree of
            // the full dump, so comparing position by position called every shallow look a new
            // page and charged the caller a fresh token for a slice of the tree it already had.
            const sameSet = (a?: string[], b?: string[]) => {
              if (!a || !b) return false
              if (a.length === b.length && a.every((line, index) => line === b[index])) return true
              const seen = new Set(a)
              return b.every((line) => seen.has(line))
            }
            const sameTree = sameSet(previous, current)
            if (!sameTree) {
              const nextGen = (layoutGen.get(device) ?? 0) + 1
              layoutGen.set(device, nextGen)
              // What each id names in THIS dump, kept under the generation the caller will hold in
              // its token: a press that arrives after the screen moved on can then be told what it
              // was aiming at ("保存"), which no later dump can recover.
              const names = new Map<number, string>()
              lines.forEach((line, index) => {
                const label = line.text || nodeLabel(lines, index)
                if (label) names.set(index, label)
              })
              const perDevice = lastLayoutNames.get(device) ?? new Map<number, Map<number, string>>()
              perDevice.set(nextGen, names)
              // Two generations are enough for the one press that can still name the previous dump;
              // keeping more would grow with every scroll for no further use.
              for (const kept of perDevice.keys()) {
                if (kept < nextGen - 1) perDevice.delete(kept)
              }
              lastLayoutNames.set(device, perDevice)
            }
            // Never shrink the baseline: a dump that was narrower (`depth`, `filter`) would
            // otherwise make the next full dump of the same page look like a new one.
            if (!sameSet(previous, current) || current.length >= (previous?.length ?? 0)) lastDump.set(device, current)
            return { ok: true, lines }
          }
          if (attempt < 2) await new Promise((resolveWait) => setTimeout(resolveWait, 400))
        }
        return { ok: true, lines: [] }
      }

      /** Render rows, remembering what the caller saw so the next `changedOnly` has a baseline. */
      const renderFor = (rows: { index: number; line: LayoutLine }[], changedOnly: boolean, onDiff?: (changed: number) => void): string => {
        const keys = rawKeys(rows)
        // A filter that matched nothing is NOT "nothing changed": answer `matched:0`, never an empty
        // tree or `changed:0`.
        if (keys.length === 0) return 'matched:0'
        const previous = lastRender.get(device)
        lastRender.set(device, keys)
        // The first call has nothing to compare against, so answering with a wall of `+` lines would
        // only hide the tree the caller asked for; a diff needs two renders by definition.
        if (changedOnly && previous) {
          const diff = diffLines(previous, keys)
          // `total` stays the whole tree, so a one-line diff used to arrive as `total:12` next to a
          // single `+` row with nothing saying which number described which. The count of changed
          // rows is handed back separately for that reason.
          if (onDiff) onDiff(diff === 'changed:0' ? 0 : diff.split('\n').filter((line) => /^[+-]/.test(line)).length)
          return diff
        }
        return capLines(renderLines(rows)).join('\n')
      }

      const rt: UiRuntime = {
        api, ctx, device, exec, cli, depth, shotRoot,
        lastLayout, layoutGen, lastLayoutNames, lastRender, lastDump, lastShot, hmosLog,
        run, px, depthOf, windowScope, dumpLayout, renderFor,
        perform: (a: any) => perform(a),
        waitedDump: null,
      }

      /**
       * One action. A function rather than an inline chain, because `steps` runs exactly the same
       * code for each element — a batch must not be a second, subtly different implementation.
       * `a` is the step object when called from `steps`, the tool arguments otherwise.
       */
      async function perform(a: any): Promise<any> {
        const action = String(a?.action || '')
        rt.waitedDump = null
        if (action === 'find') return handleFind(rt, a)
        if (action === 'steps') return handleSteps(rt, a)
        if (action === 'layout') return handleLayout(rt, a)
        if (action === 'click' || action === 'longPress' || action === 'doubleTap') return handlePress(rt, a)
        if (action === 'text') return handleText(rt, a)
        if (action === 'clearText') return handleClearText(rt, a)
        if (action === 'pressKey') return handlePressKey(rt, a)
        if (action === 'swipe') return handleSwipe(rt, a)
        if (action === 'pinch') return handlePinch(rt, a)
        if (action === 'screenshot') return handleScreenshot(rt, a)
        if (action === 'drag' || action === 'fling') return handleDragFling(rt, a)
        if (action === 'scrollToStart' || action === 'scrollToEnd') return handleScrollTo(rt, a)
        if (action === 'waitFor') return handleWaitFor(rt, a)
        if (action === 'waitForChange') return handleWaitForChange(rt, a)
        if (action === 'waitForIdle') return handleWaitForIdle(rt, a)
        if (action === 'observe') return handleObserve(rt, a)
        if (action === 'windows') return handleWindows(rt, a)
        // The list is the enum itself, so the answer cannot drift from what the tool accepts.
        // `scroll` is not one of them on purpose: scrolling is `fling` with a direction (it derives
        // the points from the Scroll node) or with explicit coordinates.
        return { ok: false, error: `unknown action ${action};可用:${(ACTIONS as readonly string[]).join(', ')}。滚动用 fling 传 direction 或 x/y/x2/y2。` }
      }

      return perform(args)
    },
  }
}

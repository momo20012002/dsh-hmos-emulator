/**
 * Tool-call behavior driven end to end through `execute()` with a stand-in devecocli
 * (`fake-devecocli.js`); shared fixtures live in `tools-helpers.ts`.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CAN_SPAWN, WITH_DRAWER, WITHOUT_DRAWER, dir, stateFile, mountAll, mountTools, exec, installToolsHooks } from './tools-helpers.js'

installToolsHooks()

describe.skipIf(!CAN_SPAWN)('hmos_ui waitFor absent', () => {
  it('succeeds once the match is gone, polling past the first dump', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'waitFor', text: 'Drawer', absent: true, timeoutMs: 5000, pollMs: 50 }, exec)
    expect(result.ok).toBe(true)
    expect(result.absent).toBe(true)
    expect(result.matched).toEqual([])
    // The first dump still had the drawer, so a second one must have been taken.
    expect(existsSync(stateFile)).toBe(true)
  })

  it('fails with the node it could not lose, so the caller sees what is still there', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = WITH_DRAWER
    process.env.DSH_FAKE_LAYOUT_LATER = WITH_DRAWER
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'waitFor', text: 'Drawer', absent: true, timeoutMs: 300, pollMs: 50 }, exec)
    expect(result.ok).toBe(false)
    expect(result.absent).toBe(true)
    expect(result.matched).toHaveLength(1)
    expect(result.tree).toContain('Drawer')
  })

  // the dump that matched is already in memory, so answering without its tree cost a
  // second call ("wait for X" → "lay out X" → "tap X").
  it('answers a successful wait with the tree it matched in', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'waitFor', textRegex: 'Page title', timeoutMs: 5000, pollMs: 50 }, exec)
    expect(result.ok).toBe(true)
    expect(result.tree).toContain('Page title')
    // The ids in it are the ones `click {id}` resolves against: the matching dump refreshed them.
    expect(result.tree).toMatch(/#\d+ Text \[140,190,1096,264\] "Page title"/)
  })

})

// `waitForChange` answers with the screen it changed into, not just the diff: the dump that saw the
// change is already in memory, so answering without its tree cost a `layout` round after every wait.

describe.skipIf(!CAN_SPAWN)('hmos_ui waitForChange result', () => {
  it('answers a change with the page, the tree and the rows that moved', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = [
      '[0,0,1320,2856]',
      '  Text [140,190,1096,264] "训练模式"',
      '  Button [0,0,660,200] clickable "Save"',
    ].join('\n')
    process.env.DSH_FAKE_LAYOUT_LATER = [
      '[0,0,1320,2856]',
      '  Text [140,190,1096,264] "宫殿训练"',
    ].join('\n')
    const emuUi = mountTools()
    // The baseline is the last dump this device gave, so one `layout` sets it up.
    await emuUi.execute({ action: 'layout' }, exec)
    const result = await emuUi.execute({ action: 'waitForChange', timeoutMs: 5000, pollMs: 50 }, exec)
    expect(result.ok).toBe(true)
    expect(result.page).toBe('宫殿训练')
    expect(result.tree).toContain('宫殿训练')
    expect(result.changed).toContain('宫殿训练')
    // The ids in the tree are the ones the caller acts on next, so they come from this same dump.
    expect(result.tree).toMatch(/#\d+ Text \[140,190,1096,264\] "宫殿训练"/)
  })
})

describe.skipIf(!CAN_SPAWN)('hmos_ui thenWaitFor', () => {
  it('waits for the condition after the tap, then dumps, and reports the wait', async () => {
    const emuUi = mountTools()
    // The first dump is WITH_DRAWER, later ones are not — so "the drawer is gone" is reached by
    // polling, and the tree that comes back is the settled one.
    const result = await emuUi.execute({
      action: 'click', x: 100, y: 200, thenWaitFor: { text: 'Drawer', absent: true, timeoutMs: 8000, pollMs: 50 },
    }, exec)
    expect(result.ok).toBe(true)
    expect(result.thenWaitFor).toMatchObject({ ok: true, absent: true })
    expect(result.tree).not.toContain('Drawer')
  })

  it('keeps the tree even when the condition never holds, and says so', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = WITH_DRAWER
    process.env.DSH_FAKE_LAYOUT_LATER = WITH_DRAWER
    const emuUi = mountTools()
    const result = await emuUi.execute({
      action: 'click', x: 100, y: 200, thenWaitFor: { text: 'Drawer', absent: true, timeoutMs: 300, pollMs: 50 }, thenLayout: true,
    }, exec)
    expect(result.ok).toBe(true)          // the tap itself worked
    expect(result.thenWaitFor.ok).toBe(false)
    expect(result.thenWaitFor.error).toBeTruthy()
    expect(result.tree).toContain('Drawer')
  })

  it('reuses the dump that satisfied the condition instead of dumping again', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({
      action: 'click', x: 100, y: 200, thenWaitFor: { text: 'Drawer', absent: true, timeoutMs: 8000, pollMs: 50 },
    }, exec)
    expect(result.ok).toBe(true)
    expect(result.thenWaitFor.ok).toBe(true)
    expect(result.tree).not.toContain('Drawer')
    const dumps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'layout')
    expect(dumps).toHaveLength(2)
  })

  it('does not reuse a wait dump taken under another depth', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({
      action: 'click', x: 100, y: 200, depth: 2,
      thenWaitFor: { text: 'Drawer', absent: true, depth: 0, timeoutMs: 8000, pollMs: 50 },
    }, exec)
    expect(result.ok).toBe(true)
    expect(result.thenWaitFor.ok).toBe(true)
    const dumps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'layout')
    expect(dumps).toHaveLength(3)
    expect(dumps[dumps.length - 1][dumps[dumps.length - 1].indexOf('--depth') + 1]).toBe('2')
  })

})

// `steps` promises "the same parameters as a normal call", but every batched layout dumped
// at the outer `depth` — a batch quietly got fatter instead of failing.

describe.skipIf(!CAN_SPAWN)('hmos_ui per-step depth', () => {
  const layoutDepths = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
    .filter((a) => a[0] === 'ui' && a[1] === 'layout')
    .map((a) => a[a.indexOf('--depth') + 1])

  it('passes each step own depth through to devecocli', async () => {
    const emuUi = mountTools()
    await emuUi.execute({ action: 'steps', steps: [{ action: 'layout', depth: 1 }, { action: 'layout', depth: 2 }] }, exec)
    expect(layoutDepths()).toEqual(['1', '2'])
  })

  it('falls back to the outer depth when a step has none', async () => {
    const emuUi = mountTools()
    await emuUi.execute({ action: 'steps', depth: 3, steps: [{ action: 'layout' }, { action: 'layout', depth: 1 }] }, exec)
    expect(layoutDepths()).toEqual(['3', '1'])
  })

  it('uses the click step own depth for its follow-up dump', async () => {
    const emuUi = mountTools()
    await emuUi.execute({ action: 'click', x: 10, y: 20, thenLayout: true, waitMs: 0, depth: 1 }, exec)
    expect(layoutDepths()).toEqual(['1'])
  })
})

// A focused-window dump omits every other window: system pickers, permission dialogs and
// UIExtension panels are not in it at all, so the window selection has to reach devecocli as-is.

describe.skipIf(!CAN_SPAWN)('hmos_ui window scope', () => {
  const windowFlags = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
    .filter((a) => a[0] === 'ui' && a[1] === 'layout')
    .map((a) => {
      if (a.includes('--all-windows')) return ['--all-windows']
      const at = a.indexOf('--window')
      return at >= 0 ? ['--window', a[at + 1]] : []
    })

  it('passes --all-windows through, and --window when one id is asked for', async () => {
    const emuUi = mountTools()
    await emuUi.execute({ action: 'layout', allWindows: true }, exec)
    await emuUi.execute({ action: 'layout', window: 31 }, exec)
    expect(windowFlags()).toEqual([['--all-windows'], ['--window', '31']])
  })

  it('inherits the call window scope in a step, and lets a step override it', async () => {
    const emuUi = mountTools()
    await emuUi.execute({
      action: 'steps', window: 31,
      steps: [{ action: 'layout' }, { action: 'layout', window: 7 }, { action: 'layout', allWindows: true }],
    }, exec)
    expect(windowFlags()).toEqual([['--window', '31'], ['--window', '7'], ['--all-windows']])
  })

  it('refuses depth together with allWindows instead of quietly rewriting the depth', async () => {
    const emuUi = mountTools()
    // Any positive depth returns the window roots alone, so `allWindows` + `depth:3` reads as
    // "this screen has nothing on it". Answering with a depth the caller did not ask for hides that;
    // the call says which pair cannot be combined instead.
    const result = await emuUi.execute({ action: 'layout', depth: 3, allWindows: true }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('互斥')
    const dumps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'layout')
    expect(dumps).toEqual([])
  })
})

// devecocli synthesizes a gesture from `--speed`, and reports success either way: `swipe`/`fling`
// never forwarded the speed at all, while a drag without one moved nothing.
// Scrolling without coordinates: `fling` derives the points from the screen's Scroll area, which is
// the only scrolling entry that works here — `dircfling` exits 0 without moving anything.

describe.skipIf(!CAN_SPAWN)('steps failure reporting', () => {
  // `find` was handled beside `perform` while `steps` runs every step through `perform`, so a `find`
  // step answered "unknown action find" — while naming find in the list of actions it accepts.
  it('runs a find step through the same path as a find call', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'steps', steps: [{ action: 'find', selector: 'text=设置' }] }, exec)
    expect(result.ok).toBe(true)
    expect(result.steps[0].ok).toBe(true)
    // The step's result is the answer of the last step, which is where the node rides.
    expect(result.last.found).toBe(true)
    expect(result.last.node.text).toBe('设置')
    // The step rides through the same path as a plain call. Only the argv is asserted here: `ui` is not
    // in the fake's flag table, which makes the fake refuse every `ui` verb and the layout tests rely on.
    expect(readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      .some((a) => a[1] === 'find' && a.includes('text=设置'))).toBe(true)
  })

  const MISS = { action: 'click', label: '绝不存在的按钮ZZZ' }

  it('names the step the batch actually stopped at, and nothing else', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'steps', steps: [{ action: 'layout' }, MISS, { action: 'layout' }] }, exec)
    expect(result.ok).toBe(false)
    expect(result.stoppedAt).toBe(1)
    expect(result.failedAt).toBeUndefined()
    // Stopping at step 1 is the point: step 2 never ran.
    expect(result.steps).toHaveLength(2)
  })

  it('lists the failing indices of a continue batch instead of claiming it stopped', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'steps', onFail: 'continue', steps: [MISS, { action: 'layout' }, MISS] }, exec)
    expect(result.ok).toBe(false)
    expect(result.failedAt).toEqual([0, 2])
    expect(result.stoppedAt).toBeUndefined()
    expect(result.steps).toHaveLength(3)

    // Nothing failed: neither field is emitted (it never stopped and has nothing to report).
    const clean = await emuUi.execute({ action: 'steps', onFail: 'continue', steps: [{ action: 'layout' }, { action: 'layout' }] }, exec)
    expect(clean.ok).toBe(true)
    expect(clean.stoppedAt).toBeUndefined()
    expect(clean.failedAt).toBeUndefined()
  })
})

// the automatic failure shot was stored and only its path returned, so every failure cost
// one more call to look at it.

describe.skipIf(!CAN_SPAWN)('failure shots', () => {
  it('attaches the automatic shot of a missed click when read is set', async () => {
    const emuUi = mountTools()
    const args = { action: 'click', label: 'Nothing like this', read: true }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(false)
    expect(value.shot).toContain('auto-click')
    expect(value.image).toMatchObject({ attachmentId: 'sha256:fake' })
    expect(emuUi.output.render(args, value).map((b) => b.type)).toEqual(['text', 'image'])
  })

  it('attaches the shot of a timed-out wait when read is set', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = WITH_DRAWER
    process.env.DSH_FAKE_LAYOUT_LATER = WITH_DRAWER
    const emuUi = mountTools()
    const args = { action: 'waitFor', text: 'Nowhere', read: true, timeoutMs: 300, pollMs: 50 }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(false)
    expect(value.shot).toContain('auto-waitFor')
    expect(value.image).toMatchObject({ attachmentId: 'sha256:fake' })
  })

  it('asks for one dump when the budget is shorter than one, and says why it ran over', async () => {
    // A dump is a single CLI call of 1.5-3 s that cannot be interrupted, so a 300 ms budget could only
    // ever end after the dump in flight. The old loop asked for one more dump before checking the
    // deadline, so `timeoutMs:800` answered after 2 914 ms with nothing explaining the difference.
    process.env.DSH_FAKE_LAYOUT_FIRST = WITH_DRAWER
    process.env.DSH_FAKE_LAYOUT_LATER = WITH_DRAWER
    const emuUi = mountTools()
    const value = await emuUi.execute({ action: 'waitFor', text: 'Nowhere', timeoutMs: 40, pollMs: 50 }, exec)
    expect(value.ok).toBe(false)
    expect(value.dumps).toBe(1)
    expect(value.timeoutMs).toBe(40)
  })
})

// a doc lookup is search-then-read, so `open` brings the body along.

describe.skipIf(!CAN_SPAWN)('layout depth note', () => {
  const CONTAINERS_ONLY = [
    '[0,0,1320,2856]',
    '  root [0,137,1320,2856]',
    '    window [0,137,1320,2856]',
  ].join('\n')

  it('explains a textless shallow dump instead of letting it read as empty', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = CONTAINERS_ONLY
    process.env.DSH_FAKE_LAYOUT_LATER = CONTAINERS_ONLY
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'layout', full: true, depth: 3 }, exec)
    expect(result.total).toBe(3)
    expect(result.page).toBeNull()
    expect(result.note).toContain('depth:0')
    expect(result.note).toContain('full')
  })

  // Measured on a device: a deep page read at depth 2 answered a bare `matched:0`, which reads the
  // same as "this page has no such node" when the truth was "this dump never reached it".
  it('says a filter matched nothing because the slice was too shallow', async () => {
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'layout', depth: 3, filter: { textRegex: '闪卡集' } }, exec)
    expect(result.tree).toBe('matched:0')
    expect(result.total).toBeGreaterThan(0)
    expect(result.note).toContain('没有符合 filter 的节点')
    expect(result.note).toContain('depth:0')
  })

  it('stays quiet when the dump has text, and when depth is unlimited', async () => {    const withText = await mountTools().execute({ action: 'layout', depth: 3 }, exec)
    expect(withText.note).toBeUndefined()

    process.env.DSH_FAKE_LAYOUT_FIRST = CONTAINERS_ONLY
    process.env.DSH_FAKE_LAYOUT_LATER = CONTAINERS_ONLY
    const unlimited = await mountTools().execute({ action: 'layout', depth: 0 }, exec)
    expect(unlimited.note).toBeUndefined()
  })
})

// `keep:false` without `read` has nothing to hand over: the file is deleted and no path returned.

// "no title on this screen" and "the field is not there" must not look identical.

describe.skipIf(!CAN_SPAWN)('page field', () => {
  it('is always present, null when the tree has no title', async () => {
    // The only text sits deep in the tree — exactly the shape `pageTitle` refuses to guess from.
    process.env.DSH_FAKE_LAYOUT_FIRST = [
      '[0,0,1320,2856]',
      '  Column [0,0,1320,2856]',
      '    Row [0,0,1320,2856]',
      '      Text [10,10,90,90] "zzz"',
    ].join('\n')
    process.env.DSH_FAKE_LAYOUT_LATER = process.env.DSH_FAKE_LAYOUT_FIRST
    const emuUi = mountTools()
    const bare = await emuUi.execute({ action: 'layout' }, exec)
    expect(bare.page).toBeNull()
    const clicked = await emuUi.execute({ action: 'click', x: 5, y: 5 }, exec)
    // Named before-the-tap: the tree this came from is the one the point was resolved against, and a
    // field called `page` beside the coordinates read as the page after the tap.
    expect(clicked.pageBeforeTap).toBeNull()
    // Without thenLayout no dump follows the tap, so there is no after-the-tap page to invent.
    expect(clicked.page).toBeUndefined()
  })

  it('still reports the title when there is one', async () => {
    // The title comes from the `NavDestination` subtree (the shape the real dumps have).
    process.env.DSH_FAKE_LAYOUT_FIRST = [
      '[0,0,1320,2856]',
      '  Navigation [0,137,1320,2856]',
      '    NavDestination [0,137,1320,2856]',
      '      Text [140,190,1096,264] "Sample title"',
    ].join('\n')
    process.env.DSH_FAKE_LAYOUT_LATER = process.env.DSH_FAKE_LAYOUT_FIRST
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'layout' }, exec)
    expect(result.page).toBe('Sample title')
  })
})

// An id is a position in one dump, and devecocli prints no node id of its own: a page that changed
// under the caller makes the same id point at a different widget, which is how a wrong button gets
// tapped with no error. The layout's version is the token that turns that into a refusal.

describe.skipIf(!CAN_SPAWN)('id token', () => {
  const TREE = (label) => ['[0,0,1320,2856]', `  Button [0,0,660,200] clickable "${label}"`].join('\n')
  // An inert label inside a clickable row: the tap succeeds and nothing changes.
  const INERT_TREE = [
    '[0,0,1320,2856]',
    '  Row [0,1000,1320,1200] clickable',
    '    Text [100,1050,400,1150] "本周还没开始练"',
  ].join('\n')
  // Only the vars these cases touch: the file's other describes set their own defaults, and wiping
  // every DSH_FAKE_* left them running without a device.
  afterEach(() => {
    delete process.env.DSH_FAKE_LAYOUT_NTH
    process.env.DSH_FAKE_LAYOUT_FIRST = WITH_DRAWER
    process.env.DSH_FAKE_LAYOUT_LATER = WITHOUT_DRAWER
  })
  // The tab label is not clickable itself; a longer text field holds the same characters.
  const CONTAINS_TREE = [
    '[0,0,1320,2856]',
    '  TextInput [112,2289,1208,2429] clickable "我的第一座宫殿"',
    '  Column [1056,2646,1320,2856] clickable',
    '    Text [1139,2785,1238,2842] "我的"',
  ].join('\n')
  const FULL_TREE = ['[0,0,1320,2856]', '  Column [0,0,1320,2856]', '    Button [0,0,660,200] clickable "Save"'].join('\n')
  const SHALLOW_TREE = ['[0,0,1320,2856]', '  Column [0,0,1320,2856]'].join('\n')

  it('keeps the version when the dump is the same screen, and moves it when the tree differs', async () => {
    // A read-only look at an unchanged screen must not invalidate the token the caller already has:
    // otherwise the id it just read is spent, and pressing it costs another dump. A tree that really
    // differs is a new id space, so the old token must stop working.
    process.env.DSH_FAKE_LAYOUT_FIRST = TREE('Save')
    process.env.DSH_FAKE_LAYOUT_LATER = TREE('Save')
    const emuUi = mountTools()
    const first = await emuUi.execute({ action: 'layout' }, exec)
    const same = await emuUi.execute({ action: 'layout' }, exec)
    expect(same.layoutVersion).toBe(first.layoutVersion)
  })

  it('reports how many rows changed, since total is the whole tree', async () => {
    // `total` keeps meaning "the whole tree", so a one-row diff used to answer `total:12` beside a
    // single `+` line with nothing saying which number described which.
    process.env.DSH_FAKE_LAYOUT_FIRST = WITH_DRAWER
    process.env.DSH_FAKE_LAYOUT_LATER = WITHOUT_DRAWER
    const emuUi = mountTools()
    await emuUi.execute({ action: 'layout' }, exec)
    const diff = await emuUi.execute({ action: 'layout', changedOnly: true }, exec)
    expect(diff.total).toBeGreaterThan(0)
    expect(diff.changedLines).toBeGreaterThan(0)
    expect(diff.tree).toContain('-')
  })

  it('refuses an id that is not clickable, and names the control around it', async () => {
    // devecocli taps an inert node happily and the screen does not move, which reads back as
    // "the button did nothing". Saying it before the tap is the only honest option.
    process.env.DSH_FAKE_LAYOUT_FIRST = INERT_TREE
    const emuUi = mountTools()
    const seen = await emuUi.execute({ action: 'layout' }, exec)
    const press = await emuUi.execute({ action: 'click', id: 2, layoutVersion: seen.layoutVersion }, exec)
    expect(press.ok).toBe(false)
    expect(press.refused).toBe('not-clickable')
    expect(press.error).toContain('不可点')
    expect(press.clickableAncestor).toContain('Row')
    const taps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'click')
    expect(taps).toEqual([])
  })

  it('presses the node whose text is the label, not a longer one that contains it', async () => {
    // "我的" hit the TextInput "我的第一座宫殿" and renamed a palace, because containment outranked
    // the exact tab label once the tab itself was not clickable.
    process.env.DSH_FAKE_LAYOUT_FIRST = CONTAINS_TREE
    const emuUi = mountTools()
    const press = await emuUi.execute({ action: 'click', label: '我的' }, exec)
    expect(press.ok).toBe(true)
    expect(press.matchedBy).toBeUndefined()
    expect(press.x).toBe(1188)
    // Center of the tab, not the label: a center in the bottom 5% is moved to the node's upper third.
    expect(press.y).toBe(2681)
  })

  it('keeps the version when the same page is answered narrower', async () => {
    // A `depth` or `filter` dump is a slice of the tree the caller already holds, so it moves no
    // node: charging a new token for it made the caller pay a second dump to re-learn what it had.
    process.env.DSH_FAKE_LAYOUT_NTH = JSON.stringify([FULL_TREE, SHALLOW_TREE, FULL_TREE])
    const emuUi = mountTools()
    const full = await emuUi.execute({ action: 'layout' }, exec)
    const shallow = await emuUi.execute({ action: 'layout', depth: 1 }, exec)
    const again = await emuUi.execute({ action: 'layout' }, exec)
    expect(shallow.layoutVersion).toBe(full.layoutVersion)
    expect(again.layoutVersion).toBe(full.layoutVersion)
  })

  it('moves the version when the page really changed', async () => {
    // The fake answers the first dump with Save and every later one with Delete all, which is the
    // page changing under the caller — the one case a token has to stop working for.
    process.env.DSH_FAKE_LAYOUT_FIRST = TREE('Save')
    process.env.DSH_FAKE_LAYOUT_LATER = TREE('Delete all')
    const emuUi = mountTools()
    const before = await emuUi.execute({ action: 'layout' }, exec)
    const after = await emuUi.execute({ action: 'layout' }, exec)
    expect(after.layoutVersion).toBe(before.layoutVersion + 1)
  })

  it('taps the id of the dump the caller names', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = TREE('Save')
    process.env.DSH_FAKE_LAYOUT_LATER = TREE('Save')
    const emuUi = mountTools()
    const seen = await emuUi.execute({ action: 'layout' }, exec)
    const press = await emuUi.execute({ action: 'click', id: 1, layoutVersion: seen.layoutVersion }, exec)
    expect(press.ok).toBe(true)
    expect(press.idUnverified).toBeUndefined()
  })

  it('refuses a stale id instead of tapping whatever sits there now', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = TREE('Save')
    process.env.DSH_FAKE_LAYOUT_LATER = TREE('Delete all')
    const emuUi = mountTools()
    const seen = await emuUi.execute({ action: 'layout' }, exec)
    // The page changes under the caller, so id 1 now names a different button.
    await emuUi.execute({ action: 'layout' }, exec)
    const press = await emuUi.execute({ action: 'click', id: 1, layoutVersion: seen.layoutVersion }, exec)
    expect(press.ok).toBe(false)
    expect(press.error).toContain('已过期')
    const taps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'click')
    expect(taps).toEqual([])
  })

  it('says what the caller meant and what sits there now, so one reply decides the next move', async () => {
    // The tool refuses rather than retrying: the page moved, so the id may sit on another control and
    // pressing it would be the very wrong tap this guard exists to stop. What a fresh dump alone
    // cannot recover is the control the caller had in mind — that is kept and handed back.
    process.env.DSH_FAKE_LAYOUT_FIRST = TREE('Save')
    process.env.DSH_FAKE_LAYOUT_LATER = TREE('Delete all')
    const emuUi = mountTools()
    const seen = await emuUi.execute({ action: 'layout' }, exec)
    await emuUi.execute({ action: 'layout' }, exec)
    const press = await emuUi.execute({ action: 'click', id: 1, layoutVersion: seen.layoutVersion }, exec)
    expect(press.ok).toBe(false)
    expect(press.refused).toBe('stale-layoutVersion')
    expect(press.meantToPress).toBe('Save')
    expect(press.nowAtSameId).toBe('Delete all')
    expect(press.error).toContain('Save')
    expect(press.error).toContain('Delete all')
    // Still no tap: naming the two is not permission to press either one.
    const taps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'click')
    expect(taps).toEqual([])
  })

  it('refuses an id that carries no layoutVersion, before any tap is sent', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = TREE('Save')
    process.env.DSH_FAKE_LAYOUT_LATER = TREE('Save')
    const emuUi = mountTools()
    const seen = await emuUi.execute({ action: 'layout' }, exec)
    const press = await emuUi.execute({ action: 'click', id: 1 }, exec)
    expect(press.ok).toBe(false)
    expect(press.error).toContain('layoutVersion')
    // The answer names the version to use, so the retry needs no second dump.
    expect(press.error).toContain(String(seen.layoutVersion))
    const taps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'click')
    expect(taps).toEqual([])
  })
})

// debugging an odd screen was `act → observe → hmos_log`.
// `page` beside `x`/`y` read as "the page after the tap", but it is read before the tap: a caller
// concluded the navigation had not happened and tapped again.

describe.skipIf(!CAN_SPAWN)('page before and after a tap', () => {
  it('names the pre-tap page, and only answers the post-tap one when it dumped after the tap', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = [
      '[0,0,1320,2856]',
      '  Text [140,190,1096,264] "训练模式"',
      '  Row [140,300,1096,380] clickable',
      '    Text [200,320,900,370] "路径走查"',
    ].join('\n')
    process.env.DSH_FAKE_LAYOUT_LATER = [
      '[0,0,1320,2856]',
      '  Text [140,190,1096,264] "宫殿训练"',
      '  Text [200,320,900,370] "已开始"',
    ].join('\n')
    // The fake CLI answers FIRST only while its state file is empty, and the state counts dumps
    // across mounts — so one case cannot reuse the other's counter.
    const reset = () => { process.env.DSH_FAKE_STATE = join(dir, `state-${Math.random().toString(36).slice(2)}`) }
    reset()
    const bare = await mountTools().execute({ action: 'click', label: '路径走查' }, exec)
    expect(bare.pageBeforeTap).toBe('训练模式')
    expect(bare.page).toBeUndefined()

    reset()
    const verified = await mountTools().execute({ action: 'click', label: '路径走查', thenLayout: true, waitMs: 0 }, exec)
    expect(verified.pageBeforeTap).toBe('训练模式')
    expect(verified.page).toBe('宫殿训练')
  })
})

describe.skipIf(!CAN_SPAWN)('ambiguous label', () => {
  // A press cannot be undone, so anything short of one unmistakable control comes back as
  // candidates. Deciding it in the tool would mean pressing the wrong one and explaining afterwards.
  // Both controls read the same words, so their own text cannot tell them apart; the card each one
  // sits in does. That is what `at` is for, and it is why each card is a sibling list item holding
  // its own title — under one shared page-level parent, both cards inherit card one's title.
  const TWO_SAME = [
    '[0,0,1320,2856]',
    '  Column [56,561,1264,902]',
    '    Text [101,625,1093,699] "第一张"',
    '    Row [101,720,1093,780] clickable',
    '      Text [101,720,1093,780] "我的照片宫殿"',
    '  Column [56,1644,1264,1985]',
    '    Text [101,1708,1093,1782] "第二张"',
    '    Row [101,1803,1093,1863] clickable',
    '      Text [101,1803,1093,1863] "我的照片宫殿"',
  ].join('\n')

  it('refuses to choose between several matches and hands every candidate back', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = TWO_SAME
    process.env.DSH_FAKE_LAYOUT_LATER = TWO_SAME
    const result = await mountTools().execute({ action: 'click', label: '我的照片宫殿' }, exec)
    expect(result.ok).toBe(false)
    expect(result.refused).toBe('ambiguous-label')
    expect(result.matchCount).toBe(2)
    expect(result.candidates).toHaveLength(2)
    // The two candidates are told apart by their own bounds and by the card they sit in.
    expect(result.candidates[0].bounds).not.toEqual(result.candidates[1].bounds)
    expect(result.candidates[0].at).not.toBe(result.candidates[1].at)
    // The sentence names the escape hatch, so a caller that knows which one it wants knows what to pass.
    expect(result.error).toContain('labelIndex')
    // Nothing was pressed: that is the whole point of refusing.
    const taps = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'click')
    expect(taps).toEqual([])
  })

  it('presses the candidate the caller names once it decides', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = TWO_SAME
    process.env.DSH_FAKE_LAYOUT_LATER = TWO_SAME
    const result = await mountTools().execute({ action: 'click', label: '我的照片宫殿', labelIndex: 1 }, exec)
    expect(result.ok).toBe(true)
    expect(result.matchCount).toBe(2)
    expect(result.pickedIndex).toBe(1)
    // The second card sits lower on the screen, so the press proves the index was honoured.
    expect(result.y).toBeGreaterThan(1700)
  })

  it('refuses a lone match whose text only contains the label', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = [
      '[0,0,1320,2856]',
      '  Row [56,561,1264,1602] clickable',
      '    Text [101,625,1093,699] "我的第一座宫殿"',
    ].join('\n')
    const result = await mountTools().execute({ action: 'click', label: '我的' }, exec)
    expect(result.ok).toBe(false)
    expect(result.refused).toBe('ambiguous-label')
    // The candidate shows the text the control really carries, which is what the caller needs next.
    expect(result.candidates[0].label).toBe('我的第一座宫殿')
    expect(result.candidates[0].exact).toBe(false)
  })

  it('still presses a lone match whose text differs only by trailing space or an arrow', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = [
      '[0,0,1320,2856]',
      '  Row [56,2034,1264,2100] clickable',
      '    Text [1042,2038,1219,2083] "查看日历 ›"',
    ].join('\n')
    const result = await mountTools().execute({ action: 'click', label: '查看日历' }, exec)
    expect(result.ok).toBe(true)
    expect(result.matchedBy).toBeUndefined()
  })

  it('keeps the fields off a call that matched exactly one control', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = [
      '[0,0,1320,2856]',
      '  Row [56,2034,1264,2100] clickable',
      '    Text [1042,2038,1219,2083] "保存"',
    ].join('\n')
    const result = await mountTools().execute({ action: 'click', label: '保存' }, exec)
    expect(result.ok).toBe(true)
    // No noise on the normal path: the extra keys only appear when they carry an answer.
    expect(result.matchCount).toBeUndefined()
    expect(result.refused).toBeUndefined()
  })
})

describe.skipIf(!CAN_SPAWN)('hmos_ui windows', () => {
  it('lists the device windows, so a window id never has to be guessed', async () => {
    process.env.DSH_FAKE_WINDOWS = '[{"id":1,"name":"EntryAbility"},{"id":2,"name":"GlobalSearch"}]'
    try {
      const ui = mountAll().find((def) => def.name === 'hmos_ui')
      const result = await ui.execute({ action: 'windows', device: 'emulator-5554' }, exec)
      expect(result.ok).toBe(true)
      expect(result.action).toBe('windows')
      expect(result.windows).toHaveLength(2)
      expect(result.windows[1].name).toBe('GlobalSearch')
    } finally {
      delete process.env.DSH_FAKE_WINDOWS
    }
  })

  it('keeps the update notice out of a failed list, where it would read as the reason', async () => {
    // Every real invocation appends the notice, so a failure carries it with no JSON beside it. Left in,
    // `error` answers with the CLI's upgrade advice instead of what went wrong.
    const notice = 'New cli version 1.3.13-alpha available, run `devecocli update` to update'
    process.env.DSH_FAKE_WINDOWS = `Error: window list failed: no device\n${notice}\n`
    process.env.DSH_FAKE_WINDOWS_CODE = '1'
    try {
      const ui = mountAll().find((def) => def.name === 'hmos_ui')
      const result = await ui.execute({ action: 'windows', device: 'emulator-5554' }, exec)
      expect(result.ok).toBe(false)
      expect(result.windows).toEqual([])
      expect(result.error).toContain('no device')
      expect(result.error).not.toContain('available')
      expect(result.tail).not.toContain('available')
    } finally {
      delete process.env.DSH_FAKE_WINDOWS
      delete process.env.DSH_FAKE_WINDOWS_CODE
    }
  })

  it('keeps the update notice out of a layout dump, so it never reads as a node line', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = 'Dumping layout...\nText [0,0,100,100] "保存"\nNew docs version 1.3.13-alpha available, run `devecocli docs update` to upgrade\n'
    try {
      const ui = mountAll().find((def) => def.name === 'hmos_ui')
      const result = await ui.execute({ action: 'layout', device: 'emulator-5554' }, exec)
      expect(result.ok).toBe(true)
      expect(result.total).toBe(1)
      expect(result.tree).toContain('保存')
      expect(JSON.stringify(result)).not.toContain('available')
    } finally {
      delete process.env.DSH_FAKE_LAYOUT_FIRST
    }
  })
})

// The emulator controls are one verb each, and the only thing the caller can check without a device
// is the argv: which verb, which target, which injected value. Every case asserts that, because the
// failure mode worth catching is not "the CLI is broken" but "we asked it for the wrong thing".

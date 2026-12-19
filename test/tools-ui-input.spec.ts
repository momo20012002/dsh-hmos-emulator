/**
 * Tool-call behavior driven end to end through `execute()` with a stand-in devecocli
 * (`fake-devecocli.js`); shared fixtures live in `tools-helpers.ts`.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodePng, encodePng } from '../lib/index.js'
import { CAN_SPAWN, dir, savedImages, mountAll, mountTools, exec, installToolsHooks } from './tools-helpers.js'

installToolsHooks()

describe.skipIf(!CAN_SPAWN)('hmos_ui scroll without coordinates', () => {
  const SCROLL_PAGE = [
    '[0,0,1320,2856]',
    '  Scroll [0,333,1320,2856] scrollable',
    '    Text [56,375,267,437] "基础训练"',
  ].join('\n')
  const NO_SCROLL = [
    '[0,0,1320,2856]',
    '  Column [0,333,1320,2856]',
    '    Text [56,375,267,437] "没有滚动区"',
  ].join('\n')

  const flings = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
    .filter((a) => a[0] === 'ui' && a[1] === 'fling')

  it('derives the two points from the Scroll area when only a direction is given', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = SCROLL_PAGE
    process.env.DSH_FAKE_LAYOUT_LATER = SCROLL_PAGE
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'fling', direction: 'up' }, exec)
    expect(result.ok).toBe(true)
    // `up` throws the content upward: from below the centre to above it, both inside the area.
    expect(result.y).toBeGreaterThan(result.y2)
    expect(result.y).toBeGreaterThanOrEqual(333)
    expect(result.x).toBe(result.x2)
    const sent = flings()
    expect(sent[sent.length - 1]).toContain('fling')
  })

  it('refuses a direction-only fling on a page with no Scroll area, naming the way out', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = NO_SCROLL
    process.env.DSH_FAKE_LAYOUT_LATER = NO_SCROLL
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'fling', direction: 'down' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Scroll')
    // The escape hatch is named, so the caller is not left without a way to scroll this screen:
    // on a page with a screen-sized root the answer carries the coordinates it would have thrown.
    expect(result.error).toMatch(/x=\d+,y=\d+;x2=\d+,y2=\d+/)
    expect(flings()).toEqual([])
  })

  it('still demands coordinates from drag, which has no direction to derive them from', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = SCROLL_PAGE
    process.env.DSH_FAKE_LAYOUT_LATER = SCROLL_PAGE
    const result = await mountTools().execute({ action: 'drag', direction: 'up' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('drag 给 x/y/x2/y2')
  })

  it('jumps to the top or bottom and says whether the view really moved', async () => {
    // `scrollToStart` / `scrollToEnd` have a plain name and map straight onto the CLI verbs. The exit
    // code says the command ran, not that the view moved, so the page is compared and a screen that
    // was already at that end answers `scrolled:false` with a reason instead of a bare ok.
    process.env.DSH_FAKE_LAYOUT_FIRST = SCROLL_PAGE
    process.env.DSH_FAKE_LAYOUT_LATER = NO_SCROLL
    const moved = await mountTools().execute({ action: 'scrollToEnd' }, exec)
    expect(moved.ok).toBe(true)
    expect(moved.scrolled).toBe(true)
    const verbs = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'scrolltoend')
    expect(verbs.length).toBe(1)

    process.env.DSH_FAKE_LAYOUT_FIRST = SCROLL_PAGE
    process.env.DSH_FAKE_LAYOUT_LATER = SCROLL_PAGE
    const still = await mountTools().execute({ action: 'scrollToStart' }, exec)
    expect(still.ok).toBe(true)
    expect(still.scrolled).toBe(false)
    expect(still.note).toContain('没有变化')

    // A page with no scroll container cannot move at all, and "maybe you are already at the end"
    // would send the caller hunting for content that is not there — so the two cases are told apart
    // by the dump that was just taken.
    process.env.DSH_FAKE_LAYOUT_FIRST = NO_SCROLL
    process.env.DSH_FAKE_LAYOUT_LATER = NO_SCROLL
    const stuck = await mountTools().execute({ action: 'scrollToEnd' }, exec)
    expect(stuck.ok).toBe(true)
    expect(stuck.scrolled).toBe(false)
    expect(stuck.note).toContain('没有可滚动的容器')
  })

  it('names the actions it accepts when the action is misspelt', async () => {
    // The action list is already in the schema, but a caller that sent the wrong word reads the
    // error, not the schema — and "unknown action" alone costs the round this tool exists to save.
    for (const [tool, wrong, expectListed, extra] of [
      ['hmos_device', 'stat', 'sqlite3'],
      ['hmos_emu', 'boot', 'geolocation'],
      ['hmos_setup', 'new', 'create-instance'],
      ['hmos_docs', 'find', 'search'],
      // projectPath is a required argument, so the caller has to name any directory at all to reach
      // the action check; the check itself runs before the directory is searched.
      ['hmos_deploy', 'publish', 'clean', { projectPath: process.cwd() }],
    ] as const) {
      const def = mountAll().find((it) => it.name === tool)
      const result = await def.execute({ action: wrong, ...extra }, exec)
      expect(result.ok).toBe(false)
      expect(result.error).toContain(`unknown action ${wrong}`)
      expect(result.error).toContain(expectListed)
    }
  })

  it('no longer offers dircfling, which exited 0 without scrolling anything', async () => {
    process.env.DSH_FAKE_LAYOUT_FIRST = SCROLL_PAGE
    process.env.DSH_FAKE_LAYOUT_LATER = SCROLL_PAGE
    const result = await mountTools().execute({ action: 'dircfling', direction: 'up' }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('unknown action')
    // The answer lists what it does accept, so a caller is not left guessing.
    expect(result.error).toContain('scrollToStart')
  })
})

describe.skipIf(!CAN_SPAWN)('hmos_ui pinch', () => {
  // The two-finger zoom. Its scale is passed through untouched, so the tests are about the argv that
  // reaches the CLI and about the three values refused before it is called at all.
  const pinches = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
    .filter((a) => a[0] === 'ui' && a[1] === 'pinch')

  it('forwards the scale and the point, and echoes what it zoomed about', async () => {
    const result = await mountTools().execute({ action: 'pinch', scale: 2, x: 660, y: 1428 }, exec)
    expect(result.ok).toBe(true)
    expect(result.scale).toBe(2)
    expect(result.centre).toEqual({ x: 660, y: 1428 })
    const sent = pinches()
    expect(sent[sent.length - 1]).toContain('2')
    expect(sent[sent.length - 1]).toContain('660')
  })

  it('leaves the centre to the CLI when no point is given, and says so', async () => {
    const result = await mountTools().execute({ action: 'pinch', scale: 0.5 }, exec)
    expect(result.ok).toBe(true)
    // null means the CLI zooms about the screen centre; the caller should not have to guess.
    expect(result.centre).toBe(null)
    expect(pinches()[pinches().length - 1]).toContain('0.5')
  })

  it('refuses scale 1, an out-of-range scale and a point together with a selector', async () => {
    const emuUi = mountTools()
    const one = await emuUi.execute({ action: 'pinch', scale: 1 }, exec)
    expect(one.ok).toBe(false)
    expect(one.error).toContain('空操作')

    const tooBig = await emuUi.execute({ action: 'pinch', scale: 20 }, exec)
    expect(tooBig.ok).toBe(false)
    expect(tooBig.error).toContain('0.1')

    const both = await emuUi.execute({ action: 'pinch', scale: 2, x: 1, y: 2, selector: 'text=图' }, exec)
    expect(both.ok).toBe(false)
    expect(both.error).toContain('互斥')

    // None of the three reaches the device.
    expect(pinches()).toEqual([])
  })
})

describe.skipIf(!CAN_SPAWN)('hmos_ui gesture speed', () => {
  const speedOf = (cmd) => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
    .filter((a) => a[0] === 'ui' && a[1] === cmd)
    .map((a) => {
      const at = a.indexOf('--speed')
      return at >= 0 ? a[at + 1] : null
    })

  it('forwards an explicit speed for swipe and fling', async () => {
    const emuUi = mountTools()
    await emuUi.execute({ action: 'swipe', x: 1, y: 2, x2: 3, y2: 4, velocity: 250 }, exec)
    await emuUi.execute({ action: 'fling', x: 1, y: 2, x2: 3, y2: 4, velocity: 900 }, exec)
    expect(speedOf('swipe')).toEqual(['250'])
    expect(speedOf('fling')).toEqual(['900'])
  })

  it('gives a drag the speed it needs to move anything, and keeps an explicit one', async () => {
    const emuUi = mountTools()
    await emuUi.execute({ action: 'drag', x: 1, y: 2, x2: 3, y2: 4 }, exec)
    await emuUi.execute({ action: 'drag', x: 1, y: 2, x2: 3, y2: 4, velocity: 900 }, exec)
    expect(speedOf('drag')).toEqual(['400', '900'])
  })

  it('keeps a speed inside the range devecocli accepts instead of failing the gesture', async () => {
    // The CLI exits 1 for anything outside 200-40000, so a caller asking for "slowest" (0 or 100)
    // or "fastest" (99999) got a failed gesture rather than a slow or fast one.
    const emuUi = mountTools()
    await emuUi.execute({ action: 'swipe', x: 1, y: 2, x2: 3, y2: 4, velocity: 30 }, exec)
    await emuUi.execute({ action: 'fling', x: 1, y: 2, x2: 3, y2: 4, velocity: 99999 }, exec)
    await emuUi.execute({ action: 'drag', x: 1, y: 2, x2: 3, y2: 4, velocity: 0 }, exec)
    expect(speedOf('swipe')).toEqual(['200'])
    expect(speedOf('fling')).toEqual(['40000'])
    expect(speedOf('drag')).toEqual(['200'])
  })

  it('rounds fractional coordinates, which devecocli refuses outright', async () => {
    const emuUi = mountTools()
    // A node centre is (x1+x2)/2, so .5 coordinates are the norm rather than the exception.
    const press = await emuUi.execute({ action: 'click', x: 10.4, y: 20.6 }, exec)
    await emuUi.execute({ action: 'swipe', x: 1.4, y: 2.6, x2: 3.5, y2: 4.4 }, exec)
    const argv = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(argv.find((a) => a[1] === 'click').slice(2, 4)).toEqual(['10', '21'])
    expect(argv.find((a) => a[1] === 'swipe').slice(2, 6)).toEqual(['1', '3', '4', '4'])
    expect([press.x, press.y]).toEqual([10, 21])
  })

  // `ok:true` beside `error:""` reads as a contradiction, and `swipe` was the last gesture still
  // answering that way after drag and fling were fixed.
  it('answers a successful swipe without an error field', async () => {
    const result = await mountTools().execute({ action: 'swipe', x: 1, y: 2, x2: 3, y2: 4 }, exec)
    expect(result.ok).toBe(true)
    expect('error' in result).toBe(false)
  })
})

// `press_key` takes only numbers: `press_key ctrl a` fails with `Unknown key: ctrl`, and the help
// text points at a `keycode-map` command this CLI does not ship. The tool therefore translates the
// names itself, and refuses a typo here instead of forwarding it.

describe.skipIf(!CAN_SPAWN)('hmos_ui keys and clearing', () => {
  const keyArgv = () => readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line))
    .filter((a) => a[0] === 'ui' && a[1] === 'press_key')

  it('sends the KeyCode a name stands for, and passes digits through', async () => {
    // One mount for all three calls: beforeEach gives each test one log, and the tool appends to it.
    const emuUi = mountTools()
    await emuUi.execute({ action: 'pressKey', key: 'escape' }, exec)
    await emuUi.execute({ action: 'pressKey', key: 'ctrl a' }, exec)
    await emuUi.execute({ action: 'pressKey', key: '2070' }, exec)
    // Only the codes: everything else on the line is --device and its value.
    const codes = keyArgv().map((a) => a.filter((part) => /^\d+$/.test(part)))
    expect(codes).toEqual([['2070'], ['2072', '2017'], ['2070']])
  })

  it('refuses a key it cannot resolve, before spawning anything', async () => {
    const result = await mountTools().execute({ action: 'pressKey', key: 'ctrll' }, exec)
    expect(result.ok).toBe(false)
    // The answer lists the names that do work, since the CLI's own message points at a dead command.
    expect(result.error).toContain('escape')
    expect(result.error).toContain('KeyCode')
    expect(keyArgv()).toEqual([])
  })

  it('refuses more than three keys, which the CLI cannot take', async () => {
    const result = await mountTools().execute({ action: 'pressKey', key: 'ctrl shift alt a' }, exec)
    expect(result.ok).toBe(false)
    expect(keyArgv()).toEqual([])
  })

  it('clears the focused field, and passes a selector only when one is given', async () => {
    const emuUi = mountTools()
    await emuUi.execute({ action: 'clearText' }, exec)
    await emuUi.execute({ action: 'clearText', selector: 'type=TextInput' }, exec)
    const sent = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line))
      .filter((a) => a[0] === 'ui' && a[1] === 'cleartext')
    expect(sent[0]).not.toContain('--selector')
    expect(sent[1]).toContain('--selector')
  })
})

// `stoppedAt` was reported for every failing step, so a `continue` batch — which runs all of
// them — answered `stoppedAt: 40` for a 41-step batch in which nothing was stopped. The field now
// means what it says, and the mode that does not stop reports the failing indices instead.

describe.skipIf(!CAN_SPAWN)('hmos_ui clip', () => {
  /** A fake capture: a real 8x6 RGBA PNG written where devecocli would write it. */
  const CAPTURE = (() => {
    const px = Buffer.alloc(8 * 6 * 4)
    for (let i = 0; i < px.length; i += 4) { px[i] = 10; px[i + 1] = 20; px[i + 2] = 30; px[i + 3] = 255 }
    return encodePng({ width: 8, height: 6, channels: 4, pixels: px })
  })()

  it('writes the crop to disk, so the attached image is the region', async () => {
    process.env.DSH_FAKE_PNG_B64 = CAPTURE.toString('base64')
    const emuUi = mountTools()
    const args = { action: 'screenshot', root: dir, read: true, clip: { x: 2, y: 1, w: 3, h: 4 } }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(true)
    expect(value.clip).toEqual({ x: 2, y: 1, w: 3, h: 4 })
    const onDisk = decodePng(readFileSync(value.path))
    expect([onDisk.width, onDisk.height]).toEqual([3, 4])
    expect(savedImages).toHaveLength(1)
    expect(emuUi.output.render(args, value).map((b) => b.type)).toEqual(['text', 'image'])
  })

  it('reports a clamped rectangle instead of silently returning a different picture', async () => {
    process.env.DSH_FAKE_PNG_B64 = CAPTURE.toString('base64')
    const emuUi = mountTools()
    const value = await emuUi.execute({ action: 'screenshot', root: dir, read: true, clip: { x: 6, y: 5, w: 10, h: 10 } }, exec)
    expect(value.clip).toEqual({ x: 6, y: 5, w: 2, h: 1, clamped: true, requested: { x: 6, y: 5, w: 10, h: 10 } })
  })

  it('refuses clip together with baseline, and an incomplete rect', async () => {
    const emuUi = mountTools()
    const both = await emuUi.execute({ action: 'screenshot', root: dir, clip: { x: 1, y: 1, w: 2, h: 2 }, baseline: 'last' }, exec)
    expect(both.ok).toBe(false)
    expect(both.error).toContain('互斥')
    const partial = await emuUi.execute({ action: 'screenshot', root: dir, clip: { x: 1, y: 1 } }, exec)
    expect(partial.ok).toBe(false)
    expect(partial.error).toContain('x, y, w, h')
  })

  // a crop was registered as `last`, and comparing against it answered "everything
  // changed" — the size guard turning "different dimensions" into `diffRatio: 1`.
  it('refuses to use a cropped capture as the whole-screen baseline', async () => {
    process.env.DSH_FAKE_PNG_B64 = CAPTURE.toString('base64')
    const emuUi = mountTools()
    const first = await emuUi.execute({ action: 'screenshot', root: dir, clip: { x: 0, y: 0, w: 4, h: 2 } }, exec)
    expect(first.ok).toBe(true)
    const compared = await emuUi.execute({ action: 'screenshot', root: dir, baseline: 'last' }, exec)
    expect(compared.ok).toBe(false)
    expect(compared.error).toContain('裁剪图')
    expect(compared.diffRatio).toBeUndefined()
    // The refused comparison already took a capture; naming it beats leaving 2.4 MB orphaned (found
    // in the 2026-09-19 verification: an unreferenced `hmos-shot-…` file).
    expect(compared.diffPath).toContain('screenshots')
    expect(existsSync(compared.diffPath)).toBe(true)
  })

  it('names the capture a refusal took, for every refusal path', async () => {
    process.env.DSH_FAKE_PNG_B64 = CAPTURE.toString('base64')
    const emuUi = mountTools()
    // No baseline yet.
    const none = await emuUi.execute({ action: 'screenshot', root: dir, baseline: 'last' }, exec)
    expect(none.ok).toBe(false)
    expect(existsSync(none.diffPath)).toBe(true)
    // A baseline path that does not exist.
    const missing = await emuUi.execute({ action: 'screenshot', root: dir, baseline: join(dir, 'nope.png') }, exec)
    expect(missing.ok).toBe(false)
    expect(existsSync(missing.diffPath)).toBe(true)
  })

})

// an unreadable module list must not reject an explicit
// `module` with "模块 X 不属于该工程(可选:无)" — that is a confident answer we cannot support.

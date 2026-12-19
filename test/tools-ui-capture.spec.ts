/**
 * Tool-call behavior driven end to end through `execute()` with a stand-in devecocli
 * (`fake-devecocli.js`); shared fixtures live in `tools-helpers.ts`.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { CAN_SPAWN, dir, savedImages, mountTools, exec, textOf, installToolsHooks } from './tools-helpers.js'

installToolsHooks()

describe.skipIf(!CAN_SPAWN)('hmos_ui screenshot read', () => {
  it('attaches the capture to the same call as a durable image block', async () => {
    const emuUi = mountTools()
    const args = { action: 'screenshot', root: dir, read: true }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(true)
    expect(value.image).toMatchObject({ attachmentId: 'sha256:fake', mediaType: 'image/png', width: 1320, height: 2856 })
    // The bytes of the file that was just written are what the store received.
    expect(savedImages).toHaveLength(1)
    expect(savedImages[0].mediaType).toBe('image/png')

    // The block shape the harness projects: `attachment`, not the `{data, mimeType}` wire form.
    const blocks = emuUi.output.render(args, value)
    expect(blocks[0].type).toBe('text')
    expect(JSON.parse(textOf(blocks)).path).toBe(value.path)
    expect(blocks[1]).toEqual({ type: 'image', attachment: value.image })
  })

  it('degrades to the path alone when no image store is mounted', async () => {
    const emuUi = mountTools({ attachments: false })
    const args = { action: 'screenshot', root: dir, read: true }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(true)
    expect(value.image).toBeUndefined()
    expect(value.imageUnavailable).toContain('路径')
    expect(emuUi.output.render(args, value).map((b) => b.type)).toEqual(['text'])
  })

  it('does not attach anything unless read is asked for', async () => {
    const emuUi = mountTools()
    const args = { action: 'screenshot', root: dir }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(true)
    expect(value.image).toBeUndefined()
    expect(savedImages).toEqual([])
    expect(emuUi.output.render(args, value).map((b) => b.type)).toEqual(['text'])
  })

  // inside `steps` the image lives under `last`, and the renderer only looked at the top
  // level — the attachment was stored and then dropped, so a batch could never show a screen.
  it('keeps an image requested inside steps', async () => {
    const emuUi = mountTools()
    const args = { action: 'steps', steps: [{ action: 'layout' }, { action: 'screenshot', root: dir, read: true }] }
    const value = await emuUi.execute(args, exec)
    expect(value.last.image).toMatchObject({ attachmentId: 'sha256:fake' })
    const blocks = emuUi.output.render(args, value)
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image'])
    expect(blocks[1].attachment.attachmentId).toBe('sha256:fake')
  })

})

// "what is on screen right now" was always two calls — a tree you can act on and, when the
// tree cannot answer (blank page, layout bug), a picture.

describe.skipIf(!CAN_SPAWN)('hmos_ui observe', () => {
  it('adds the picture when read is asked for, in the same call', async () => {
    const emuUi = mountTools()
    const args = { action: 'observe', read: true, root: dir }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(true)
    expect(value.tree).toContain('Page title')
    expect(value.path).toContain('screenshots')
    const blocks = emuUi.output.render(args, value)
    expect(blocks.map((b) => b.type)).toEqual(['text', 'image'])
  })
})

// a tap was checked by guessing 600 ms and then dumping; the caller's next round was the
// `waitFor` it already knew it wanted.

describe.skipIf(!CAN_SPAWN)('observe with logs', () => {
  it('brings the log along when asked for', async () => {
    process.env.DSH_FAKE_LOG = '09-19 10:00:00.000  1000  1000 I A00000/TAG: hello'
    const emuUi = mountTools()
    const result = await emuUi.execute({ action: 'observe', log: { keyword: 'TAG' } }, exec)
    expect(result.ok).toBe(true)
    expect(result.tree).toContain('Page title')
    expect(result.log.count).toBe(1)
    expect(result.log.lines[0]).toMatchObject({ level: 'I', tag: 'TAG', message: 'hello' })
  })

})

// A delivered capture is not deleted by itself: only `keep:false` removes it.

describe.skipIf(!CAN_SPAWN)('hmos_ui screenshot keep', () => {
  const shotDir = () => join(dir, 'screenshots')
  const shots = () => (existsSync(shotDir()) ? readdirSync(shotDir()).length : 0)

  it('deletes a plain capture again once it has been delivered', async () => {
    const emuUi = mountTools()
    const args = { action: 'screenshot', root: dir, read: true, keep: false }
    const value = await emuUi.execute(args, exec)
    expect(value.ok).toBe(true)
    expect(value.discarded).toBe(true)
    expect(value.path).toBeUndefined()
    expect(value.image).toMatchObject({ attachmentId: 'sha256:fake' })
    expect(shots()).toBe(0)
  })

  it('keeps the file by default, and keeps it when the image could not be attached', async () => {
    const emuUi = mountTools()
    const kept = await emuUi.execute({ action: 'screenshot', root: dir }, exec)
    expect(kept.path).toBeTruthy()
    expect(shots()).toBe(1)

    const noStore = mountTools({ attachments: false })
    const value = await noStore.execute({ action: 'screenshot', root: dir, read: true, keep: false }, exec)
    expect(value.path).toBeTruthy()
    expect(value.imageUnavailable).toBeTruthy()
    expect(value.keepFailed).toBeTruthy()
    expect(shots()).toBe(2)
  })
})

// Hand-taken shots must never be auto-deleted. The tool takes far more captures than the
// failure paths do, so it needs a cap of its own — and that cap is only defensible because the file
// name records who wrote it: `tool-*` is the tool's, `hmos-shot-*` is the panel's, i.e. the user's.

describe.skipIf(!CAN_SPAWN)('hmos_ui screenshot ownership', () => {
  it('names its captures tool-*, and never the panel\'s hmos-shot-*', async () => {
    const emuUi = mountTools()
    const value = await emuUi.execute({ action: 'screenshot', root: dir }, exec)
    expect(value.ok).toBe(true)
    expect(basename(value.path).startsWith('tool-')).toBe(true)
    // `observe {read:true}` composes the same action, so it must be owned the same way.
    const seen = await emuUi.execute({ action: 'observe', read: true, root: dir }, exec)
    expect(basename(seen.path).startsWith('tool-')).toBe(true)
  })
})

// a relative `projectPath` resolves against the session workspace, never the host process cwd
// (wherever `dsh web` started): resolving it there points nowhere and surfaces as a message about

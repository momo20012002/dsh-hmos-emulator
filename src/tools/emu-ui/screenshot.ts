import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { cropPng, decodePng, diffPng, encodePng } from '../../png.js'
import { relativeTo } from '../../workspace.js'
import { attachmentRefForImage } from '../../shots.js'
import { asBool, UiRuntime } from './shared.js'

/** 截图与基线比对：screenshot（裁剪、keep、read、baseline）。 */

export async function handleScreenshot(rt: UiRuntime, a: any): Promise<any> {
  const asked = typeof a?.root === 'string' && a.root.trim() ? a.root.trim() : rt.shotRoot
  const wanted = typeof a?.baseline === 'string' ? a.baseline.trim() : ''
  const read = asBool(a?.read)
  // devecocli cannot crop, so a region capture is cut here. Doing it before the
  // attachment is what makes the preview ~1:1 — the whole point of the option.
  const clipWanted = a?.clip && typeof a.clip === 'object' ? a.clip : null
  if (clipWanted && wanted) {
    return { ok: false, device: rt.device, error: 'clip 与 baseline 互斥:基线比对的是一整屏,裁剪会让"变没变"的坐标语义变模糊。' }
  }
  if (clipWanted && ![clipWanted.x, clipWanted.y, clipWanted.w, clipWanted.h].every((n) => Number.isFinite(n))) {
    return { ok: false, device: rt.device, error: 'clip 需要 {x, y, w, h}(设备像素,与 layout 的 [x1,y1,x2,y2] 同一坐标系)。' }
  }
  // `screenshots/` grew without bound because every `read:true` capture stayed
  // on disk after it had been delivered. `keep:false` deletes it again — the picture is in the
  // conversation, and a baseline comparison is the one case that still needs the file.
  const discard = a?.keep === false && !wanted && read
  // `origin` marks this file as one the tool wrote, so it may be pruned later; the panel
  // never sends it and its files therefore keep the never-pruned `hmos-shot-*` name.
  const value = await rt.api.screenshot({ device: rt.device, root: asked, origin: 'tool' })
  const rel = relativeTo(asked, value.path)
  let clipped = null
  if (clipWanted) {
    try {
      const region = cropPng(decodePng(readFileSync(value.path)), { x: clipWanted.x, y: clipWanted.y, w: clipWanted.w, h: clipWanted.h })
      writeFileSync(value.path, encodePng(region.image))
      clipped = {
        ...region.rect,
        ...(region.clamped ? { clamped: true, requested: { x: clipWanted.x, y: clipWanted.y, w: clipWanted.w, h: clipWanted.h } } : {}),
      }
    } catch (error) {
      return { ok: false, device: rt.device, path: value.path, error: `裁剪失败:${error instanceof Error ? error.message : String(error)}` }
    }
  }
  if (!wanted) {
    // No baseline asked for: this shot is what a later call compares against.
    if (!discard) {
      rt.lastShot.set(rt.device, {
        path: value.path,
        ...(clipped ? { clip: { x: clipped.x, y: clipped.y, w: clipped.w, h: clipped.h } } : {}),
      })
    }
    // Absolute path for `read_image`, workspace-relative one for talking about it.
    const image = read ? await attachmentRefForImage(rt.ctx, value.path) : undefined
    let gone = false
    // deleting without having delivered the picture leaves the caller with nothing.
    if (discard && image) {
      try { unlinkSync(value.path); gone = true } catch { /* a leftover file is harmless */ }
    }
    return {
      ok: true, ...(gone ? {} : { path: value.path }), ...(gone || rel === value.path ? {} : { rel }), device: value.device,
      ...(clipped ? { clip: clipped } : {}),
      ...(gone ? { discarded: true } : {}),
      ...(image ? { image } : {}),
      ...(read && !image ? { imageUnavailable: '附件服务不可用或该图超出部署限制,只回了路径' } : {}),
      ...(a?.keep === false && read && !gone ? { keepFailed: '图已留在盘上(附件没能生成,删了就没图可看)。' } : {}),
    }
  }
  const previous = wanted === 'last' ? rt.lastShot.get(rt.device) : undefined
  const baselinePath = wanted === 'last' ? previous?.path ?? '' : wanted
  /**
   * A refused comparison still has a real capture on disk, and it is the picture the caller
   * most wants next ("your baseline is a crop — so show me the screen"). Naming it costs
   * nothing and turns 2.4 MB of orphaned file into a usable path, exactly as the success
   * path does; without it the file was left behind unmentioned (found in the 2026-09-19
   * verification: an unreferenced capture). It is a `tool-*` file, so a
   * refused comparison can no longer be the thing that slowly fills the directory.
   */
  const capture = { diffPath: value.path, ...(rel !== value.path ? { rel } : {}) }
  if (!baselinePath) return { ok: false, device: rt.device, error: '还没有基线:先不带 baseline 调一次 screenshot,或直接传 PNG 路径。', ...capture }
  // A crop is not a whole-screen baseline: comparing the two gave `diffRatio: 1` (the size
  // guard read "different dimensions" as "everything changed"), which looks like a real
  // answer. Say what happened instead.
  if (previous?.clip) {
    const { x, y, w, h } = previous.clip
    return {
      ok: false, device: rt.device,
      error: `上一次截图是裁剪图(${x},${y},${w},${h}),不能当整屏基线;请先用不带 clip 的 screenshot 建立整屏基线,或直接传整屏 PNG 路径。`,
      ...capture,
    }
  }
  if (!existsSync(baselinePath)) return { ok: false, device: rt.device, error: `基线文件不存在:${baselinePath}`, ...capture }
  const before = readFileSync(baselinePath)
  const after = readFileSync(value.path)
  // Unchanged screens are byte-identical, so the common case costs no decode at all.
  if (before.equals(after)) {
    // Nothing moved: drop the capture instead of keeping a second copy of the same screen.
    try { unlinkSync(value.path) } catch { /* a leftover duplicate is harmless */ }
    return { ok: true, device: rt.device, same: true, diffRatio: 0 }
  }
  let verdict
  try {
    verdict = diffPng(decodePng(before), decodePng(after))
  } catch (error) {
    return { ok: false, device: rt.device, error: `无法比对基线:${error instanceof Error ? error.message : String(error)}`, diffPath: value.path }
  }
  if (verdict.same) {
    try { unlinkSync(value.path) } catch { /* ignore */ }
    return { ok: true, device: rt.device, same: true, diffRatio: 0 }
  }
  // It moved, so the new capture is worth looking at — the same `read` flag covers it.
  const movedImage = read ? await attachmentRefForImage(rt.ctx, value.path) : undefined
  return {
    ok: true, device: rt.device, same: false, diffRatio: verdict.diffRatio, changedPixels: verdict.changedPixels,
    // `diffRatio` without its denominator is hard to sanity-check; hand the total over too.
    totalPixels: verdict.totalPixels,
    diffPath: value.path, ...(rel !== value.path ? { rel } : {}),
    ...(movedImage ? { image: movedImage } : {}),
    ...(read && !movedImage ? { imageUnavailable: '附件服务不可用或该图超出部署限制,只回了路径' } : {}),
  }
}

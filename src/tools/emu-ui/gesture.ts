import { tailText } from '../../text.js'
import { stripCliNotices } from '../../parsers/devecocli.js'
import { diffLines } from '../../text.js'
import { DRAG_SPEED, PINCH_SCALE_MAX, PINCH_SCALE_MIN, scrollFlingPoints, scrollSpeed, UiRuntime } from './shared.js'

/** 手势动作：swipe、pinch、drag/fling、scrollToStart/scrollToEnd。 */

export async function handleSwipe(rt: UiRuntime, a: any): Promise<any> {
  if (![a?.x, a?.y, a?.x2, a?.y2].every((n) => Number.isFinite(n))) return { ok: false, device: rt.device, error: 'swipe 给 x/y/x2/y2(起点与终点)' }
  const argv = ['ui', 'swipe', rt.px(a.x), rt.px(a.y), rt.px(a.x2), rt.px(a.y2), '--device', rt.device]
  // devecocli's swipe takes a speed like drag/fling does; without it a slow, threshold-y
  // swipe cannot be reproduced at all.
  const swipeSpeed = scrollSpeed(a?.velocity)
  if (swipeSpeed !== null) argv.push('--speed', String(swipeSpeed))
  const r = await rt.run(argv, 20000)
  // Success carries no `error` field at all: `ok:true` next to `error:""` reads as a contradiction.
  return { ok: r.code === 0, device: rt.device, ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 4) }) }
}

export async function handlePinch(rt: UiRuntime, a: any): Promise<any> {
  // Two fingers, which no single-point gesture can express: a photo viewer, a map or a canvas
  // only zooms on a pinch. The scale is passed to the CLI as given — it is the one number the
  // caller controls and rewriting it (clamping into range, flipping sign) would answer a
  // different gesture than the one asked for, so an out-of-range value is refused here with
  // the CLI's own bounds instead.
  const scale = a?.scale
  if (!Number.isFinite(scale)) return { ok: false, device: rt.device, error: 'pinch 需要 scale:0.1-10,不能为 1;大于 1 放大,小于 1 缩小。' }
  if (scale === 1) return { ok: false, device: rt.device, error: 'pinch 的 scale 不能为 1:那是空操作。放大用 2,缩小用 0.5。' }
  if (scale < PINCH_SCALE_MIN || scale > PINCH_SCALE_MAX) {
    return { ok: false, device: rt.device, error: `pinch 的 scale 必须在 ${PINCH_SCALE_MIN}-${PINCH_SCALE_MAX} 之间(不能为 1),收到 ${scale}。` }
  }
  const hasPoint = Number.isFinite(a?.x) && Number.isFinite(a?.y)
  const selector = typeof a?.selector === 'string' ? a.selector.trim() : ''
  if (hasPoint && selector) return { ok: false, device: rt.device, error: 'pinch 的 x/y 与 selector 互斥:给坐标就按坐标缩,给 selector 就缩那个控件。' }
  const argv = ['ui', 'pinch', String(scale), '--device', rt.device]
  // The CLI takes the point positionally or by --selector, so exactly one of them is appended;
  // with neither it zooms about the screen centre and says so in its own output.
  if (hasPoint) argv.push(rt.px(a.x), rt.px(a.y))
  else if (selector) argv.push('--selector', selector)
  const r = await rt.run(argv, 20000)
  return {
    ok: r.code === 0, device: rt.device, scale,
    // `centre` is echoed because the caller often cannot tell from the page whether the pinch
    // landed where it meant: null means the CLI used the screen centre.
    centre: hasPoint ? { x: Math.round(a.x), y: Math.round(a.y) } : selector ? { selector } : null,
    ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 4) }),
  }
}

export async function handleDragFling(rt: UiRuntime, a: any): Promise<any> {
  const action = String(a?.action || '')
  const dirGiven = typeof a?.direction === 'string' ? a.direction.trim() : ''
  if (![a?.x, a?.y, a?.x2, a?.y2].every((n) => Number.isFinite(n))) {
    // `fling` with a direction and no coordinates scrolls the screen's own Scroll area: its
    // bounds are in the dump the caller already has, so deriving the two points is the
    // tool's job rather than a calculation on every call. `drag` still needs explicit
    // points, and a fling that names neither is a mistake worth naming.
    if (action !== 'fling' || !dirGiven) {
      return {
        ok: false,
        error: action === 'fling'
          ? 'fling 给 x/y/x2/y2,或只给 direction(up|down|left|right)滚当前 Scroll 区'
          : 'drag 给 x/y/x2/y2(起点与终点),拖不动就换 fling',
      }
    }
    const dump = await rt.dumpLayout(false, rt.depthOf(a), a)
    if (!dump.ok) return { ok: false, device: rt.device, error: dump.error }
    const points = scrollFlingPoints(dump.lines, dirGiven)
    if (!points) {
      // Deriving the two points needs a node whose row says `scroll`, which an app drawing
      // its own list does not have. Guessing a spot on the page is how the gesture lands on
      // a fixed bar and moves nothing, so the answer names the two facts that do not need a
      // guess: the screen it would have thrown on, and what to throw on instead.
      const screen = dump.lines.find((line) => line.bounds && !line.type)
      const [x1, y1, x2, y2] = screen?.bounds ?? [0, 0, 0, 0]
      const midX = Math.round((x1 + x2) / 2)
      const midY = Math.round((y1 + y2) / 2)
      const quarterY = Math.round((y2 - y1) / 4)
      const path = `x=${midX},y=${dirGiven === 'up' ? midY + quarterY : dirGiven === 'down' ? midY - quarterY : midY}` +
        `;x2=${midX},y2=${dirGiven === 'up' ? midY - quarterY : dirGiven === 'down' ? midY + quarterY : midY}`
      return {
        ok: false, device: rt.device,
        error: `没找到可滚动的 Scroll 区(direction=${dirGiven}):这页的列表是自己画的,节点里没有 scroll 标记,只能给坐标。`
          + (screen
            ? `整屏是 [${x1},${y1},${x2},${y2}],按这个 fling 会落在页面正中:${path}。列表是内部一小块时,把 y 换成那块的上沿与下沿。`
            : `先 layout 拿到容器坐标,再按「起点在列表内、终点朝${dirGiven}」传 x/y/x2/y2。`),
      }
    }
    const argv0 = ['ui', 'fling', rt.px(points.x), rt.px(points.y), rt.px(points.x2), rt.px(points.y2), '--device', rt.device]
    const derivedSpeed = scrollSpeed(a?.velocity)
    if (derivedSpeed !== null) argv0.push('--speed', String(derivedSpeed))
    const before = dump.lines.map((l) => l.raw.trim())
    const scrolled = await rt.run(argv0, 20000)
    const base = { device: rt.device, x: points.x, y: points.y, x2: points.x2, y2: points.y2 }
    if (scrolled.code !== 0) return { ok: false, ...base, error: tailText(stripCliNotices(scrolled.output), 4) }
    // The exit code says the gesture was synthesized, not that the view moved — the same
    // gap `scrollToStart` had. One more dump turns it into an answer the caller can act on
    // instead of a tick it has to verify itself.
    const after = await rt.dumpLayout(false, rt.depthOf(a), a)
    if (!after.ok) return { ok: true, ...base }
    const moved = diffLines(before, after.lines.map((l) => l.raw.trim())) !== 'changed:0'
    return moved ? { ok: true, ...base, scrolled: true } : { ok: true, ...base, scrolled: false }
  }
  const argv = ['ui', action, rt.px(a.x), rt.px(a.y), rt.px(a.x2), rt.px(a.y2), '--device', rt.device]
  // devecocli synthesizes the gesture from the speed: a speedless drag moves nothing and
  // still reports success, so a drag that did not ask for one gets a working default.
  const asked = scrollSpeed(a?.velocity)
  const speed = asked !== null ? asked : (action === 'drag' ? DRAG_SPEED : null)
  if (speed !== null) argv.push('--speed', String(speed))
  const r = await rt.run(argv, 20000)
  return {
    ...(r.code === 0 ? { ok: true, device: rt.device } : { ok: false, device: rt.device, error: tailText(stripCliNotices(r.output), 4) }),
    // devecocli's drag moves in one step, so an app that listens to onTouch move events
    // sees nothing and the page looks stuck; a fling sends the move sequence it expects.
    ...(action === 'drag' && r.code === 0 ? { hint: '页面没动就改用 fling:drag 不产生连续 Move 事件。' } : {}),
  }
}

export async function handleScrollTo(rt: UiRuntime, a: any): Promise<any> {
  const action = String(a?.action || '')
  // Straight to the top or bottom of a scrollable container — the two moving-the-view jobs
  // that have a plain name. (`dircfling` used to be offered here and is gone: measured on
  // emulator API 24 with devecocli 1.3.12, it prints a tick and exits 0 without moving
  // anything, on a page where `fling` does scroll. Re-check before trusting either way.)
  //
  // These two verbs only do something when the page scrolls with a native Scroll/Refresh
  // container. On a self-drawn scrolling surface they still print a tick and exit 0 without
  // moving; the dump comparison below is what turns that into `scrolled:false` instead of a
  // false success, and the answer names the way out (`fling` with coordinates).
  const verb = action === 'scrollToStart' ? 'scrolltostart' : 'scrolltoend'
  const before = await rt.dumpLayout(false, rt.depthOf(a), a)
  if (!before.ok) return { ok: false, device: rt.device, error: before.error }
  const argv = ['ui', verb, '--device', rt.device]
  const selector = typeof a?.selector === 'string' ? a.selector.trim() : ''
  if (selector) argv.push('--selector', selector)
  if (Number.isFinite(a?.velocity)) argv.push('--speed', String(scrollSpeed(a.velocity)))
  const r = await rt.run(argv, Number.isFinite(a?.timeoutMs) ? Math.max(1000, Math.min(60000, a.timeoutMs)) : 60000)
  if (r.code !== 0) return { ok: false, device: rt.device, error: tailText(stripCliNotices(r.output), 4) }
  // Same honesty rule as everywhere else: the exit code says the command ran, not that the
  // view moved, so the page is compared and `scrolled:false` is reported when it did not.
  const after = await rt.dumpLayout(false, rt.depthOf(a), a)
  if (!after.ok) return { ok: false, device: rt.device, error: after.error }
  const moved = diffLines(before.lines.map((l) => l.raw.trim()), after.lines.map((l) => l.raw.trim())) !== 'changed:0'
  if (moved) return { ok: true, device: rt.device, scrolled: true }
  // A page with no scroll container cannot move at all, and saying "maybe you are already
  // at the end" would send a caller looking for content that is not there. The dump that
  // was just taken answers which case this is, so it does.
  const scrollable = before.lines.some((line) => /^(?:Refresh|Scroll|List|Grid|WaterFlow|Swiper)\b/.test(line.type ?? ''))
  return scrollable
    ? { ok: true, device: rt.device, scrolled: false, note: '命令执行成功,页面没有变化:大概率已经在这一端;要继续找内容请用 find 或 fling。' }
    : { ok: true, device: rt.device, scrolled: false, note: '这一页没有可滚动的容器,所以不会动:列表内容请用 fling 传坐标,或直接 find 目标。' }
}

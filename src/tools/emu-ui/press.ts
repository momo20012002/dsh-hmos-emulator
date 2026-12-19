import { tailText } from '../../text.js'
import { stripCliNotices } from '../../parsers/devecocli.js'
import { ancestorLabels, candidateList, labelMatches, pageTitle, pointOf, selectLayoutLines, tapTarget } from '../../parsers/layout.js'
import { shotFields } from '../../shots.js'
import { asBool, describeAt, keyCodesOf, UiRuntime } from './shared.js'

/** 点击与输入动作：click/longPress/doubleTap、text、clearText、pressKey。 */

export async function handlePress(rt: UiRuntime, a: any): Promise<any> {
  const action = String(a?.action || '')
  // All three are "point at a node and press it": only the devecocli verb differs.
  const verb = action === 'click' ? 'click' : action === 'longPress' ? 'longclick' : 'doubleclick'
  let point = null
  let usedId = null
  let ancestors: string[] = []
  let page = ''
  let matchCount = 0
  let pickedIndex = 0
  let candidates = null
  let inexact = false
  if (Number.isFinite(a?.x) && Number.isFinite(a?.y)) {
    point = { x: a.x, y: a.y }
  } else if (Number.isFinite(a?.id)) {
    // Ids are positions in one dump, and devecocli never prints a node id of its own, so an
    // id from a dump the caller has since replaced can name a different node on the same
    // screen — pressing that is how a wrong button gets tapped with no error. The version is
    // required rather than optional: a warning that arrives after the tap has already been
    // delivered cannot undo it, and a caller in a hurry is exactly the one that would skip
    // the token. Refusing an unproven id keeps the default path safe.
    const stored = rt.lastLayout.get(rt.device)
    if (!stored) return { ok: false, device: rt.device, error: '尚无 layout 记录:id 来自最近一次 layout,请先调用 layout' }
    const gen = rt.layoutGen.get(rt.device) ?? 0
    if (!Number.isFinite(a?.layoutVersion)) {
      return {
        ok: false, device: rt.device, layoutVersion: gen,
        error: `按 id 点击必须带 layoutVersion(那次 layout 返回的当前值 ${gen}):不带就无法确认这个 id 还指向你看的那个控件,点错会改到用户数据。请带上 layoutVersion:${gen} 或重新 layout 后再点。`,
      }
    }
    if (Number(a.layoutVersion) !== gen) {
      // A stale token is refused, never retried on the caller's behalf: the page moved, so the
      // id may now sit on another control, and pressing "whatever is there now" is exactly
      // the wrong tap this guard exists to stop. What the tool can do without guessing is
      // say what the caller meant and what sits there now, so one reply is enough to decide.
      // The name comes from the generation the caller's token names, not from the latest one:
      // "what I meant to press" is a fact about that dump, and only it still has it.
      const meant = rt.lastLayoutNames.get(rt.device)?.get(Number(a.layoutVersion))?.get(Number(a.id)) ?? ''
      const fresh = await rt.dumpLayout(false, rt.depthOf(a), a)
      const now = fresh.ok ? describeAt(fresh.lines, Number(a.id)) : ''
      return {
        ok: false, device: rt.device, layoutVersion: rt.layoutGen.get(rt.device) ?? 0, refused: 'stale-layoutVersion',
        ...(meant ? { meantToPress: meant } : {}),
        ...(now ? { nowAtSameId: now } : {}),
        error: `layoutVersion ${a.layoutVersion} 已过期(当前 ${rt.layoutGen.get(rt.device) ?? 0}):页面已经变了,这个 id 现在可能指着别的控件,所以没有点。`
          + (meant ? `你当时要按的是「${meant}」` : '')
          + (now ? `,现在同一 id 是「${now}」` : '')
          + `。确认无误后再点:用 layout 拿新的 layoutVersion,或直接用 label「${meant || '目标文字'}」。`,
      }
    }
    const found = pointOf(stored, Number(a.id))
    if (!found) return { ok: false, device: rt.device, error: `id ${a.id} 不在最近一次 layout 里(或该节点没有坐标):重新 layout 后再点,或直接用 label` }
    // A tap on an inert node succeeds as a command and changes nothing, which reads as
    // "the button did nothing" rather than "that was not a button". Say it before tapping.
    const node = stored[Number(a.id)]
    if (node && !node.clickable && !node.longClickable && !node.scrollable) {
      const up = tapTarget(stored, Number(a.id))
      return {
        ok: false, device: rt.device, layoutVersion: gen, refused: 'not-clickable',
        ...(up !== node ? { clickableAncestor: up.raw.trim() } : {}),
        error: `id ${a.id} 是「${node.text || node.type}」,节点本身不可点(layout 里没有 clickable),点了也不会有反应。`
          + (up !== node ? `它外面可点的是 ${up.raw.trim()},可按 label 点那个。` : ''),
      }
    }
    point = found
    usedId = Number(a.id)
    ancestors = ancestorLabels(stored, usedId)
    page = pageTitle(stored)
  } else if (typeof a?.label === 'string' && a.label.trim()) {
    // Resolve a label to its center in one call: avoids a layout round-trip before click.
    const dump = await rt.dumpLayout(false, rt.depthOf(a), a)
    if (!dump.ok) return { ok: false, device: rt.device, error: dump.error }
    const matches = labelMatches(dump.lines, a.label)
    if (!matches.length) {
      // A label that resolves to nothing is usually an overlay or a half-drawn page, which
      // is exactly the case where a picture answers what the tree cannot.
      const shot = await shotFields(rt.api, rt.device, rt.shotRoot, 'click', rt.ctx, asBool(a?.read))
      return { ok: false, device: rt.device, error: `节点树里没有「${a.label}」:多半在遮罩下面或页面还没画完,看截图;始终找不到就 layout 看实际文字。`, page: pageTitle(dump.lines) || null, ...shot }
    }
    const want = Number.isFinite(a?.labelIndex) ? Math.max(0, Math.floor(a.labelIndex)) : null
    matchCount = matches.length
    // A press cannot be undone, so anything short of one unmistakable control goes back to
    // the caller with the candidates instead of being decided here: picking the first of
    // several controls and mentioning it afterwards still pressed the wrong one, and a
    // guess about "my 我的 means this row" has no business being made by the tool.
    const sure = matches.length === 1 && matches[0].exact
    if (want === null && !sure) {
      return {
        ok: false, device: rt.device, layoutVersion: rt.layoutGen.get(rt.device) ?? 0, refused: 'ambiguous-label',
        matchCount, candidates: candidateList(dump.lines, matches),
        error: (matches.length > 1
          ? `「${a.label}」匹配 ${matchCount} 个控件,没有点:candidates[].bounds 是各自位置,at 是它所属的卡片标题。`
          : `节点树里没有文字正好是「${a.label}」的控件,只有包含它的:candidates[0].label 才是那个控件的文字。`)
          + `确认后带 labelIndex(或 label + labelIndex)再点,candidates[].index 就是它。`,
      }
    }
    const picked = want ?? 0
    if (picked >= matchCount) {
      return { ok: false, device: rt.device, error: `「${a.label}」匹配 ${matchCount} 个候选,labelIndex ${picked} 越界(0..${matchCount - 1})`, matchCount, candidates: candidateList(dump.lines, matches) }
    }
    pickedIndex = picked
    if (matchCount > 1) candidates = candidateList(dump.lines, matches)
    const match = matches[picked]
    point = pointOf(dump.lines, match.targetIndex)
    if (!point) return { ok: false, device: rt.device, error: `匹配到的节点没有可用坐标:${match.target.raw.trim()}` }
    ancestors = ancestorLabels(dump.lines, match.targetIndex)
    page = pageTitle(dump.lines)
    inexact = !match.exact
  } else return { ok: false, error: `${action} 要点到某个控件需要 id、label 或 x/y 之一` }
  const r = await rt.run(['ui', verb, rt.px(point.x), rt.px(point.y), '--device', rt.device], 20000)
  if (r.code !== 0) return { ok: false, device: rt.device, error: tailText(stripCliNotices(r.output), 4) }
  const result: any = { ok: true, device: rt.device, x: Math.round(point.x), y: Math.round(point.y) }
  if (usedId !== null) result.id = usedId
  // Named for what it is: this title was read BEFORE the tap (the tree it came from is the
  // one the id or label was resolved against), and the screen may already have changed. A
  // field called `page` next to `x`/`y` reads as "the page after the tap", and a caller that
  // took it that way concluded the navigation had not happened and tapped again.
  result.pageBeforeTap = page || null
  // The breadcrumb replaces the old raw `matched`/`tapped` lines: `Row [928,2702,…] clickable`
  // only repeated the coordinates we already return, while the text of the ancestors is what
  // tells the caller which of several identical buttons it just pressed.
  if (ancestors.length) result.ancestors = ancestors
  if (inexact) result.matchedBy = 'contains'
  // Only reachable with an explicit labelIndex, since a lone inexact match is refused
  // above: the caller chose this candidate knowing it was not the exact text.
  if (matchCount > 1) {
    result.matchCount = matchCount
    result.pickedIndex = pickedIndex
    result.candidates = candidates
  }
  // thenLayout verifies the tap in the same call. `thenWaitFor` waits for a condition instead
  // of the fixed settle delay: a guess of 600 ms is either wasted or too short, and the
  // caller would otherwise spend its next round on the `waitFor` it already knows about.
  if (action === 'click' && (a?.thenLayout || a?.thenWaitFor)) {
    const condition = a?.thenWaitFor && typeof a.thenWaitFor === 'object' ? a.thenWaitFor : null
    if (condition) {
      const waited = await rt.perform({
        ...condition,
        action: 'waitFor',
        timeoutMs: Number.isFinite(condition.timeoutMs) ? condition.timeoutMs : (Number.isFinite(a?.waitMs) ? a.waitMs : 5000),
        ...(Number.isFinite(condition.pollMs) ? { pollMs: condition.pollMs } : {}),
      })
      result.thenWaitFor = {
        ok: waited?.ok === true,
        elapsedMs: waited?.elapsedMs,
        ...(condition.absent === true ? { absent: true } : { matched: Array.isArray(waited?.matched) ? waited.matched.length : 0 }),
        ...(waited?.ok === true ? {} : { error: waited?.error ?? '等待条件未在超时内成立' }),
      }
    } else {
      const wait = Number.isFinite(a?.waitMs) ? Math.max(0, Math.min(5000, a.waitMs)) : 600
      if (wait > 0) await new Promise((resolveWait) => setTimeout(resolveWait, wait))
    }
    const scope = rt.windowScope(a)
    const at = scope.every ? 0 : rt.depthOf(a)
    const matched = rt.waitedDump
    const reusable = matched !== null && matched.every === scope.every && matched.at === at
      && (scope.every || matched.win === scope.win)
    const after = reusable
      ? { ok: true, lines: matched!.lines }
      : await rt.dumpLayout(false, rt.depthOf(a), a)
    // This dump is taken after the tap, so it is the one that can answer "did it navigate".
    if (after.ok) result.page = pageTitle(after.lines) || null
    result.tree = after.ok
      ? rt.renderFor(selectLayoutLines(after.lines, a?.filter), asBool(a?.changedOnly))
      : after.error
  }
  return result
}

export async function handleText(rt: UiRuntime, a: any): Promise<any> {
  const value = typeof a?.text === 'string' ? a.text : ''
  if (!value) return { ok: false, error: 'text 必填:要输入的文字' }
  // `--` ends option parsing: without it a string starting with "-" is read as an option
  // ("--help" prints help and exits 0, which the tool would have reported as success).
  const r = await rt.run(['ui', 'text', '--device', rt.device, '--', value], 20000)
  return { ok: r.code === 0, device: rt.device, error: r.code === 0 ? '' : tailText(stripCliNotices(r.output), 4) }
}

export async function handleClearText(rt: UiRuntime, a: any): Promise<any> {
  // `cleartext` selects all then deletes, which is the only way to empty a field through
  // devecocli — `text` only appends. A selector is optional: without one it clears whatever
  // holds focus. Verified on the emulator: the TextInput's text really goes away.
  const argv = ['ui', 'cleartext', '--device', rt.device]
  const selector = typeof a?.selector === 'string' ? a.selector.trim() : ''
  if (selector) argv.push('--selector', selector)
  const r = await rt.run(argv, 20000)
  return { ok: r.code === 0, device: rt.device, ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 4) }) }
}

export async function handlePressKey(rt: UiRuntime, a: any): Promise<any> {
  // Hardware and system keys, which no other action reaches: back/home/power, Escape to close
  // the soft keyboard without leaving the page, and combinations such as ctrl+a.
  const parsed = keyCodesOf(a?.key)
  if (parsed.error) return { ok: false, device: rt.device, error: parsed.error }
  const r = await rt.run(['ui', 'press_key', ...parsed.codes, '--device', rt.device], 20000)
  return {
    ok: r.code === 0, device: rt.device, key: parsed.codes.join(' '),
    ...(r.code === 0 ? {} : { error: tailText(stripCliNotices(r.output), 4) }),
  }
}

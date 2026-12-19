import { tailText } from '../../text.js'
import { stripCliNotices } from '../../parsers/devecocli.js'
import { parseJsonArray, parseJsonResult } from '../../toolchain.js'
import { layoutJson, pageTitle, selectLayoutLines } from '../../parsers/layout.js'
import { asBool, UiRuntime } from './shared.js'

/** 只读动作：windows、layout、find、observe（observe 复用 layout 与 screenshot 的实现）。 */

export async function handleWindows(rt: UiRuntime, a: any): Promise<any> {
  // The window ids every other action takes were only knowable from the device, so a caller had
  // to guess one. This is that list: `all` reaches the system windows a picker or dialog lives in.
  const r = await rt.run(['ui', 'window', 'list', '--device', rt.device, '--format', 'json', ...(asBool(a?.all) ? ['--all'] : [])], 30000)
  // Parsed past the CLI's own update notice, which rides along after the JSON: raw JSON.parse would
  // throw on it and answer "no windows" while the device has them.
  const clean = stripCliNotices(r.output)
  const windows = parseJsonArray(clean)
  return {
    ok: r.code === 0, action: 'windows', device: rt.device,
    windows,
    // The notice is gone from `tail` and `error` alike: in `tail` it reads like part of the
    // window list, and in `error` it reads like the reason the call failed.
    tail: tailText(clean, 20),
    ...(r.code === 0 ? {} : { error: tailText(clean, 6) }),
  }
}

export async function handleLayout(rt: UiRuntime, a: any): Promise<any> {
  const at = rt.depthOf(a)
  // Refuse instead of silently rewriting the argument: a tool that quietly ignores what it was
  // asked for makes the caller read an answer to a question it did not ask.
  if (rt.windowScope(a).every && at > 0) {
    return {
      ok: false, device: rt.device,
      error: `depth:${at} 与 allWindows 互斥:devecocli 在 depth>0 时只回窗口根、子树全空。要看全部窗口请去掉 depth(或传 depth:0);要看某一层请去掉 allWindows。`,
    }
  }
  const dump = await rt.dumpLayout(asBool(a?.full), at, a)
  if (!dump.ok) return { ok: false, device: rt.device, error: dump.error }
  const rows = selectLayoutLines(dump.lines, a?.filter)
  const page = pageTitle(dump.lines)
  // `depth` and `full` are measured differently — `--mode full` keeps the
  // `window`/`root` containers, so the same number denotes a shallower slice of the real
  // page. A caller that asked for a shallow full dump gets containers only and could read
  // that as "the page is empty"; say what happened instead of guessing a corrected depth.
  const textless = at > 0 && !dump.lines.some((line) => line.text)
  const emptied = !textless && rows.length === 0
  const note = textless
    ? `这次 dump 只有容器、没有任何文字:depth=${at} 只到第 ${at} 层${asBool(a?.full) ? '(full 模式还会多出 window/root 两层)' : ''};要看内容请用 depth:0 或不传 depth。`
    : emptied
      // A filter that matches nothing is a different failure from a dump that never held
      // the node: the tree came back with N rows and none of them passed. Reporting a bare
      // `matched:0` left the caller unable to tell "no such node" from "looked too shallow".
      ? `这棵树里没有符合 filter 的节点(共 ${dump.lines.length} 行):多半是 depth=${at} 层数不够、目标在更深处,或文字/正则写错;先参考下面这 N 行容器确认,再改用 depth:0(或不传 depth)重查。`
      : undefined
  let changed = -1
  const tree = a?.asJson ? null : rt.renderFor(rows, asBool(a?.changedOnly), (count) => { changed = count })
  return a?.asJson
    ? { ok: true, device: rt.device, layoutVersion: rt.layoutGen.get(rt.device) ?? 0, total: dump.lines.length, page: page || null, ...(note ? { note } : {}), nodes: layoutJson(rows, dump.lines) }
    : { ok: true, device: rt.device, layoutVersion: rt.layoutGen.get(rt.device) ?? 0, total: dump.lines.length, ...(changed >= 0 ? { changedLines: changed } : {}), page: page || null, ...(note ? { note } : {}), tree }
}

export async function handleFind(rt: UiRuntime, a: any): Promise<any> {
  // `layout` answers the whole tree, so "is this node there" costs a full dump plus a text scan
  // by the caller. `find` answers that with one structured node instead: bounds as numbers and
  // clickable as a boolean, so a tap can follow without re-parsing. The selector DSL is the
  // CLI's own (text=, text*=, text/=regex, a,b, [n], xpath=); it is passed through untouched
  // because rewriting it would only add a vocabulary of our own on top.
  // It lives inside `perform`, not beside it: `steps` runs every step through this function, so
  // a `find` step outside it answered "unknown action find" while naming itself in the list.
  const selector = typeof a?.selector === 'string' ? a.selector.trim() : ''
  if (!selector) return { ok: false, device: rt.device, error: 'find 需要 selector:如 text=保存 / text*=训练 / text/=^我的 / text=登录,type=Button,或 xpath=//Button[@id="login"]。' }
  const waitMs = Number.isFinite(a?.timeoutMs) ? Math.max(0, Math.floor(a.timeoutMs)) : 3000
  const argv = ['ui', 'find', '--device', rt.device, '--timeout', String(waitMs), '--format', 'json', ...(asBool(a?.all) ? ['--all'] : []), '--', selector]
  const started = Date.now()
  const r = await rt.run(argv, waitMs + 20000)
  const elapsedMs = Date.now() - started
  // A single hit comes back as one object (which carries its own `bounds` array), `--all` as an
  // array; parseJsonResult reads either, where the bracket-slicing array parser would have cut the
  // `bounds` out of the object and answered `node: 224`.
  const nodes = parseJsonResult(stripCliNotices(r.output))
  // The CLI leaves the selector out of its timeout message ("Timed out (3000ms)"), and the wait
  // is its own poll loop rather than a single dump, so both the selector and the real elapsed
  // time are added here: a caller told "not found" can tell a wrong selector from a slow device.
  if (r.code !== 0 || nodes.length === 0) {
    return {
      ok: false, device: rt.device, found: false, selector, elapsedMs,
      error: `没找到 ${selector}(${waitMs}ms 内轮询${elapsedMs}ms)。${tailText(stripCliNotices(r.output), 2)}`.trim(),
    }
  }
  return asBool(a?.all)
    ? { ok: true, device: rt.device, found: true, selector, elapsedMs, count: nodes.length, nodes }
    : { ok: true, device: rt.device, found: true, selector, elapsedMs, node: nodes[0] }
}

export async function handleObserve(rt: UiRuntime, a: any): Promise<any> {
  // "What is on screen right now" in one call: the tree the caller needs in order to decide,
  // plus — with `read` — the picture that answers what the tree cannot (blank page, layout
  // bug). Composing layout with screenshot keeps exactly one implementation of each, and the
  // tree still arrives when the capture fails.
  const seen = await rt.perform({ ...a, action: 'layout' })
  if (seen?.ok !== true) return seen
  const extra: any = {}
  // debugging an odd screen was `act → observe → hmos_log`; the log that always comes
  // next can ride along, through the same implementation `hmos_log` uses.
  if (a?.log && typeof a.log === 'object') {
    const logs = await rt.hmosLog.execute({ ...a.log, ...(rt.device ? { device: rt.device } : {}) }, rt.exec)
    extra.log = logs?.ok === true
      ? { count: logs.count, lines: logs.lines }
      : { error: logs?.error ?? '日志读取失败' }
  }
  if (a?.read !== true) return { ...seen, ...extra }
  const shot = await rt.perform({ ...a, action: 'screenshot' })
  if (shot?.ok === true) return { ...seen, ...extra, ...shot, ok: true }
  return { ...seen, ...extra, shotError: shot?.error ?? '截图失败' }
}

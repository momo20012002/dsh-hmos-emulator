import { capLines, diffLines } from '../../text.js'
import { matchLayout, pageTitle, renderLayout } from '../../parsers/layout.js'
import type { LayoutLine } from '../../parsers/layout.js'
import { shotFields } from '../../shots.js'
import { asBool, UiRuntime } from './shared.js'

/** 等待类动作：waitFor、waitForChange、waitForIdle。 */

export async function handleWaitFor(rt: UiRuntime, a: any): Promise<any> {
  const action = 'waitFor'
  // Replaces the sleep-then-poll loop: the poll interval is the tool's business now.
  const timeout = Number.isFinite(a?.timeoutMs) ? Math.max(0, Math.min(60000, a.timeoutMs)) : 5000
  const poll = Number.isFinite(a?.pollMs) ? Math.max(50, Math.min(2000, a.pollMs)) : 200
  // `absent` waits for the match to be GONE — the only way to observe a drawer, dialog,
  // keyboard or toast closing, which `waitForChange`/`waitForIdle` can only approximate.
  const absent = asBool(a?.absent)
  const started = Date.now()
  let last: LayoutLine[] = []
  // Without a usable query `matchLayout` answers [] — which the absent form would read as "it is
  // gone" after a single dump, and the present form would poll to the deadline. Both are false, so
  // the missing or invalid condition is named instead.
  const queryText = typeof a?.text === 'string' ? a.text : ''
  const queryRegex = typeof a?.textRegex === 'string' ? a.textRegex : ''
  if (!queryText && !queryRegex) {
    return { ok: false, device: rt.device, error: 'waitFor 需要 text 或 textRegex:没有查询条件时无法判断是否已消失' }
  }
  if (queryRegex) {
    try { new RegExp(queryRegex) } catch { return { ok: false, device: rt.device, error: `textRegex 不是合法的正则:${queryRegex}` } }
  }
  let dumps = 0
  for (;;) {
    const dump = await rt.dumpLayout(false, rt.depthOf(a), a)
    dumps += 1
    if (!dump.ok) return { ok: false, device: rt.device, error: dump.error }
    last = dump.lines
    const hits = matchLayout(last, {
      text: typeof a?.text === 'string' ? a.text : '',
      textRegex: a?.textRegex,
      clickableOnly: a?.clickableOnly,
    })
    if (absent ? hits.length === 0 : hits.length > 0) {
      // The dump that matched is already in memory, so the tree costs nothing and saves the
      // round-trip this action exists to avoid: "wait for X, then tap it" was two calls
      // because only the timeout branch answered with a tree (the ids in it are the ones
      // `click {id}` resolves against, since `dumpLayout` just refreshed `lastLayout`).
      const found = pageTitle(last)
      const scope = rt.windowScope(a)
      rt.waitedDump = { lines: last, at: scope.every ? 0 : rt.depthOf(a), every: scope.every, win: scope.win }
      return {
        ok: true, device: rt.device, elapsedMs: Date.now() - started, dumps,
        ...(absent ? { absent: true, matched: [] } : { matched: hits }),
        page: found || null,
        tree: renderLayout(last.map((line, index) => ({ index, line }))),
      }
    }
    // A dump cannot be cut short — it is one CLI call that takes 1.5-3 s — so the deadline can
    // only be honoured between dumps. Checking the deadline but then still asking for one more
    // dump is what made `timeoutMs:800` return after 2 914 ms with nothing saying why.
    const spent = Date.now() - started
    if (spent >= timeout) break
    if (spent + poll >= timeout) break
    await new Promise((resolveWait) => setTimeout(resolveWait, poll))
  }
  // A timeout hands back the tree it last saw (and a picture of it), so a miss is diagnosable
  // without another call. For `absent` the miss is the opposite one: the match is still there.
  const page = pageTitle(last)
  const shot = await shotFields(rt.api, rt.device, rt.shotRoot, action, rt.ctx, asBool(a?.read))
  const late = absent
    ? matchLayout(last, { text: typeof a?.text === 'string' ? a.text : '', textRegex: a?.textRegex, clickableOnly: a?.clickableOnly })
    : []
  return {
    ok: false, device: rt.device, matched: late, elapsedMs: Date.now() - started, dumps, timeoutMs: timeout,
    ...(absent ? { absent: true } : {}),
    // One dump is a single CLI call of 1.5-3 s that cannot be interrupted, so a budget shorter
    // than that is met at the end of the dump in flight, not at the budget. Saying so is what
    // keeps `elapsedMs` from reading as "the timeout is broken".
    ...(Date.now() - started > timeout ? { note: `一次 dump 无法中断(约 1.5-3 秒),所以 timeoutMs ${timeout} 是在那次 dump 结束后才判定的;要更短的失败时间请减少轮询次数而不是压 timeoutMs。` } : {}),
    page: page || null, ...shot, tree: renderLayout(last.map((line, index) => ({ index, line }))),
  }
}

export async function handleWaitForChange(rt: UiRuntime, a: any): Promise<any> {
  const action = 'waitForChange'
  // The counterpart of waitForIdle: that one returns as soon as the layout is stable, which
  // is exactly wrong when a tap was swallowed by an overlay and nothing ever moves.
  const timeout = Number.isFinite(a?.timeoutMs) ? Math.max(0, Math.min(60000, a.timeoutMs)) : 5000
  const poll = Number.isFinite(a?.pollMs) ? Math.max(50, Math.min(2000, a.pollMs)) : 300
  const started = Date.now()
  // The baseline is the LAST DUMP, not a snapshot taken now: `click {label}` dumps to resolve
  // the label, so by the time this action starts the transition it is asked to observe may
  // already have happened — which is precisely the miss this action exists to prevent.
  let baseline = rt.lastDump.get(rt.device)
  if (!baseline) {
    const first = await rt.dumpLayout(false, rt.depthOf(a), a)
    if (!first.ok) return { ok: false, device: rt.device, error: first.error }
    baseline = first.lines.map((l) => l.raw.trim())
  }
  let polls = 0
  let last: LayoutLine[] = rt.lastLayout.get(rt.device) ?? []
  for (;;) {
    const dump = await rt.dumpLayout(false, rt.depthOf(a), a)
    if (!dump.ok) return { ok: false, device: rt.device, error: dump.error }
    polls += 1
    last = dump.lines
    const moved = diffLines(baseline, dump.lines.map((l) => l.raw.trim()))
    if (moved !== 'changed:0') {
      // Same reason as `waitFor`: the dump that saw the change is already here, and what the
      // caller is about to act on is the page it changed into. Answering with the diff alone
      // cost a `layout` round right after every successful wait.
      const land = pageTitle(last)
      return {
        ok: true, device: rt.device, polls, elapsedMs: Date.now() - started,
        changed: capLines(moved.split('\n')).join('\n'),
        page: land || null,
        tree: renderLayout(last.map((line, index) => ({ index, line }))),
      }
    }
    if (Date.now() - started + poll > timeout) break
    await new Promise((resolveWait) => setTimeout(resolveWait, poll))
  }
  const page = pageTitle(last)
  const shot = await shotFields(rt.api, rt.device, rt.shotRoot, action, rt.ctx, asBool(a?.read))
  return { ok: false, device: rt.device, polls, elapsedMs: Date.now() - started, page: page || null, ...shot, tree: renderLayout(last.map((line, index) => ({ index, line }))) }
}

export async function handleWaitForIdle(rt: UiRuntime, a: any): Promise<any> {
  const action = 'waitForIdle'
  const timeout = Number.isFinite(a?.timeoutMs) ? Math.max(0, Math.min(60000, a.timeoutMs)) : 5000
  const poll = Number.isFinite(a?.pollMs) ? Math.max(50, Math.min(2000, a.pollMs)) : 300
  const need = Number.isFinite(a?.stablePolls) ? Math.max(2, Math.min(10, Math.floor(a.stablePolls))) : 2
  const started = Date.now()
  let previous = ''
  let stable = 0
  let polls = 0
  let last: LayoutLine[] = []
  for (;;) {
    const dump = await rt.dumpLayout(false, rt.depthOf(a), a)
    if (!dump.ok) return { ok: false, device: rt.device, error: dump.error }
    last = dump.lines
    polls += 1
    const now = dump.lines.map((l) => l.raw).join('\n')
    stable = now !== '' && now === previous ? stable + 1 : 1
    previous = now
    if (stable >= need) {
      // Same reason as `waitFor`: the stable dump is already here, and the tree it renders
      // is what the caller is about to act on — answering without it cost a `layout` round.
      const settled = pageTitle(last)
      return {
        ok: true, device: rt.device, polls, elapsedMs: Date.now() - started,
        page: settled || null,
        tree: renderLayout(last.map((line, index) => ({ index, line }))),
      }
    }
    if (Date.now() - started + poll > timeout) break
    await new Promise((resolveWait) => setTimeout(resolveWait, poll))
  }
  const idlePage = pageTitle(last)
  const idleShot = await shotFields(rt.api, rt.device, rt.shotRoot, action, rt.ctx, asBool(a?.read))
  return { ok: false, device: rt.device, polls, elapsedMs: Date.now() - started, page: idlePage || null, ...idleShot, tree: renderLayout(last.map((line, index) => ({ index, line }))) }
}

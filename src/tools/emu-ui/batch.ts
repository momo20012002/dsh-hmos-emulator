import { stepSummary, UiRuntime } from './shared.js'

/** 批量动作：steps（每一步复用 perform，保证与普通调用同一实现）。 */

export async function handleSteps(rt: UiRuntime, a: any): Promise<any> {
  const list = Array.isArray(a?.steps) ? a.steps : []
  if (list.length === 0) return { ok: false, error: 'steps 需要一个非空的 steps 数组(元素与普通调用同参)。' }
  const keepGoing = a?.onFail === 'continue'
  const done: any[] = []
  let last: any = null
  let stoppedAt = -1
  const failedAt: number[] = []
  for (let i = 0; i < list.length; i += 1) {
    const step = list[i] && typeof list[i] === 'object' ? list[i] : {}
    const stepAction = String(step.action || '')
    const at = Date.now()
    if (!stepAction || stepAction === 'steps') {
      last = { ok: false, error: stepAction === 'steps' ? 'steps 不能嵌套(每一步都必须是一个具体动作)' : '每一步都需要 action' }
    } else {
      try {
        last = await rt.perform(step)
      } catch (error) {
        last = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    done.push({ action: stepAction || '?', ok: last?.ok === true, ms: Date.now() - at, summary: stepSummary(stepAction, last) })
    if (last?.ok !== true) {
      failedAt.push(i)
      if (!keepGoing) { stoppedAt = i; break }
    }
  }
  // `ok` reflects the batch, not the last step: a failure in the middle is still a failure.
  const failed = failedAt.length > 0
  return {
    ok: !failed,
    device: rt.device,
    steps: done,
    last,
    // `stoppedAt` means the batch really stopped there — only `stop` can do that. A `continue`
    // batch ran every step, so it reports the failing indices instead of a stop position that
    // never happened.
    ...(stoppedAt >= 0 ? { stoppedAt } : {}),
    ...(keepGoing && failed ? { failedAt } : {}),
  }
}

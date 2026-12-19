import { nodeLabel as nodeLabelOf } from '../../parsers/layout.js'
import type { LayoutLine } from '../../parsers/layout.js'

/**
 * HarmonyOS `KeyCode` values worth naming, from `@ohos.multimodalInput.keyCode`.
 * `press_key` takes only the numbers: `press_key ctrl a` fails with `Unknown key: ctrl`, and the
 * help text points at a `keycode-map` command that this CLI version does not have, so the table
 * has to live here. Digits pass through untouched, and up to three codes are one combination.
 */
export const KEY_CODES: Record<string, number> = {
  back: 2, home: 1, power: 18, menu: 2065,
  enter: 2054, escape: 2070, backspace: 2055, delete: 2071, tab: 2049, space: 2050,
  ctrl: 2072, shift: 2047, alt: 2046,
  up: 2012, down: 2013, left: 2014, right: 2015,
}

// Letters run A..Z = 2017..2042 without a gap, so `ctrl+a` (a real combination: KeyCode 2072 + 2017)
// needs no 26-line table. Digits stay numbers in the `key` string, so they are never looked up here.
for (let i = 0; i < 26; i += 1) KEY_CODES[String.fromCharCode(97 + i)] = 2017 + i

/**
 * The `press_key` codes for a `key` parameter: names or numbers, at most three, space-separated.
 * Answers `{ error }` for anything unusable rather than sending it — the CLI's own message names a
 * key table this version does not ship, which leaves the caller without a way to correct a typo.
 */
export function keyCodesOf(value: unknown): { codes?: string[]; error?: string } {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return { error: 'pressKey 需要 key:键名(back/enter/escape/ctrl/shift/tab/space 等)或 KeyCode 数字,组合最多三个、空格分隔。' }
  const parts = raw.split(/\s+/).filter(Boolean)
  if (parts.length > 3) return { error: `key 最多三个键,收到 ${parts.length} 个。` }
  const codes: string[] = []
  for (const part of parts) {
    if (/^\d+$/.test(part)) { codes.push(part); continue }
    const named = KEY_CODES[part.toLowerCase()]
    if (named === undefined) {
      return { error: `无法识别按键「${part}」:可用名字 ${Object.keys(KEY_CODES).join('/')},或直接给 KeyCode 数字。` }
    }
    codes.push(String(named))
  }
  return { codes }
}

/**
 * What the node at `index` says in a fresh dump, for a refused stale press. Answers with the node's own
 * text, else the label it inherits, else its widget type — a caller comparing "保存" with "Row" still
 * sees the two are different things.
 */
export function describeAt(lines: LayoutLine[], index: number): string {
  const line = lines[index]
  if (!line) return ''
  return line.text || nodeLabelOf(lines, index) || line.type || ''
}

/** A boolean parameter as prompts and scripts send it: a real boolean, or its word. */
export function asBool(value: unknown): boolean {
  return value === true || value === 'true'
}

/** `--speed` bounds, taken from the CLI's own refusal on devecocli 1.3.12: `--speed must be an integer between 200 and 40000`. */
export const SCROLL_SPEED_MIN = 200
export const SCROLL_SPEED_MAX = 40000

/** `pinch` bounds, from the CLI's own refusals on devecocli 1.3.12: `scale must be a number between 0.1 and 10.0 (excluding 1)`. */
export const PINCH_SCALE_MIN = 0.1
export const PINCH_SCALE_MAX = 10

/**
 * A speed devecocli will accept, or null when none was given. The CLI rejects anything outside
 * 200-40000 with exit 1, so a clamped value is the difference between "it scrolled a bit slower than
 * asked" and "the gesture failed". Clamping both ends means a caller passing 0 or 100 (both of which
 * read as "slowest" in a prompt) still gets a working scroll at the CLI's slowest.
 *
 * `fling --help` does not list `--speed` even though the flag works — the refusal text above is the
 * authoritative range. Re-check with a real out-of-range call rather than trusting the help output.
 */
export function scrollSpeed(value: unknown): number | null {
  if (!Number.isFinite(value)) return null
  return Math.round(Math.min(SCROLL_SPEED_MAX, Math.max(SCROLL_SPEED_MIN, value as number)))
}

/** Speed (px/s) for a drag that did not ask for one: devecocli synthesizes the gesture from it. */
export const DRAG_SPEED = 400

/**
 * One line describing a step result. A batch answers with summaries plus the last step in full:
 * the point of `steps` is fewer round trips, so a step-by-step copy of every payload would undo it.
 */
export function stepSummary(action: string, value: any): string {
  if (value === null || typeof value !== 'object') return String(value ?? '')
  // A failed step used to answer "失败" whenever its result carried no `error` — which is exactly the
  // shape `waitFor` fails in (a timeout answers `matched`/`elapsedMs`, not an error string). The
  // caller saw `failedAt:[1]` and had nothing to act on, while the same call on its own was clear.
  if (value.ok !== true) {
    const said = String(value.error ?? value.reason ?? '').replace(/\s+/g, ' ').trim()
    if (said) return said.length > 160 ? `${said.slice(0, 159)}…` : said
    const why: string[] = []
    if (Array.isArray(value.matched)) why.push(`没等到目标(matched=${value.matched.length})`)
    if (Number.isFinite(value.elapsedMs)) why.push(`等了 ${value.elapsedMs}ms`)
    if (value.page) why.push(`停在 page=${value.page}`)
    if (value.shotError) why.push('截图失败')
    // Say what it was looking for: the step object is not repeated in the summary, so without this
    // "没等到目标" names nothing.
    return why.length > 0 ? `${action} 失败:${why.join(',')}` : `${action} 失败`
  }
  const bits: string[] = []
  if (value.page) bits.push(`page=${value.page}`)
  if (Number.isFinite(value.total)) bits.push(`${value.total} 节点`)
  if (Array.isArray(value.ancestors) && value.ancestors.length > 0) bits.push(value.ancestors.join('/'))
  if (Number.isFinite(value.matchCount) && value.matchCount > 1) bits.push(`match=${value.matchCount}`)
  if (Number.isFinite(value.x)) bits.push(`(${value.x},${value.y})`)
  if (Array.isArray(value.matched)) bits.push(`matched=${value.matched.length}`)
  if (typeof value.tree === 'string' && value.tree) {
    // Truncated at a line boundary and marked: cutting mid-line left a summary that ended in the
    // middle of a coordinate, with nothing saying the rest was dropped.
    const rows = value.tree.split('\n')
    const flat = rows.slice(0, 6).join(' | ')
    const cut = flat.length > 160 ? `${flat.slice(0, 159)}…` : flat
    bits.push(rows.length > 6 ? `${cut} …(共 ${rows.length} 行)` : cut)
  }
  return bits.join(' ') || `${action} ok`
}

/**
 * The two points of a fling that scrolls the screen's own Scroll area, or null when the dump has no
 * scrollable node. The gesture starts inside the area and ends toward the edge it should move to:
 * `up`/`down` stay on the vertical centre line, `left`/`right` on the horizontal one, so the fling
 * cannot be read as a sideways swipe on a list.
 */
export function scrollFlingPoints(lines: LayoutLine[], direction: string): { x: number; y: number; x2: number; y2: number } | null {
  const bounds = lines.find((line) => line.bounds && /scroll/i.test(line.raw))?.bounds
  if (!bounds || !['up', 'down', 'left', 'right'].includes(direction)) return null
  const [x1, y1, x2, y2] = bounds
  const cx = Math.round((x1 + x2) / 2)
  const cy = Math.round((y1 + y2) / 2)
  // A quarter of the axis each way: far enough for a fling to register, and both ends stay inside the
  // area, so the gesture cannot land on a neighbouring scroll container.
  const dx = Math.round((x2 - x1) / 4)
  const dy = Math.round((y2 - y1) / 4)
  // The gesture moves the content the way it was thrown: `up` drags from lower to upper.
  if (direction === 'up') return { x: cx, y: cy + dy, x2: cx, y2: cy - dy }
  if (direction === 'down') return { x: cx, y: cy - dy, x2: cx, y2: cy + dy }
  if (direction === 'left') return { x: cx + dx, y: cy, x2: cx - dx, y2: cy }
  return { x: cx - dx, y: cy, x2: cx + dx, y2: cy }
}

export interface WaitedDump {
  lines: LayoutLine[]
  at: number
  every: boolean
  win: number | undefined
}

export interface DumpResult {
  ok: boolean
  lines: LayoutLine[]
  error?: string
}

export interface WindowScope {
  win: number | undefined
  every: boolean
}

export interface UiRuntime {
  api: any
  ctx: any
  device: string
  exec: any
  cli: string
  depth: number
  shotRoot: string
  lastLayout: Map<string, LayoutLine[]>
  layoutGen: Map<string, number>
  lastLayoutNames: Map<string, Map<number, Map<number, string>>>
  lastRender: Map<string, string[]>
  lastDump: Map<string, string[]>
  lastShot: Map<string, { path: string; clip?: { x: number; y: number; w: number; h: number } }>
  hmosLog?: any
  run(argv: any[], timeoutMs?: number): Promise<any>
  px(n: number): string
  depthOf(step: any): number
  windowScope(step?: Record<string, unknown>): WindowScope
  dumpLayout(full?: boolean, atDepth?: number, step?: Record<string, unknown>): Promise<DumpResult>
  renderFor(rows: { index: number; line: LayoutLine }[], changedOnly: boolean, onDiff?: (changed: number) => void): string
  perform(a: any): Promise<any>
  waitedDump: WaitedDump | null
}

import { s } from './components.js'
import { Ctx } from './ctx.js'
import { preferenceStore } from './host-store.js'

/**
 * The release channel the user picked, or empty while they have never picked one — the panel then
 * follows whatever the installed build is. Like the mount preference this persists through the shell's
 * client store, so a reload, a `dsh web` restart or a browser restart keeps it.
 */
export const channelStore = preferenceStore<string>('dsh-hmos-emulator:deveco-channel', '')

// ── Design tokens (follow DSH theme variables; usable in light and dark) ──
export const logLine = (kind) => ({
  fontSize: 11, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
  color: kind === 'err' ? s.danger : kind === 'ok' ? s.ok : kind === 'info' ? s.muted : s.fg,
})
export const warnBox = { background: 'rgba(229,72,77,.12)', border: `1px solid ${s.danger}`, color: s.danger, borderRadius: 8, padding: 8, fontSize: 12, marginBottom: 10, lineHeight: 1.5 }
/** The monospace stack the shell's own code surfaces use, plus the shape a command takes here. */
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
/**
 * A command as its own surface, with the copy control **inside** it: one bordered box holds both, which is what
 * Carbon's code snippet and Primer's clipboard-copy draw — the icon belongs to the block, not beside it.
 */
export const codeBlock = { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, background: s.bg2, border: `1px solid ${s.border}`, borderRadius: 8, padding: '3px 4px 3px 10px' }
/** The command line itself: monospace, truncating, and selectable in one go. */
export const codeBlockText = { flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', userSelect: 'all' }
/** The label at the left inside a command block, so the block still spans the column and nothing looks indented. */
export const codeLabel = { flex: '0 0 auto', paddingRight: 4, fontSize: 12, color: s.faint }
/** A command row shows the press rather than the copy, so its clipboard call needs no feedback flag. */
export const noop = () => {}

/**
 * The emulator control group. One entry per action that needs no value typed in — the controls that
 * take arguments (battery, geolocation, sensor) belong to the model tool, where a form can fill them.
 * Rotate and volume keep the two directions the CLI itself narrows them to.
 */
export const EMU_CONTROLS = [
  { value: 'rotate:left', label: '旋转:左' },
  { value: 'rotate:right', label: '旋转:右' },
  { value: 'power', label: '电源' },
  { value: 'volume:up', label: '音量:加' },
  { value: 'volume:down', label: '音量:减' },
]
/** The chosen control's own wording, so the log line names what was run rather than its argv. */
export const emuControlLabel = (value: string) => EMU_CONTROLS.find((c) => c.value === value)?.label || value

/**
 * The four commands the deploy button can run. The wording is the one the host's log header uses, so the
 * menu option, the button, the panel's own log line and the host's line all say the same words for the
 * same action. Their titles say what the user gets, not which CLI call runs underneath.
 */
export const DEPLOY_COMMANDS = [
  { value: 'run', label: '构建并部署', title: '编译工程,再安装并启动到所选设备' },
  { value: 'build', label: '构建', title: '只编译工程,不安装到设备' },
  { value: 'skipbuild', label: '部署', title: '不重新编译,把已有产物安装并启动' },
  { value: 'clean', label: '清理构建', title: '删除该工程的构建产物,不安装、不启动' },
]
/** The chosen command's own wording, for the chevron's hover text. */
export const deployCommandLabel = (value: string) => DEPLOY_COMMANDS.find((c) => c.value === value)?.label || value

/**
 * The device's own two top-level user folders — the ones the Files app lists first, written out in full so
 * a menu row says exactly what it fills in. Both were measured on a real device: an existing path answers
 * 0, a missing one answers 1 with "no such file or directory".
 */
export const DEVICE_PATH_PRESETS = [
  '/storage/media/100/local/files/Docs/Download',
  '/storage/media/100/local/files/Docs/Documents',
]

/** How many log characters one export may carry: the request body is capped, and CJK is three bytes each. */
export const LOG_EXPORT_MAX = 200_000

/** How many paths each side offers back. Enough to cover the usual few, short of a history. */
export const RECENT_PATH_MAX = 6

/**
 * The log narrowing choices, one source of truth: the dropdowns render them and the line each read prints
 * names the current pick in these same words, so the banner matches the control that produced it. The
 * severity labels are all nouns; 严重 is the settled name for the CLI's fatal level.
 */
export const LOG_LEVELS = [
  // An explicit "no filter" row, the same shape the time list uses: without it a level, once picked, could not be
  // undone — and 调试 in particular matches nothing on a device that never emits D lines. Each label carries the
  // CLI's own code after a plain space: the letter is what every log row shows, and brackets around one letter
  // only add width in a control this narrow.
  { value: '', label: '全部级别' },
  { value: 'D', label: '调试 D' }, { value: 'I', label: '信息 I' },
  { value: 'W', label: '警告 W' }, { value: 'E', label: '错误 E' }, { value: 'F', label: '严重 F' },
]
export const LOG_TIMES = [
  // The start of the window the CLI reads from: `--from` is an offset back from now. 当前时间 is the default
  // and the narrowest choice, so a read shows the latest lines and a follow brings no history with it.
  { value: '1s', label: '当前时间' },
  { value: '30s', label: '30 秒前' },
  { value: '5m', label: '5 分钟前' },
  { value: '30m', label: '30 分钟前' },
  { value: '60m', label: '1 小时前' },
]

/**
 * The build of the workbench this page publishes, or '' when it reports none.
 *
 * Asked for two readers: the confirmation names it beside the destination, and the diagnostic line
 * records which build answered. One read, so the two can never disagree.
 * @param ctx - the client context.
 * @returns the version string the service reports, without decoration.
 */
export function betterBuild(ctx: Ctx): string {
  const better = ctx && typeof ctx.get === 'function' ? ctx.get('betterSidebar') : undefined
  return better !== undefined && typeof better.version === 'string' ? better.version : ''
}

/**
 * What the position choice does, in the words a user reads.
 *
 * One line, and only the part a user cannot work out: the panel opens where it was told to, and the
 * right column's own new-tab control is the way back when that open does not land. The steps through
 * that control live in the README, because the popover is a couple of hundred pixels wide and this sits
 * under a row the reader already understands.
 * @param mount - the switch's resolved status.
 * @returns the hint shown under the capsule row.
 */
export function mountDetail(mount: { effective: string }): string {
  if (mount.effective === 'none') return '当前没有可用的挂载位置,面板暂不显示。'
  return '切换后,若未自动打开,请在侧边栏的「新标签页」中重新打开。'
}

/**
 * What confirming a host switch does, shown as the body of the dialog the switch asks in.
 *
 * The title names the destination and the row under the capsule says how to get the panel back, so this
 * carries what the user is deciding about: the tab in front of them closes, and the panel comes up where
 * they asked for it. No host vocabulary and no detection report — which package answered is the capsule's
 * tooltip and the diagnostic log's business, not a question asked of the reader.
 * @returns the consequence sentence.
 */
export function mountSwitchNote(): string {
  return '当前栏的标签页将关闭,面板将在新位置打开。'
}

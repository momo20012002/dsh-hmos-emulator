import { Btn, Icon, Popover, Segmented, s } from './components.js'
import { IC } from './icons.js'
import { authHint } from './view-model.js'
import { codeBlock, codeBlockText, codeLabel, mountDetail, noop, warnBox } from './panel-shared.js'
const { createElement: h } = require('react')

/** The panel shell's header row, settings popover, version row and toolchain banners. */
export function renderHeader(p: {
  busy: string
  refresh: (force?: boolean) => any
  showMount: boolean
  setShowMount: (fn: any) => void
  mount: any
  askMount: (next: any) => void
  tc: any
  cliChannel: string
  pickCliChannel: (next: string) => void
  copyText: (text: string, set?: any) => void
  press: (set: any, timer: any) => void
  loginCopied: boolean
  setLoginCopied: any
  loginHold: any
  release: (set: any, timer: any) => void
  logoutCopied: boolean
  setLogoutCopied: any
  logoutHold: any
  installing: boolean
  installCli: () => any
  askUpdateCli: () => any
}): any[] {
  const { busy, refresh, showMount, setShowMount, mount, askMount, tc, cliChannel, pickCliChannel,
    copyText, press, loginCopied, setLoginCopied, loginHold, release, logoutCopied, setLogoutCopied, logoutHold, installing,
    installCli, askUpdateCli } = p
  const nodes: any[] = []
  // The shell's dialog, read once per render: only a mount confirmation needs it.
  // Header
  nodes.push(h('div', { key: 'headWrap', style: { position: 'relative' } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 } },
    h('span', { style: { width: 20, height: 20, display: 'inline-flex', color: s.accent } }, h(Icon, { src: IC.emulator, size: 20 })),
    h('div', { style: { flex: 1, fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap' } }, '鸿蒙模拟器'),
    // One tight cluster: the two header actions read as a pair, not as two corners.
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 2, flex: '0 0 auto' } },
      h(Btn, {
        icon: IC.refresh, ghost: true, disabled: busy !== '', title: '刷新',
        style: { padding: '6px 8px' }, onClick: () => refresh(true),
      }, '刷新'),
      h(Btn, {
        icon: IC.settings,
        ghost: true,
        // The tooltip names what the button opens, which is the popover's own title.
        title: '设置',
        style: { padding: '6px 6px', ...(showMount ? { color: s.accent } : undefined) },
        onClick: () => { setShowMount((open) => !open) },
      }))),
    // Anchored under the header row, over the panel's own scroll area; its scrim closes it.
    showMount ? h(Popover, {
      key: 'mountPopover',
      onClose: () => { setShowMount(false) },
    },
      // Title, top-left: this popover is where the panel's set-once preferences live. The three sizes
      // here are the shell's own settings scale — a row label is 14, its control 13, its description 12
      // (see ui-permission-presets) — so the popover reads as one level of the shell rather than a flat
      // block of small print.
      h('div', { style: { fontSize: 14, fontWeight: 600, marginBottom: 10 } }, '设置'),
      // One row: what the choice binds, then the capsule naming both hosts inside itself. It wraps when
      // the column cannot hold both, so the capsule moves under the label instead of leaving the panel.
      h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 6 } },
        h('span', { style: { flex: 1, fontSize: 14, whiteSpace: 'nowrap' } }, '挂载方式'),
        h(Segmented, {
          value: mount.effective,
          options: [
            // Each half names a host, and each tooltip names the package behind it: the built-in
            // right column (`@deepseek-ai/dsh-client-ui-sidebar-right`, scope dropped) and the
            // third-party workbench (`dsh-better-sidebar`), whose own registration id is shorter.
            { value: 'native', label: '内置右侧栏', title: 'dsh-client-ui-sidebar-right', disabled: !mount.nativeReady },
            { value: 'better', label: 'better-sidebar', title: 'dsh-better-sidebar', disabled: !mount.betterReady },
          ],
          // Picking a half asks first: the shell's dialog carries the consequences when this host has
          // one, and its banner asks the same question when it does not — see `askMount`.
          onChange: (next) => { askMount(next) },
        })),

      h('div', { style: { fontSize: 12, color: s.faint, marginTop: 2, lineHeight: 1.6 } }, mountDetail(mount)),
      // A second setting, separated so the two do not read as one block: which channel the panel's
      // 更新 button takes devecocli from. Shown only while the CLI is there to upgrade.
      tc && tc.devecoCliJs ? h('div', { key: 'cliChannel', style: { borderTop: `1px solid ${s.border}`, marginTop: 8, paddingTop: 8 } },
        // The row explains itself: the label names the channel setting, each option's tooltip names the
        // channel it selects, and the version check's own tooltip names the channel it will read. A
        // caption saying which features consult it would only repeat that, in the reader's way.
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
          h('span', { style: { flex: 1, fontSize: 14, whiteSpace: 'nowrap' } }, 'devecocli 更新通道'),
          h(Segmented, {
            value: cliChannel,
            options: [
              { value: 'stable', label: 'stable', title: 'stable:厂商稳定通道' },
              { value: 'latest', label: 'latest', title: 'latest:最新发布通道' },
            ],
            onChange: (next) => pickCliChannel(next),
          }))) : null,
      mount.reason ? h('div', { style: { fontSize: 12, color: s.faint, marginTop: 4, lineHeight: 1.6 } }, mount.reason) : null,
      // A third setting: the account that can write signing materials. The state is shown both ways round,
      // while the button that changes it appears only when there is something to change.
      tc && tc.devecoCliJs ? h('div', { key: 'cliAuth', style: { borderTop: `1px solid ${s.border}`, marginTop: 8, paddingTop: 8 } },
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
          h('span', { style: { flex: 1, fontSize: 14, whiteSpace: 'nowrap' } }, '华为开发者账号'),
          // Plain text: the state itself, with no action beside it — signing in is a once-per-project errand
          // that belongs in a terminal, so the lines below name the two commands instead of offering a button.
          authHint(tc.signedIn) === null
            ? h('span', { style: { fontSize: 13, color: s.faint } }, '状态未知')
            : h('span', { style: { fontSize: 13, color: s.faint } }, authHint(tc.signedIn))),
        // One line leads into the two command blocks below; how they are copied is explained at the rows.
        h('div', { style: { fontSize: 12, color: s.faint, marginTop: 2, lineHeight: 1.6 } }, '如需自动签名,请先登录账号:'),
        // One row per command, its label inside the block on the left — the shape a command block with its
        // package tabs has — so both blocks span the column and read level with the line above. The copy icon
        // stays a copy icon: grey is the resting state, the accent means the press, and it is let go a moment
        // after the mouse comes up rather than instantly, which proved too quick to read. `copyText` gets a
        // no-op setter because these rows show the press, not the copy, and the screenshot card's own flag must
        // not light up from here.
        h('div', { style: { ...codeBlock, marginTop: 4 } },
          h('span', { style: codeLabel }, '登录'),
          h('code', { style: codeBlockText }, 'devecocli auth login'),
          h(Btn, {
            ghost: true, icon: IC.copy, onClick: () => copyText('devecocli auth login', noop),
            onMouseDown: () => press(setLoginCopied, loginHold), onMouseUp: () => release(setLoginCopied, loginHold), onMouseLeave: () => release(setLoginCopied, loginHold),
            style: { padding: '4px 6px', ...(loginCopied ? { color: s.accent } : undefined) },
            title: '复制这条命令,自行在终端执行',
          })),
        h('div', { style: { ...codeBlock, marginTop: 3 } },
          h('span', { style: codeLabel }, '退出'),
          h('code', { style: codeBlockText }, 'devecocli auth logout'),
          h(Btn, {
            ghost: true, icon: IC.copy, onClick: () => copyText('devecocli auth logout', noop),
            onMouseDown: () => press(setLogoutCopied, logoutHold), onMouseUp: () => release(setLogoutCopied, logoutHold), onMouseLeave: () => release(setLogoutCopied, logoutHold),
            style: { padding: '4px 6px', ...(logoutCopied ? { color: s.accent } : undefined) },
            title: '复制这条命令,自行在终端执行',
          }))) : null,
    ) : null))

  // devecocli version row: the installed version, and the check that reports which build the chosen
  // channel points at. What the check finds is reported by the shell's own banner (`shell.overlay`),
  // not by anything this panel draws: it needs no placement, no scrim and no closing, and it carries
  // the install as the sentence's own continuation.
  if (tc && tc.devecoCliJs) {
    nodes.push(h('div', { key: 'cliVer', style: { position: 'relative', margin: '-4px 0 8px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: s.faint } },
        h('span', null, `devecocli ${tc.devecoCliVersion || '版本未知'}`),
        h(Btn, {
          ghost: true, disabled: busy !== '', onClick: askUpdateCli, style: { padding: '2px 8px' },
          title: `检查 @deveco/deveco-cli@${cliChannel} 的最新版本`,
        }, busy === 'cli-plan' ? '检查中…' : '版本检查'))))
  }

  // Toolchain banners so a missing CLI surfaces before the user clicks anything
  if (tc) {
    if (!tc.devecoCliJs) nodes.push(h('div', { key: 'warnCli', style: warnBox },
      h('div', null, '未检测到 devecocli:启动/部署功能不可用。'),
      h('div', { style: { fontSize: 11, marginTop: 2, marginBottom: 6, opacity: .85 } }, '建议安装 @deveco/deveco-cli(仅覆盖 CLI,hdc/模拟器仍需安装 DevEco Studio SDK 并设置 DEVECO_SDK_HOME)。'),
      h(Btn, { secondary: true, disabled: installing, onClick: installCli, title: '只安装命令行工具,SDK 与模拟器仍需 DevEco Studio' }, busy === 'cli' ? '安装中…' : '一键安装 devecocli')))
    if (!tc.hdcExe) nodes.push(h('div', { key: 'warnHdc', style: warnBox }, '未检测到 hdc:请设置环境变量 DEVECO_SDK_HOME(指向 DevEco Studio SDK 目录)后重启 dsh web。'))
  }
  return nodes
}

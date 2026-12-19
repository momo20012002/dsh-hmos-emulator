import { Btn, Card, Dropdown, field, label, row, s } from './components.js'
import { IC } from './icons.js'
import { DEPLOY_COMMANDS, deployCommandLabel } from './panel-shared.js'
const { createElement: h } = require('react')

/** The deploy card: target device and the one primary command with its menu. */
export function renderDeployCard(p: any): any {
  const { busy, targetDevice, devices, instances, deviceLabel, pickDeviceTarget, deployAction,
    setDeployAction, runDeploy } = p
  const devLabel = (serial) => deviceLabel(instances, serial)
  return h(Card, { key: 'deployCard', title: '设备部署' },
    h('div', { style: row },
      h('span', { style: label }, '设备'),
      devices.length > 1
        ? h(Dropdown, {
          value: targetDevice, placeholder: '选择在线设备…',
          options: devices.map((d) => ({ value: d, label: devLabel(d) })),
          onChange: pickDeviceTarget,
        })
        : h('div', { style: { ...field, display: 'flex', alignItems: 'center', color: targetDevice ? s.fg : s.faint, cursor: 'default' } },
          targetDevice ? devLabel(targetDevice) : '暂无在线设备')),
    // One row: the button names the command it will run, and the control beside it says what it is for —
    // 执行操作, opening the four commands. Naming the two differently is what keeps the row from saying
    // the same words twice.
    h('div', { key: 'deployRow', style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, flexWrap: 'wrap' } },
      h('span', { style: label }, '操作'),
      h(Btn, {
        // Solid red for the risky command, blue for the two build ones: the fill is what carries the
        // warning. One press runs it — the command had to be picked from the menu first, which is the
        // deliberate step, and what clean deletes a build recreates.
        primary: deployAction !== 'clean', dangerSolid: deployAction === 'clean', disabled: busy !== '',
        icon: deployAction === 'clean' ? undefined : IC.deploy,
        title: deployAction === 'clean'
          ? '删除该工程的构建产物,不安装、不启动'
          : `构建耗时取决于改动量,首次约 1–3 分钟${targetDevice ? `,目标 ${targetDevice}` : ''}`,
        onClick: () => { void runDeploy(deployAction) },
        style: { flex: '1 1 120px', minWidth: 0, padding: '8px 10px', fontWeight: 600, fontSize: 13 },
      }, busy !== ''
        ? (deployAction === 'clean' ? '清理中…' : deployAction === 'build' ? '构建中…' : deployAction === 'skipbuild' ? '部署中…' : '构建部署中…')
        : (deployAction === 'clean'
          ? '清理构建'
          : deployAction === 'build' ? '构建' : deployAction === 'skipbuild' ? '部署' : '构建并部署')),
      h('div', { style: { flex: '0 0 auto', width: 108 } },
        h(Dropdown, {
          value: deployAction, caption: '执行选项',
          title: `当前命令:${deployCommandLabel(deployAction)}。点开可选择`,
          options: DEPLOY_COMMANDS,
          onChange: setDeployAction,
        })),
    ),
    (targetDevice
      ? h('div', { style: { fontSize: 11, color: s.faint, marginTop: 6 } }, '部署将发送到该设备(启动模拟器后自动更新)')
      : (devices.length
        ? h('div', { style: { fontSize: 11, color: s.faint, marginTop: 6 } }, `检测到 ${devices.length} 台在线设备,已默认选第一台`)
        : h('div', { style: { fontSize: 11, color: s.faint, marginTop: 6 } }, '暂无在线设备,请先在「模拟器实例」启动模拟器'))),
  )
}

import { Btn, Card, Dropdown, field, label, row, s } from './components.js'
import { IC } from './icons.js'
const { createElement: h } = require('react')

/** The emulator instance card: instance list, start/stop, readiness and manual input. */
export function renderEmulatorCard(p: any): any {
  const { busy, instanceSel, instances, emuTarget, pickInstance, scanEmus, emuStart, emuStop, selInst,
    selTone, selToneColor, checkReady, toggleManual, showManual, showRaw, setShowRaw, setEmuTarget,
    manualSerial, setManualSerial, manualType, setManualType, manualOs, setManualOs, setDevice, emuRaw } = p
  return h(Card, { key: 'emuCard', title: '模拟器实例' },
    h('div', { style: row },
      h('span', { style: label }, '模拟器'),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 } },
        h(Dropdown, {
          value: instanceSel, placeholder: instances.length ? '选择模拟器实例…' : '(先点“扫描可用”)',
          options: instances.map((it) => ({ value: it.name, label: it.name, status: it.status })),
          onChange: pickInstance,
        }),
        h(Btn, { icon: IC.scan, secondary: true, disabled: busy !== '', onClick: scanEmus, title: '列出本机可用的模拟器实例' }, busy === 'scan' ? '扫描中' : '扫描可用')),
      h(Btn, { icon: IC.play, primary: true, disabled: busy !== '' || (!instanceSel && !emuTarget.trim()), onClick: emuStart, title: '启动选中的实例,冷启动较慢' }, busy === 'start' ? '启动中' : '启动'),
      h(Btn, { icon: IC.stop, dangerSolid: true, disabled: busy !== '', onClick: emuStop, title: '停止选中的实例' }, '停止')),
    h('div', { style: row },
      h('span', { style: label }, '状态'),
      // A value, so it reads at the size values read at — it used to sit at hint size beside a 12px
      // button, which made the state of the emulator the smallest thing on its own row.
      selInst ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: selToneColor } },
        h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: selToneColor } }),
        selTone.label) : h('span', { style: { fontSize: 12, color: s.faint } }, '未实例'),
      h('div', { style: { flex: 1 } }),
      h(Btn, { secondary: true, disabled: busy !== '', onClick: checkReady, title: '检测模拟器串号是否已上线' }, '检测就绪'),
      h(Btn, { ghost: true, disabled: busy !== '', onClick: toggleManual, title: showManual ? '收起手动输入' : '自己填设备串号,不走在线设备列表' }, showManual ? '收起手动输入' : '手动输入'),
      h(Btn, { ghost: true, disabled: busy !== '', onClick: () => setShowRaw((v) => !v), title: showRaw ? '收起面板的原始输出' : '展开面板的原始输出,排查时看' }, showRaw ? '收起原始输出' : '原始输出')),
    showManual ? h('div', { key: 'manual', style: { marginTop: 4 } },
      h('div', { style: { ...row, marginBottom: 6 } },
        h('span', { style: { width: 56, fontSize: 12, color: s.muted } }, '实例名'),
        h('input', { style: field, value: emuTarget, placeholder: '如 Pura 90', onChange: (e) => setEmuTarget(e.target.value), spellCheck: false })),
      h('div', { style: { ...row, marginBottom: 6 } },
        h('span', { style: { width: 56, fontSize: 12, color: s.muted } }, '串号'),
        h('input', { style: field, value: manualSerial, placeholder: '如 127.0.0.1:5555', onChange: (e) => setManualSerial(e.target.value), spellCheck: false })),
      h('div', { style: { ...row, marginBottom: 6 } },
        h('span', { style: { width: 56, fontSize: 12, color: s.muted } }, '设备类型'),
        h('input', { style: field, value: manualType, placeholder: '如 phone', onChange: (e) => setManualType(e.target.value), spellCheck: false })),
      h('div', { style: { ...row, marginBottom: 6 } },
        h('span', { style: { width: 56, fontSize: 12, color: s.muted } }, '系统版本'),
        h('input', { style: field, value: manualOs, placeholder: '如 HarmonyOS 6.1.1(24)', onChange: (e) => setManualOs(e.target.value), spellCheck: false })),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 } },
        h(Btn, { secondary: true, disabled: !manualSerial.trim(), onClick: () => setDevice(manualSerial.trim()), title: '把填写的串号设为部署目标设备' }, '用该串号作为部署设备'),
        h('div', { style: { fontSize: 11, color: s.faint } }, '实例名参与启动/停止,串号可一键设为部署设备')))
      : null,
    showRaw && emuRaw ? h('pre', { style: { ...field, maxHeight: 110, overflow: 'auto', margin: '2px 0 0', fontSize: 10, whiteSpace: 'pre-wrap' } }, emuRaw) : null,
  )
}

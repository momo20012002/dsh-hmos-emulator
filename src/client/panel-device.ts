import { Btn, Card, Dropdown, label, row } from './components.js'
import { IC } from './icons.js'
import { DEVICE_PATH_PRESETS, EMU_CONTROLS } from './panel-shared.js'
import { s } from './components.js'
const { createElement: h } = require('react')

/** The device operations card: controls, file transfer and screenshot. */
export function renderDeviceOpsCard(p: any): any {
  const { busy, targetDevice, deviceLabel, instances, showDevOps, setShowDevOps, emuControl, setEmuControl,
    runEmuControl, fileLocal, setFileLocal, scopeCwd, recentLocal, setRecentLocal, pickLocalPath,
    fileRemote, setFileRemote, recentRemote, setRecentRemote, runFileTransfer, takeShot } = p
  const devLabel = (serial) => deviceLabel(instances, serial)
  return h(Card, {
    key: 'devCard',
    title: '设备操作',
    action: h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
      // Ellipsised rather than wrapped: in a narrow sidebar a long device label must not push the card's
      // own title around.
      h('span', { style: { fontSize: 11, color: s.faint, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 150 } }, targetDevice ? devLabel(targetDevice) : '暂无在线设备'),
      h(Btn, {
        ghost: true, onClick: () => setShowDevOps((on) => !on), style: { padding: '2px 8px', fontSize: 12 },
        title: showDevOps ? '收起控制、传输与截图' : '展开控制、传输与截图',
      }, showDevOps ? '收起' : '展开')),
  },
    showDevOps ? [
      // The emulator controls act on the device this panel names, exactly as the deploy does — the CLI
      // takes a serial here as readily as an instance name — so they lead the card: pick one, run it.
      h('div', { key: 'emuControlRow', style: { ...row, marginBottom: 0 } },
        h('span', { style: label }, '控制'),
        h(Dropdown, { value: emuControl, options: EMU_CONTROLS, onChange: setEmuControl }),
        h(Btn, {
          secondary: true, disabled: busy !== '' || !targetDevice, onClick: () => { void runEmuControl() },
          // Same width as the 浏览 button on the row below, so the two stack in one column instead of stepping.
          style: { flex: '0 0 86px', boxSizing: 'border-box' },
          title: '执行选中的设备操作,作用于上方设备',
        }, busy === 'control' ? '执行中' : '执行')),
      // The two ends first, the direction last: a press here submits the pair above, which is why the
      // buttons read as the direction of travel rather than as a mode that has to be picked first.
      h('div', { key: 'fileLocalRow', style: { ...row, marginTop: 8, marginBottom: 0 } },
        h('span', { style: label }, '本地路径'),
        h(Dropdown, {
          editable: true, align: 'left', value: fileLocal,
          placeholder: '相对工作区或绝对路径',
          title: '上传时填要上传的文件,下载时填保存目录',
          options: [
            // An empty field already means the workspace root for a download, so offering it says out loud
            // what the field would otherwise do silently. Not removable: it is not a history entry.
            ...(scopeCwd ? [{ value: scopeCwd, label: scopeCwd, title: scopeCwd }] : []),
            ...recentLocal.filter((p) => p !== scopeCwd)
              .map((p) => ({
                value: p, label: p, title: p,
                onRemove: () => setRecentLocal((prev) => prev.filter((x) => x !== p)),
              })),
          ],
          onChange: setFileLocal,
        }),
        // The shell's chooser picks directories only, so the button says so rather than promising a file.
        h(Btn, {
          icon: IC.folder, secondary: true, disabled: busy !== '', onClick: () => { void pickLocalPath() },
          // Same width as the 执行 button two rows above: the card's row-end buttons form one column.
          style: { flex: '0 0 86px', boxSizing: 'border-box' },
          title: '选择一个本地目录,选完可在路径后补上文件名',
        }, '浏览')),
      h('div', { key: 'fileRemoteRow', style: { ...row, marginTop: 6, marginBottom: 0 } },
        h('span', { style: label }, '设备路径'),
        // The device cannot be listed — devecocli has no such command — so the field carries the device's two
        // folders plus whatever already worked. Editable, because a sandbox path has no enumerable set:
        // pasting one is the case that matters most, and a plain menu would take that away.
        h(Dropdown, {
          editable: true, align: 'left', value: fileRemote,
          placeholder: '/storage/media/100/local/files/Docs/Download/文件名',
          title: '设备上的文件路径,可从下拉选常用目录',
          options: [
            ...DEVICE_PATH_PRESETS.map((p) => ({ value: p, label: p, title: p })),
            ...recentRemote.filter((p) => !DEVICE_PATH_PRESETS.includes(p))
              .map((p) => ({
                value: p, label: p, title: p,
                onRemove: () => setRecentRemote((prev) => prev.filter((x) => x !== p)),
              })),
          ],
          onChange: setFileRemote,
        })),
      // Labelled and left-aligned like the other action rows here (代码修复, 执行): the label already
      // anchors the left end, so the buttons follow it. The 状态 row pushes its buttons right only because
      // something sits to their left — borrowing that shape here is what made the row look orphaned.
      h('div', { key: 'fileActionsRow', style: { ...row, marginTop: 8, marginBottom: 0 } },
        h('span', { style: label }, '传输'),
        h(Btn, {
          secondary: true, disabled: busy !== '' || !targetDevice, onClick: () => { void runFileTransfer('send') },
          title: '把「本地路径」的文件复制到设备上的「设备路径」',
        }, busy === 'file-send' ? '上传中…' : '上传到设备'),
        h(Btn, {
          secondary: true, disabled: busy !== '' || !targetDevice, onClick: () => { void runFileTransfer('recv') },
          title: '把「设备路径」的文件复制到「本地路径」,本地路径留空则保存到工作区根目录',
        }, busy === 'file-recv' ? '下载中…' : '下载到本地')),
      // The screenshot closes the card: it is the thing you reach for once the device is doing what you
      // came for. Outlined and full width, so it never competes with the primary button above.
      h('div', { style: { marginTop: 8 } },
        h(Btn, {
          secondary: true, icon: IC.camera, disabled: busy !== '' || !targetDevice, onClick: takeShot,
          style: { width: '100%' },
          title: '截取当前设备屏幕,图片保存到工作区的 screenshots 目录',
        }, busy === 'shot' ? '截图中…' : '截图当前设备屏幕')),
    ] : null,
  )
}

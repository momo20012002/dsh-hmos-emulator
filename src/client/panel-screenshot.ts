import { Btn, Card, s } from './components.js'
import { shortPath } from './format.js'
const { createElement: h } = require('react')

/** The latest screenshot card: embedded preview with wheel zoom, drag pan and copy-path action. */
export function renderScreenshotCard(p: any): any {
  const { shot, shotView, setShot, setShotView, shotBoxRef, onShotImgDragStart, copied, copyText } = p
  return h(Card, {
    key: 'shotCard', title: '最近截图', style: { marginTop: 12 },
    action: h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
      h('span', { style: { fontSize: 10, color: s.faint } }, `${Math.round(shotView.zoom * 100)}%`),
      h(Btn, { ghost: true, style: { padding: '0 6px', fontSize: 14, lineHeight: 1 }, onClick: () => setShot(null), title: '关闭' }, '×')),
  },
    h('div', {
      ref: shotBoxRef,
      style: {
        background: '#15171d', border: `1px solid ${s.border}`, borderRadius: 8,
        height: 300, overflow: 'hidden', position: 'relative',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      },
    },
      shot.dataUrl
        ? h('img', {
          src: shot.dataUrl, draggable: false,
          onMouseDown: onShotImgDragStart,
          onDoubleClick: () => setShotView({ zoom: 1, x: 0, y: 0 }),
          style: {
            maxWidth: '100%', maxHeight: '100%', borderRadius: 6, userSelect: 'none', cursor: 'grab',
            transform: `translate(${shotView.x}px, ${shotView.y}px) scale(${shotView.zoom})`,
            transformOrigin: 'center center',
          },
        })
        : h('div', { style: { fontSize: 11, color: s.faint, padding: '18px 0' } }, '(预览不可用,文件已保存)')),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 } },
      h('span', {
        title: shot.path,
        style: { flex: 1, minWidth: 0, fontSize: 10, color: s.faint, fontFamily: 'ui-monospace, Consolas, "Courier New", monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      }, shortPath(shot.path)),
      h(Btn, {
        secondary: true,
        style: { padding: '4px 10px', color: copied ? s.ok : s.fg, border: `1px solid ${copied ? s.ok : s.border}` },
        onClick: () => copyText(shot.path),
        title: '复制截图文件的完整路径',
      }, copied ? '已复制 ✓' : '复制路径')),
    shot.dataUrl ? h('div', { style: { fontSize: 10, color: s.faint, marginTop: 6 } }, '滚轮缩放 · 按住拖动平移 · 双击重置') : null,
  )
}

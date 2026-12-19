import { Btn, Card, Dropdown, Icon, field, label, row, s } from './components.js'
import { IC } from './icons.js'
const { createElement: h } = require('react')

/** The application project card: scan root, project and module rows, code checks and fixes. */
export function renderProjectCard(p: any): any {
  const { busy, scanRoot, scanRootEdited, setScanRoot, pickNative, project, projectOptions, setProject,
    runScan, modules, moduleSel, setModuleSel, lsSet, lsModuleKey, runLint, lintReady, sendLint,
    fixReady, lintTitle, lintSec } = p
  return h(Card, { key: 'projCard', title: '应用项目' },
    h('div', { style: row },
      h('span', { style: label }, '查找目录'),
      h('input', {
        style: field, value: scanRoot, placeholder: '默认为当前工作目录',
        onChange: (e) => { scanRootEdited.current = true; setScanRoot(e.target.value) }, spellCheck: false,
      }),
      h(Btn, { icon: IC.folder, secondary: true, disabled: busy !== '', onClick: pickNative, title: '选择一个本地目录作为项目根' }, '浏览')),
    h('div', { style: row },
      h('span', { style: label }, '项目'),
      h(Dropdown, {
        value: project, placeholder: projectOptions.length ? '选择扫描到的项目…' : '扫描后选择项目',
        align: 'left',
        options: projectOptions.map((p) => ({ value: p, label: p })),
        onChange: setProject,
      }),
      h(Btn, { icon: IC.scan, secondary: true, disabled: busy !== '', onClick: () => runScan(), title: '在根目录下(最多 3 层)查找鸿蒙工程' }, busy === 'scan' ? '扫描中' : '扫描')),
    modules.length > 1 ? h('div', { style: row, key: 'moduleRow' },
      h('span', { style: label }, '入口模块'),
      h(Dropdown, { value: moduleSel, placeholder: '选择入口模块', align: 'left', options: modules.map((m) => ({ value: m, label: m })), onChange: (v) => { setModuleSel(v); lsSet(lsModuleKey(project), v) } }),
    ) : null,
    // On-demand project checks (no model-tool schema cost). Details live in tooltips so
    // the panel itself stays free of explanatory clutter.
    h('div', { style: row, key: 'lintRow' },
      h('span', { style: label }, '代码检查'),
      h(Btn, {
        secondary: true, disabled: busy !== '' || !project.trim(),
        onClick: () => runLint('changed'), title: '只检查已跟踪文件的未提交改动(快,新建文件请用「全量检查」)',
      }, busy === 'lint-changed' ? '检查中…' : '检查改动'),
      h(Btn, {
        secondary: true, disabled: busy !== '' || !project.trim(),
        onClick: () => runLint('all'), title: '检查整个项目(较慢)',
      }, busy === 'lint-all' ? '检查中…' : '全量检查'),
      h(Btn, {
        secondary: true, disabled: busy !== '' || !lintReady,
        onClick: sendLint, title: '将最近一次检查结果提供给 AI(发送消息后生效)',
      }, busy === 'lint-send' ? '发送中…' : '发送到对话')),
    // Fixing writes to the source files, so each button unlocks only after the check with the
    // same scope has run: you see what is in range before anything is rewritten.
    h('div', { style: row, key: 'fixRow' },
      h('span', { style: label }, '代码修复'),
      h(Btn, {
        secondary: true, disabled: busy !== '' || !fixReady.changed, onClick: () => runLint('fix'),
        title: fixReady.changed ? '自动修复未提交改动中可修复的告警,无法自动修复的不会列出' : '先点「检查改动」查看范围后才能修复',
      }, busy === 'lint-fix' ? '修复中…' : '自动修复'),
      h(Btn, {
        secondary: true, disabled: busy !== '' || !fixReady.all, onClick: () => runLint('fix-all'),
        title: fixReady.all ? '自动修复整个项目中可修复的告警,无法自动修复的不会列出' : '先点「全量检查」查看范围后才能修复',
      }, busy === 'lint-fix-all' ? '修复中…' : '全量修复')),
    // Live status while a check runs: the linter only writes its report at the end, so the
    // ticking clock is what tells the user it is still working.
    lintTitle ? h('div', {
      key: 'lintProgress',
      style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: s.muted, margin: '-2px 0 8px' },
    },
      h('span', { style: { display: 'inline-flex' } }, h(Icon, { src: IC.clock, size: 12 })),
      `${lintTitle}进行中… 已用时 ${lintSec}s(检查工具在结束时才输出报告)`) : null,
    h('div', { style: { fontSize: 11, color: s.faint, margin: '-2px 0 8px' } }, '需包含 build-profile.json5 的项目根,点「扫描」列出子目录项目,或「浏览」直接选择'),
  )
}

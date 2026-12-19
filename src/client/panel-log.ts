import { Btn, Dropdown, card, field, label, row, s } from './components.js'
import { API, rpc } from './rpc.js'
import { LOG_EXPORT_MAX, LOG_LEVELS, LOG_TIMES, logLine } from './panel-shared.js'
import { ansiRuns, cleanCliLine, exitCodeOf } from './format.js'
const { createElement: h } = require('react')

/** Panel actions for reading, following and exporting device logs. */
export function createLogActions(p: any) {
  const { ctx, targetDevice, logLevel, logBundle, logKeyword, logFrom, logLines, following,
    followCtl, setFollowing, setLogs, setBusy, pushLog, logs } = p

  /**
   * Follow the device log until it is stopped. The panel owns the request: 停止 aborts the fetch, which
   * closes the connection, which is what lets the other side kill the CLI. Lines land in the same box as
   * every other run, one line at a time.
   */
  const toggleFollow = async () => {
    if (following) { followCtl.current?.abort(); return }
    const ctl = new AbortController()
    followCtl.current = ctl
    setFollowing(true)
    pushLog('info', `开始实时监听日志 → ${targetDevice || '运行中的实例'}(点“停止监听”结束)`)
    try {
      const res = await fetch(`${API}/log.follow`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: ctl.signal,
        body: JSON.stringify({
          device: targetDevice || undefined,
          level: logLevel || undefined,
          bundle: logBundle || undefined,
          keyword: logKeyword.trim() || undefined,
          from: logFrom.trim() || undefined,
        }),
      })
      if (res.status !== 200) {
        let msg = `HTTP ${res.status}`
        try { const j = await res.json(); if (j && j.error && j.error.message) msg = j.error.message } catch { /* not JSON */ }
        pushLog('err', `监听失败:${msg}`)
        return
      }
      if (!res.body) { pushLog('err', '宿主未返回可读内容'); return }
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      // A chatty device can push hundreds of lines a second (measured ~775/s on an emulator), and one state
      // update per line locks the render loop — the box would look stuck. Lines are collected here and flushed
      // on a timer, which keeps the scroll smooth and applies the 200-entry cap in one place.
      let pending: { kind: string; text: string }[] = []
      const flush = () => {
        if (pending.length === 0) return
        const batch = pending
        pending = []
        setLogs((prev) => [...prev, ...batch].slice(-200))
      }
      const timer = setInterval(flush, 200)
      // A follow that matches nothing looks identical to a broken one. If the first seconds bring no line at all,
      // say so once — the usual cause is a level filter this device never emits.
      let seen = false
      const quiet = setTimeout(() => {
        if (!seen) pushLog('info', '已开始监听,按当前条件暂时没有日志输出')
      }, 3000)
      const put = (line) => {
        if (!line || exitCodeOf(line) !== null) return
        const clean = cleanCliLine(line)
        if (clean.trim()) { seen = true; pending.push({ kind: 'raw', text: clean }) }
      }
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          const lines = buf.split('\n')
          buf = lines.pop() || ''
          for (const l of lines) put(l.replace(/\r$/, ''))
        }
        if (buf.trim()) put(buf)
        // Show everything that arrived before the closing line.
        flush()
      } finally {
        clearInterval(timer)
        // The quiet warning must not outlive the stream, or a stopped follow would still get its line.
        clearTimeout(quiet)
        // A stop mid-flood still shows what it had: flush is a no-op once the buffer is empty.
        flush()
      }
      pushLog('info', '日志监听已结束')
    } catch (error) {
      // An abort is the user stopping the follow, not a failure to report as one.
      pushLog(ctl.signal.aborted ? 'info' : 'err', ctl.signal.aborted
        ? '已停止监听'
        : `监听失败:${error instanceof Error ? error.message : String(error)}`)
    } finally {
      followCtl.current = null
      setFollowing(false)
    }
  }

  /**
   * The line that opens every read. The box is append-only — deploys, starts and earlier reads share it — so
   * each read says which conditions it ran under, which is what lets an older block be told apart at a glance.
   * The clock comes from the panel's own per-line prefix; printing one here too would show the time twice.
   */
  const readBanner = (device: string, tail: number) => {
    const label = (list: Array<{ value: string; label: string }>, value: string) => list.find((o) => o.value === value)?.label
    const bits = [`${tail} 行`, label(LOG_TIMES, logFrom) ?? logFrom, label(LOG_LEVELS, logLevel) ?? '全部级别']
    if (logBundle.trim()) bits.push(`应用 ${logBundle.trim()}`)
    if (logKeyword.trim()) bits.push(`关键字 ${logKeyword.trim()}`)
    return `— 读取设备日志到调试框(${bits.join(', ')}) @ ${device} —`
  }

  /** One log snapshot, printed where every other run lands. */
  const readLog = async () => {
    setBusy('log')
    try {
      const r = await rpc('log.snapshot', {
        device: targetDevice || undefined,
        level: logLevel || undefined,
        bundle: logBundle || undefined,
        keyword: logKeyword.trim() || undefined,
        from: logFrom.trim() || undefined,
        tail: Number(logLines) || 50,
      })
      pushLog(r.code === 0 ? 'ok' : 'err', `${readBanner(r.device, r.tail)}\n${String(r.output ?? '').trim() ? r.output : '(当前条件没有匹配到日志,可先放宽级别或关键字再试)'}`)
    } catch (error) {
      pushLog('err', `读取设备日志失败:${error instanceof Error ? error.message : String(error)}`)
    } finally { setBusy('') }
  }

  /**
   * Save what the debug box holds. The panel owns the lines — streamed CLI output already collected — so this
   * asks where to put them and lets the host write them there. Escape sequences come off first: they carry the
   * CLI's colours on screen and mean nothing in a text file.
   */
  const exportLog = async () => {
    if (logs.length === 0) { pushLog('err', '调试框暂无日志可导出'); return }
    const ui = ctx.get('uiWorkspace')
    if (!ui || typeof ui.pickDirectory !== 'function') { pushLog('err', '系统目录选择不可用,无法选择保存位置'); return }
    // The picker runs before the busy flag: an open system dialog is not the panel being busy.
    let dir = ''
    try {
      dir = (await ui.pickDirectory()) || ''
    } catch (error) {
      pushLog('err', `选择保存文件夹失败:${error.message}`)
      return
    }
    if (!dir) return
    setBusy('log-export')
    try {
      const text = logs.map((l) => ansiRuns(l.text).map((run) => run.text).join('')).join('\n')
      // The request body is capped, so a very long box exports its tail: the recent part is the useful one.
      const capped = text.length > LOG_EXPORT_MAX
      const v = await rpc('log.export', {
        dir, device: targetDevice || undefined, text: capped ? text.slice(-LOG_EXPORT_MAX) : text,
      })
      pushLog('ok', `调试日志已导出:${v.path}(${v.bytes} 字节${capped ? ',已截取最近部分' : ''})`)
    } catch (error) {
      pushLog('err', `导出调试日志失败:${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy('')
    }
  }

  /**
   * One log, from the device straight to a file. It takes the same conditions as 读取设备日志到调试框 and skips
   * entirely — that is the point: the box keeps only the last 200 lines, so a long log written through it
   * would be a tail. The box gets nothing either, just the line saying where the file landed.
   */
  const exportDeviceLog = async () => {
    const ui = ctx.get('uiWorkspace')
    if (!ui || typeof ui.pickDirectory !== 'function') { pushLog('err', '系统目录选择不可用,无法选择保存位置'); return }
    // The picker runs before the busy flag: an open system dialog is not the panel being busy.
    let dir = ''
    try {
      dir = (await ui.pickDirectory()) || ''
    } catch (error) {
      pushLog('err', `选择保存文件夹失败:${error.message}`)
      return
    }
    if (!dir) return
    setBusy('log-export-device')
    try {
      const r = await rpc('log.snapshot', {
        device: targetDevice || undefined,
        level: logLevel || undefined,
        bundle: logBundle || undefined,
        keyword: logKeyword.trim() || undefined,
        from: logFrom.trim() || undefined,
        tail: Number(logLines) || 50,
      })
      if (r.code !== 0) { pushLog('err', `导出设备日志失败:${r.output}`); return }
      const text = ansiRuns(r.output).map((run) => run.text).join('')
      const capped = text.length > LOG_EXPORT_MAX
      const v = await rpc('log.export', {
        dir, device: targetDevice || undefined, text: capped ? text.slice(-LOG_EXPORT_MAX) : text,
      })
      pushLog('ok', `设备日志已导出:${v.path}(${v.bytes} 字节${capped ? ',已截取最近部分' : ''})`)
    } catch (error) {
      pushLog('err', `导出设备日志失败:${error instanceof Error ? error.message : String(error)}`)
    } finally { setBusy('') }
  }

  return { toggleFollow, readLog, exportLog, exportDeviceLog }
}

/** The debug output card: log filters, live follow, snapshot actions and the log box. */
export function renderLogCard(p: any): any {
  const { busy, logs, exportLog, clearLogs, logBundle, setLogBundle, logKeyword, setLogKeyword,
    logLevel, setLogLevel, following, toggleFollow, logLines, setLogLines, logFrom, setLogFrom,
    readLog, exportDeviceLog, logBox } = p
  return h('div', { key: 'logWrap', style: { ...card, marginTop: 4, padding: 8, marginBottom: 0 } },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' } },
      h('span', { style: { fontSize: 13, fontWeight: 600, color: s.fg } }, '调试输出'),
      h('div', { style: { flex: 1 } }),
      // The header holds the two actions that are about the box itself rather than about the device: save what it
      // holds, and clear it. The reset stays rightmost, where the one press that cannot be undone belongs.
      h(Btn, {
        ghost: true, disabled: busy !== '' || logs.length === 0, onClick: () => { void exportLog() },
        style: { padding: '2px 8px', fontSize: 12 },
        title: '把下方调试框当前内容保存为文本文件,点击后选择保存文件夹',
      }, busy === 'log-export' ? '导出中…' : '导出调试日志'),
      h(Btn, {
        ghost: true, disabled: logs.length === 0, onClick: clearLogs, style: { padding: '2px 8px', fontSize: 12 },
        title: '清空下方日志显示,已导出的文件不受影响',
      }, '清空')),
    // The conditions are always on show: the actions that use them now sit inside this block, and a folded
    // block would leave the card without any way to read a log.
    h('div', { style: { marginBottom: 6 } },
      // A labelled form rather than placeholders: a value has to keep saying what it is once the hint is
      // gone, the same fix the transfer paths got.
      h('div', { style: { fontSize: 11, color: s.muted, marginBottom: 4 } }, '筛选条件'),
      h('div', { style: { ...row, marginBottom: 6 } },
        h('span', { style: label }, '应用'),
        h('input', {
          style: field, value: logBundle, placeholder: '如 com.example.app',
          title: '只保留该应用的日志,填应用的包名',
          onChange: (e) => setLogBundle(e.target.value), spellCheck: false,
        })),
      h('div', { style: { ...row, marginBottom: 6 } },
        h('span', { style: label }, '关键字'),
        h('input', {
          style: field, value: logKeyword, placeholder: '包含该词',
          title: '只保留包含该关键字的日志行',
          onChange: (e) => setLogKeyword(e.target.value), spellCheck: false,
        }),
        // The level closes this row: it narrows the same lines the keyword does, so the two read as one
        // filter. A list rather than a switch, so the next level this CLI grows is one more option.
        h('div', { style: { flex: '0 0 auto', width: 96 } },
          h(Dropdown, {
            value: logLevel, placeholder: '全部级别',
            options: LOG_LEVELS,
            onChange: setLogLevel,
          })),
        // The live toggle closes this row, right of the level: 实时监听 and 停止监听 are the same length, so the
        // row cannot shift when it flips, and the row of data actions below keeps its two even halves.
        h(Btn, {
          primary: true, disabled: busy !== '', onClick: () => { void toggleFollow() }, style: { flex: '0 0 auto' },
          title: following ? '停止监听,并结束设备侧的日志流' : '实时监听设备日志:按上面的条件,最长 30 分钟,再点一次停止',
        }, following ? '停止监听' : '实时监听')),
      // Each parameter sits on the row of the action it decides, labelled on the left like the two above: the
      // count belongs to the one-shot read, the start belongs to the follow (where it reads as "backfill from
      // here"). Both rows keep the button at full width, so 实时监听 turning into 停止监听 cannot shift it.
      h('div', { style: { ...row, marginBottom: 6 } },
        h('span', { style: label }, '读取行数'),
        // 112 wide like the start dropdown below, and border-box for it: the two parameters then end on the same
        // vertical line, which is what lines their buttons up too.
        h('input', {
          style: { ...field, boxSizing: 'border-box', width: 112, flex: '0 0 auto', textAlign: 'center' }, value: logLines,
          placeholder: '50', title: '一次读取最后多少行',
          onChange: (e) => setLogLines(e.target.value), spellCheck: false,
        }),
        // The start sits on this row because these are the actions it narrows: it decides how far back a read
        // reaches. The follow takes it as its backfill point, which its own tooltip says.
        h('span', { style: { fontSize: 11, color: s.muted } }, '起始时间'),
        h('div', { style: { flex: '0 0 auto', width: 112 }, title: '读取与导出取这段时间内的日志,实时监听先补这段时间的历史再持续输出' },
          h(Dropdown, {
            value: logFrom, placeholder: logFrom || LOG_TIMES[0].label,
            options: LOG_TIMES,
            onChange: setLogFrom,
          })),
        h(Btn, {
          primary: true, disabled: busy !== '' || following, onClick: () => { void readLog() }, style: { flex: 1 },
          title: '按上面的条件取最后 N 行,只读一次,不会持续输出',
        }, busy === 'log' ? '读取中…' : '读取设备日志到调试框'),
        h(Btn, {
          primary: true, disabled: busy !== '' || following, onClick: () => { void exportDeviceLog() },
          style: { flex: 1 },
          title: '取回的日志只写成文件,不写入下方调试框',
        }, busy === 'log-export-device' ? '导出中…' : '导出设备日志到文件')),
    ),
    h('pre', {
      key: 'logbox', ref: logBox, style: {
        ...field, maxHeight: 220, overflow: 'auto', margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontFamily: 'ui-monospace, Consolas, "Courier New", monospace', fontSize: 11,
      },
    }, logs.length === 0
      ? '(构建、部署与设备日志将在此显示)'
      // Each entry renders as styled runs, so a CLI's own colour survives into the log.
      : logs.map((l, i) => h('div', { key: i, style: logLine(l.kind) },
        ansiRuns(l.text).map((run, at) => h('span', {
          key: at,
          style: { color: run.color, fontWeight: run.bold ? 600 : undefined },
        }, run.text))))),
  )
}

import { API, rpc } from './rpc.js'
import { s } from './components.js'
import { Ctx } from './ctx.js'
import { mountStatus, subscribeMount, switchMount } from './mount.js'
import { LINT_TITLES, cleanCliLine, exitCodeOf, fmtDur, lintStatusLine } from './format.js'
import { notices, ACTION_PREFIX } from './notice.js'
import { deviceLabel, keepScannedProject, mountSwitchTitle, pickDevice, pickModule, statusTone } from './view-model.js'
import { EMU_CONTROLS, LOG_TIMES, RECENT_PATH_MAX, betterBuild, channelStore, emuControlLabel } from './panel-shared.js'
import { renderHeader } from './panel-header.js'
import { renderEmulatorCard } from './panel-emulator.js'
import { renderProjectCard } from './panel-project.js'
import { renderDeployCard } from './panel-deploy.js'
import { renderDeviceOpsCard } from './panel-device.js'
import { createLogActions, renderLogCard } from './panel-log.js'
import { renderScreenshotCard } from './panel-screenshot.js'
export const { createElement: h, useEffect, useRef, useState } = require('react')
export { logLine, warnBox, mountDetail, mountSwitchNote } from './panel-shared.js'
// Keep the last screenshot in module scope so it survives a panel remount.
export let lastShot = null

export function Panel(props: { scope?: { sessionId?: string; cwd?: string }; ctx: Ctx }) {
  const { scope, ctx } = props
  // Persist the last selection (project / scan dir / instance / module) to avoid re-picking.
  const LS_PREFIX = 'dsh-hmos-emulator:'
  const lsGet = (k) => { try { return localStorage.getItem(LS_PREFIX + k) || '' } catch { return '' } }
  const lsSet = (k, v) => { try { localStorage.setItem(LS_PREFIX + k, v) } catch { /* ignore */ } }
  // The last toolchain / instance / device answers are cached too, so the panel paints them
  // immediately and only refreshes them in the background — each probe costs a devecocli spawn.
  const lsGetJson = (k) => { try { const raw = lsGet(k); return raw ? JSON.parse(raw) : undefined } catch { return undefined } }
  const lsSetJson = (k, v) => { try { localStorage.setItem(LS_PREFIX + k, JSON.stringify(v)) } catch { /* ignore */ } }
  // localStorage is shared by every session of this origin, but a scan root and a project
  // belong to one workspace: keyed per session, so opening another session does not restore
  // the previous workspace's selection instead of its own.
  const lsSessionKey = (k) => ((scope && scope.sessionId) ? `${k}:${scope.sessionId}` : k)
  // An entry module name only means something inside the project it came from.
  const lsModuleKey = (p) => (p ? `module:${p}` : 'module')
  const [tc, setTc] = useState(() => lsGetJson('toolchain') || null)
  const [tcMsg, setTcMsg] = useState('')
  const [project, setProject] = useState(() => lsGet(lsSessionKey('project')))
  // Default the scan root to the session working directory. scope.cwd is optional and arrives
  // with the session list summary, so it is also applied later by the effect below.
  const [scanRoot, setScanRoot] = useState(() => lsGet(lsSessionKey('scanRoot')) || (scope && scope.cwd) || '')
  const scopeCwd = (scope && scope.cwd) || ''
  // Once the user types or picks a directory, the workspace default must not overwrite it.
  const scanRootEdited = useRef(false)
  const [projectOptions, setProjectOptions] = useState([])
  const [modules, setModules] = useState([])
  const [moduleSel, setModuleSel] = useState(() => lsGet(lsModuleKey(project)))
  // Build options: stop after the build, or remove what the last build produced. Both are remembered,
  // because a choice about how to build is the same choice on the next visit.
  // What the big button will do. One value, so the button can always name the action it runs; the older
  // boolean is only read once, to keep a panel that had "只构建" switched on from losing that choice.
  const [deployAction, setDeployAction] = useState(() => {
    const saved = lsGet('deployAction')
    return saved === 'build' || saved === 'clean' ? saved : (lsGet('buildOnly') === '1' ? 'build' : 'run')
  })
  // Device log snapshot: what to ask for, remembered like the other panel choices — and, like the project
  // itself, remembered per session: a keyword or bundle name from another workspace narrows the wrong thing.
  const [logLevel, setLogLevel] = useState(() => lsGet(lsSessionKey('logLevel')))
  const [logBundle, setLogBundle] = useState(() => lsGet(lsSessionKey('logBundle')))
  const [logKeyword, setLogKeyword] = useState(() => lsGet(lsSessionKey('logKeyword')))
  // An offset back from now ("5m"), which is what the CLI's --from takes — not a clock time.
  const [logFrom, setLogFrom] = useState(() => lsGet(lsSessionKey('logFrom')) || LOG_TIMES[0].value)
  const [logLines, setLogLines] = useState(() => lsGet(lsSessionKey('logLines')) || '50')
  // Following ends only when someone ends it, so the panel holds the request that owns it.
  const followCtl = useRef(null)
  // A panel that goes away must not leave the device streaming: unmount ends any live follow.
  useEffect(() => () => { followCtl.current?.abort() }, [])
  const [following, setFollowing] = useState(false)
  // Narrowing a log happens in the card's own conditions block, which is always on show, so there is
  // nothing to fold and no state to remember.
  const [emuRaw, setEmuRaw] = useState(() => { const cached = lsGetJson('emuRaw'); return typeof cached === 'string' ? cached : '' })
  const [emuTarget, setEmuTarget] = useState('')
  const [instances, setInstances] = useState(() => lsGetJson('instances') || [])
  const [instanceSel, setInstanceSel] = useState(() => lsGet('instance'))
  // Which emulator control the dropdown is on: remembered like the other panel choices, so a repeated
  // action (say, several volume steps) does not need re-picking after a reload.
  const [emuControl, setEmuControl] = useState(() => lsGet('emuControl') || EMU_CONTROLS[0].value)
  // The file transfer's two ends, remembered like the other panel choices: pushing the same file twice,
  // or pulling from the same directory again, is the common case. There is no direction state — the two
  // buttons are the direction, which is what lets each field keep one meaning for good. Per session, because
  // a relative local path belongs to the workspace it was typed in: carrying it across would resolve it
  // against a root the user never chose.
  const [fileLocal, setFileLocal] = useState(() => lsGet(lsSessionKey('fileLocal')))
  const [fileRemote, setFileRemote] = useState(() => lsGet(lsSessionKey('fileRemote')))
  // Device paths that worked, newest first. devecocli cannot list the device, so this is what keeps a
  // sandbox path from having to be typed from memory every time.
  const [recentRemote, setRecentRemote] = useState(() => {
    const cached = lsGetJson('recentRemote')
    return Array.isArray(cached) ? cached.filter((p) => typeof p === 'string' && p !== '') : []
  })
  // The same for the local end: a workspace path is easier to pick back up than to retype, and the field
  // stays typeable for everything the list does not hold.
  const [recentLocal, setRecentLocal] = useState(() => {
    const cached = lsGetJson('recentLocal')
    return Array.isArray(cached) ? cached.filter((p) => typeof p === 'string' && p !== '') : []
  })
  // The operation card folds: its rows are reached far less often than the deploy, and folding keeps the
  // panel short. Collapsed until asked for, and the choice is remembered like the other panel switches.
  const [showDevOps, setShowDevOps] = useState(() => lsGet('showDevOps') === '1')
  const [shot, setShotState] = useState(lastShot)
  // Its own flag, not the screenshot card's: two copy controls on screen must not light each other up. One per
  // command row, for the same reason.
  const [copied, setCopied] = useState(false)
  const [loginCopied, setLoginCopied] = useState(false)
  const [logoutCopied, setLogoutCopied] = useState(false)
  // The pending release of each command row's press flag. Held in a ref so a new press can cancel it: an
  // instant release proved too quick to read, and a stale timer must never clear a fresh hold.
  const loginHold = useRef(null)
  const logoutHold = useRef(null)
  /** The screenshot card's "已复制 ✓" hold: tracked so a second copy restarts it instead of being cut short. */
  const copyHold = useRef(null)
  const press = (set, timer) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    set(true)
  }
  const release = (set, timer) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => set(false), 200)
  }
  const [lintReady, setLintReady] = useState(false)
  // Fix buttons stay locked until the matching check has shown what is in scope.
  const [fixReady, setFixReady] = useState({ changed: false, all: false })
  const [lintSec, setLintSec] = useState(0)
  // Which sidebar carries this panel. mount.ts owns the registration; the switch below only asks
  // for a move and shows what happened, including a refusal that leaves the request unchanged.
  const [mount, setMount] = useState(() => mountStatus())
  const [showMount, setShowMount] = useState(false)
  // Which channel the 更新 button installs from. '' follows the installed build; an explicit choice
  // is a set-once preference, so it sits behind the gear next to the mount switch.
  const [channelChoice, setChannelChoice] = useState(() => channelStore.getSnapshot())
  /** This panel's root node: what the version check's banner centers over. */
  const panelRef = useRef(null)
  /** This panel instance's token for the shared notice store; see `notices.own`. */
  const owner = useRef({}).current
  const cliChannel = channelChoice === 'stable' || channelChoice === 'latest'
    ? channelChoice
    : ((tc && tc.devecoCliChannel) || 'latest')
  const pickCliChannel = (next) => { setChannelChoice(next); channelStore.set(next) }
  useEffect(() => subscribeMount(() => setMount(mountStatus())), [])
  // One diagnostic line: which host services this page publishes right now, and whether the switch has a
  // dialog to ask in. A greyed half and a confirmation that looks unlike the expected one are both
  // derived from exactly these facts, so such a report arrives with its cause.
  useEffect(() => {
    const svc = mount.services
    const build = betterBuild(ctx)
    pushLog('info', `挂载探测:slots=${svc.slots ? '有' : '无'} sidebarRightTabs=${svc.tabs ? '有' : '无'} betterSidebar=${svc.better ? `有${build === '' ? '' : `@${build}`}` : '无'}`)
  }, [])
  const pickMount = (mode) => {
    const result = switchMount(ctx, mode)
    // A switch that is turned down says so in the banner — the one surface this panel reports in — and
    // that banner fades on its own, because a refusal needs no action.
    if (!result.ok) notices.say({ text: result.reason, tone: 'warning' })
    setMount(mountStatus())
  }
  /**
   * Carry out the switch the confirmation was asked about: the dialog's 切换 and the banner's action
   * both end here.
   */
  /**
   * Ask before moving the panel, or answer why the pick cannot be honoured.
   *
   * The question goes to the shell's dialog when this host publishes one, and to its banner when it does
   * not — the banner is where this panel already reports, and a standing question there is dismissed by
   * the same click outside that closes a popover, so the cancel needs no button of its own. A host this
   * deployment cannot provide is answered by the banner too, and that one fades by itself.
   * @param next - the host the user picked.
   */
  const askMount = (next) => {
    if (next === mount.effective) return
    if (!(next === 'native' ? mount.nativeReady : mount.betterReady)) {
      // Refused now rather than after the click: the reason belongs to the moment the user asked, and a
      // host that cannot take the panel is never recorded as the choice. The switch produces that reason
      // itself, in one place.
      pickMount(next)
      return
    }
    notices.say({
      text: mountSwitchTitle(next, betterBuild(ctx)),
      action: { prefix: ACTION_PREFIX, label: '切换' },
      persist: true,
    }, () => { setShowMount(false); pickMount(next) })
  }
  // Screenshot viewport: zoom and pan share one atomic state (cursor-anchored zoom updates both).
  const [shotView, setShotView] = useState({ zoom: 1, x: 0, y: 0 })
  const shotBoxRef = useRef(null)
  // Update the module cache together with the state so a remount can restore it.
  const setShot = (v) => { lastShot = v; setShotState(v) }
  const [showRaw, setShowRaw] = useState(false)
  const [showManual, setShowManual] = useState(false)
  const [manualSerial, setManualSerial] = useState('')
  const [manualType, setManualType] = useState('')
  const [manualOs, setManualOs] = useState('')
  const selInst = instances.find((it) => it.name === instanceSel)
  const selTone = statusTone(selInst?.status)
  const selToneColor = selTone.tone === 'ok' ? s.ok : s.danger
  const toggleManual = () => {
    const next = !showManual
    setShowManual(next)
    if (next && selInst) {
      setEmuTarget((v) => v || selInst.name || '')
      setManualSerial((v) => v || selInst.serial || '')
      setManualType((v) => v || selInst.deviceType || '')
      setManualOs((v) => v || selInst.osVersion || '')
    }
  }
  const [devices, setDevices] = useState(() => lsGetJson('devices') || [])
  const [device, setDevice] = useState('')
  // Deploy target: an explicit pick (auto/manual/device dropdown) wins, else the instance serial.
  const targetDevice = device || (selInst && selInst.serial) || ''
  const [busy, setBusy] = useState('')
  // Label of the check running right now ('' when none), used by the live progress line.
  const lintMode = busy.startsWith('lint-') ? busy.slice(5) : ''
  const lintTitle = LINT_TITLES[lintMode] || ''
  const [logs, setLogs] = useState([])
  const logBox = useRef(null)

  const pushLog = (kind, text) => {
    // Stored raw: the renderer turns the CLI's colour escapes into styled runs, so a tool that
    // colours its progress shows those colours instead of a stray `[36m`.
    const line = `${new Date().toLocaleTimeString()} ${String(text)}`
    setLogs((prev) => [...prev.slice(-200), { kind, text: line }])
  }
  const clearLogs = () => setLogs([])

  useEffect(() => {
    const box = logBox.current
    // Only follow when the view is already at the bottom. A flush can add hundreds of lines, and a
    // follow peaks around 775 lines a second, so sticking unconditionally would make history unreadable.
    if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 40) box.scrollTop = box.scrollHeight
  }, [logs])

  /**
   * The three start-up reads each apply their own result the moment it lands, so the panel paints
   * as answers arrive. Awaiting all three together keeps it blank until the slowest returns, and
   * every devecocli spawn costs ~0.6 s (mostly Node startup, more when three run at once).
   * `force` re-probes the toolchain (the cache in the host is what makes this cheap).
   */
  const refresh = async (force = false) => {
    // Any running action owns the busy flag: a refresh started over one would clear it when it finished and
    // silently re-enable every control that gates on it (a second deploy could then be launched).
    if (busy) return
    setBusy('refresh')
    const toolchain = rpc('toolchain', force ? { refresh: true } : undefined)
      .then((value) => {
        setTc(value)
        setTcMsg('')
        lsSetJson('toolchain', value)
        pushLog('info', '已刷新:工具链就绪' + (value.devecoCliJs ? '' : '(devecocli 未找到)'))
      })
      .catch((error) => {
        setTcMsg(error.message)
        pushLog('err', `工具链查询失败:${error.message}`)
      })
    const emuRead = rpc('emu.list')
      .then((emu) => {
        setEmuRaw(emu.raw || '(空)')
        lsSetJson('emuRaw', emu.raw || '(空)')
        const list = emu.instances || []
        lsSetJson('instances', list)
        setInstances(list)
        // The selection is resolved from the list just fetched, not from `instances`, which
        // still holds this render's value: looking the instance up there misses its serial and
        // silently falls back to the first device whenever more than one is online.
        setInstanceSel((prev) => prev || list[0]?.name || '')
        return list
      })
      .catch((error) => { setEmuRaw(`获取失败:${error.message}`); return [] })
    const deviceRead = rpc('devices')
      .then((dev) => {
        const list = dev.devices || []
        lsSetJson('devices', list)
        setDevices(list)
        return list
      })
      .catch(() => [])
    try {
      const [list, devList] = await Promise.all([emuRead, deviceRead])
      const selName = instanceSel || list[0]?.name || ''
      if (devList.length) setDevice(pickDevice(devList, list.find((it) => it.name === selName)?.serial))
      await toolchain
    } finally {
      setBusy('')
    }
  }

  const mounted = useRef(false)
  useEffect(() => {
    if (mounted.current) return
    mounted.current = true
    refresh()
  }, [])
  // A check prints nothing until it is done (codelinter buffers its whole run), so
  // the panel runs its own clock to show the work is still going on.
  useEffect(() => {
    if (!busy.startsWith('lint-')) return undefined
    const t0 = Date.now()
    setLintSec(0)
    const id = setInterval(() => setLintSec(Math.floor((Date.now() - t0) / 1000)), 1000)
    return () => clearInterval(id)
  }, [busy])
  // Restore the persisted selection when the panel opens again.
  useEffect(() => {
    lsSet(lsSessionKey('project'), project)
    lsSet(lsSessionKey('scanRoot'), scanRoot)
    lsSet('instance', instanceSel)
    lsSet('emuControl', emuControl)
    lsSet(lsSessionKey('fileLocal'), fileLocal)
    lsSet(lsSessionKey('fileRemote'), fileRemote)
    lsSetJson('recentRemote', recentRemote)
    lsSetJson('recentLocal', recentLocal)
    lsSet('showDevOps', showDevOps ? '1' : '0')
    // The entry module is stored where it is decided, not here: this effect runs on a project switch with
    // the previous project's module still in state, which would overwrite the incoming project's memory.
    lsSet('deployAction', deployAction)
    lsSet(lsSessionKey('logLevel'), logLevel)
    lsSet(lsSessionKey('logBundle'), logBundle)
    lsSet(lsSessionKey('logKeyword'), logKeyword)
    lsSet(lsSessionKey('logFrom'), logFrom)
    lsSet(lsSessionKey('logLines'), logLines)
  }, [project, scanRoot, instanceSel, emuControl, fileLocal, fileRemote, recentRemote, recentLocal, showDevOps, deployAction, logLevel, logBundle, logKeyword, logFrom, logLines])
  // Fill the scan root from the session working directory as soon as it is known: it is an
  // optional field of the tab's scope, so on a fresh panel it can still be undefined while the
  // panel is already rendered.
  useEffect(() => {
    if (!scopeCwd || scanRootEdited.current) return
    setScanRoot((prev) => prev || scopeCwd)
  }, [scopeCwd])
  // Opening the panel with the directory already known should not leave the project row on its
  // "扫描后选择项目" placeholder until someone clicks "扫描" — the panel does that first scan
  // itself. The signal is the empty option list, not an empty selection: a restored project has
  // no option to render yet, so gating on the selection alone left the row on the placeholder
  // and never scanned. Once per directory.
  const autoScanRoot = useRef('')
  useEffect(() => {
    const root = scanRoot.trim()
    if (!root || autoScanRoot.current === root || projectOptions.length > 0) return
    autoScanRoot.current = root
    runScan(true)
  }, [scanRoot, projectOptions.length])
  // A check authorizes fixing only that same project, so switching project locks both again —
  // and the cached check result stops being deliverable, since it describes the old project.
  useEffect(() => {
    setFixReady({ changed: false, all: false })
    setLintReady(false)
  }, [project])
  // Load the selected project's entry modules whenever the selection changes, including the
  // restored one on mount: without this the module row kept the previous project's names and
  // the deploy could carry a module this project does not have.
  useEffect(() => {
    if (project) loadProjectInfo(project)
  }, [project])
  // Screenshot preview: wheel zoom anchored at the cursor. A non-passive listener is
  // required, otherwise the panel would scroll while zooming.
  useEffect(() => {
    const el = shotBoxRef.current
    if (!el || !shot) return
    const onWheel = (e) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      // cursor position relative to the box center
      const mx = e.clientX - rect.left - rect.width / 2
      const my = e.clientY - rect.top - rect.height / 2
      setShotView((v) => {
        const zoom = Math.min(4, Math.max(0.25, Math.round(v.zoom * (e.deltaY < 0 ? 1.1 : 0.9) * 100) / 100))
        const k = zoom / v.zoom
        // keep the image point under the cursor fixed: offset' = m*(1-k) + k*offset
        return { zoom, x: mx * (1 - k) + k * v.x, y: my * (1 - k) + k * v.y }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [shot])

  // ── Project selection ───────────────────────────────────────────────
  // Use the host-native directory picker. The button sits on the scan-root row, so the picked
  // directory goes there; the project row then follows the same rule as the scan button: the
  // directory itself when it is a project root, otherwise the first project found inside it.
  // (The dropdown can only render a value it has an option for, so the option is set with it.)
  const pickNative = async () => {
    setBusy('browse')
    try {
      const ui = ctx.get('uiWorkspace')
      if (ui && typeof ui.pickDirectory === 'function') {
        const p = await ui.pickDirectory()
        if (!p) return
        scanRootEdited.current = true
        setScanRoot(p)
        pushLog('ok', `已设置查找目录:${p}`)
        const info = await loadProjectInfo(p)
        if (info && info.isProject) {
          setProject(p)
          setProjectOptions((prev) => (prev.includes(p) ? prev : [p, ...prev]))
          pushLog('ok', `该目录是鸿蒙工程,已选中项目:${p}`)
        } else {
          await scanInto(p)
        }
      } else {
        pushLog('err', '系统目录选择不可用,请用「扫描」或直接粘贴路径')
      }
    } catch (error) {
      pushLog('err', `系统选择失败:${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy('')
    }
  }
  // Scan a root for projects and fill the project dropdown. Shared by the scan and browse
  // buttons, so picking a directory that merely contains projects refreshes the project row.
  const scanInto = async (root, keepSelection = false) => {
    const value = await rpc('scan', { root })
    const found = value.projects || []
    setProjectOptions(found)
    if (found.length) {
      const keep = keepScannedProject(found, project, keepSelection)
      setProject(keep)
      pushLog('info', `扫描「${value.root}」发现 ${found.length} 个项目,已选中 ${keep}`)
    } else {
      setModules([]); setModuleSel('')
      pushLog('info', `“${value.root}”下(≤3 层)未发现鸿蒙项目`)
    }
    return found
  }
  const runScan = async (keepSelection = false) => {
    const root = scanRoot.trim()
    if (!root) { pushLog('err', '请先填写扫描目录'); return }
    setBusy('scan')
    try {
      await scanInto(root, keepSelection)
    } catch (error) {
      pushLog('err', `扫描失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }
  // Read a directory's project info (entry modules feed --module when deploying).
  // Returns null only when the host rejects the path — whether the directory really is a
  // project root is `info.isProject`, because readModules() answers [] for any other folder.
  const loadProjectInfo = async (proj) => {
    if (!proj) return null
    try {
      const info = await rpc('project.info', { projectPath: proj })
      const mods = info.modules || []
      setModules(mods)
      const remembered = lsGet(lsModuleKey(proj))
      const picked = pickModule(mods, remembered)
      // Remember what this project actually resolved to, including a fallback whose remembered name is gone.
      if (picked) lsSet(lsModuleKey(proj), picked)
      setModuleSel(() => picked)
      return info
    } catch { return null /* a module read failure must not block the flow */ }
  }
  // Project code check (DevEco Code Linter). Scope: changed / all. Fix: fix / fix-all.
  const runLint = async (mode) => {
    const p = project.trim()
    if (!p) { pushLog('err', '请先在“应用项目”选择项目'); return }
    const title = LINT_TITLES[mode]
    const t0 = Date.now()
    setBusy(`lint-${mode}`)
    pushLog('info', `[代码检查] ${title}开始:${p}`)
    if (mode.startsWith('fix')) pushLog('info', '[代码检查] 修复结束后会自动复检一次,总耗时约为单次检查的两倍')
    try {
      const v = await rpc('check.lint', { projectPath: p, mode })
      const line = lintStatusLine(v)
      pushLog(v.empty ? 'info' : v.ok ? 'ok' : 'err', `[代码检查] ${title}完成 — ${line} · 用时 ${fmtDur(Date.now() - t0)}`)
      if (v.text && v.empty !== true) pushLog('raw', v.text)
      setLintReady(v.empty !== true)
      // A check unlocks the fix button with the same scope; a run with nothing in scope does not.
      if (mode === 'changed') setFixReady((r) => ({ ...r, changed: v.empty !== true }))
      if (mode === 'all') setFixReady((r) => ({ ...r, all: true }))
    } catch (error) {
      pushLog('err', `[代码检查] ${title}失败:${error.message}(用时 ${fmtDur(Date.now() - t0)})`)
    } finally {
      setBusy('')
    }
  }
  // Send the cached check result to the AI on demand (nothing is sent automatically).
  const sendLint = async () => {
    if (!lintReady) { pushLog('err', '尚未生成检查结果,请先执行代码检查'); return }
    setBusy('lint-send')
    try {
      // The session id tells the host which conversation may consume the notice, so a result
      // produced here can never surface in another session's prompt.
      await rpc('lint.notify', { sessionId: (scope && scope.sessionId) || '' })
      pushLog('ok', '检查结果已就绪:发送一条消息后 AI 即可读取')
    } catch (error) {
      pushLog('err', `检查结果提交失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }

  // ── Emulator / deploy actions ───────────────────────────────────────
  // Selecting an instance refetches its state so the deploy target follows its serial; the
  // cached instances may still hold a null serial when the emulator was started afterwards.
  const pickInstance = async (name) => {
    setInstanceSel(name)
    try {
      const v = await rpc('emu.list')
      const list = v.instances || []
      setInstances(list)
      const serial = list.find((it) => it.name === name)?.serial
      if (serial) setDevice(serial)
      else pushLog('info', `${name} 未运行(先点“启动”),当前设备保持 ${device || '无'}`)
    } catch (error) {
      pushLog('err', `同步模拟器状态失败:${error.message}`)
    }
  }
  // Device dropdown: pick a deploy device and sync the instance dropdown when it is known.
  const pickDeviceTarget = (serial) => {
    setDevice(serial)
    const name = instances.find((it) => it.serial === serial)?.name
    if (name) setInstanceSel(name)
  }
  const scanEmus = async () => {
    if (busy === 'scan') return
    setBusy('scan')
    try {
      const [v, dev] = await Promise.all([rpc('emu.list'), rpc('devices')])
      const list = v.instances || []
      setInstances(list)
      setEmuRaw(v.raw || '')
      const first = list[0]
      const selName = instanceSel || (first ? first.name : '')
      if (first) setInstanceSel((prev) => prev || first.name)
      else pushLog('info', '未扫描到可用模拟器实例(可在 DevEco Device Manager 创建,若报授权请先在终端执行 devecocli emulator license accept)')
      // Scanning also refreshes online devices and selects the serial of the chosen instance.
      const devList = dev.devices || []
      setDevices(devList)
      const selSerial = list.find((it) => it.name === selName)?.serial
      if (devList.length) setDevice(pickDevice(devList, selSerial))
    } catch (error) {
      pushLog('err', `扫描失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }
  // Refresh instances and devices after start/stop so the badge and target stay current.
  const refreshInstAndDev = async () => {
    try {
      const [e, d] = await Promise.all([rpc('emu.list'), rpc('devices')])
      setInstances(e.instances || [])
      setEmuRaw(e.raw || '')
      setDevices(d.devices || [])
    } catch { /* silent */ }
  }
  const emuStart = async () => {
    const target = instanceSel || emuTarget.trim()
    if (!target) { pushLog('err', '请先点“扫描可用”并选择实例,或手动输入实例名'); return }
    setBusy('start')
    // Cold boot takes 1-2 minutes: log progress every 15s so it does not look stuck.
    const tick = setInterval(() => pushLog('info', '仍在等待设备上线…'), 15000)
    try {
      const value = await rpc('emu.start', { name: target })
      pushLog(value.code === 0 ? 'ok' : 'err', `启动模拟器[${target}] 退出码=${value.code ?? '-'}\n${value.output}`)
      if (value.code === 0) {
        // The host already waited for the device: switch to it when ready.
        if (value.ready && value.serial) {
          pushLog('ok', `设备已就绪:${value.serial}`)
          setDevice(value.serial)
        } else {
          pushLog('info', '启动命令已返回,但设备尚未上线(可稍后点“检测就绪”)')
        }
        await refreshInstAndDev()
      }
    } catch (error) {
      pushLog('err', `启动失败:${error.message}`)
    } finally {
      clearInterval(tick)
      setBusy('')
    }
  }
  const emuStop = async () => {
    const target = instanceSel || emuTarget.trim()
    if (!target) { pushLog('err', '请先选择实例或输入名称/串号'); return }
    setBusy('stop')
    try {
      const value = await rpc('emu.stop', { target })
      pushLog(value.code === 0 ? 'ok' : 'err', `停止模拟器[${target}] 退出码=${value.code ?? '-'}\n${value.output}`)
      if (value.code === 0) await refreshInstAndDev()
    } catch (error) {
      pushLog('err', `停止失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }
  /**
   * One emulator control. Nothing has to be typed in for these three verbs, which is what makes them a
   * dropdown in the first place: the choice names the whole request, and the button runs it. The target
   * is the device the card names, so the control acts on exactly what the row above shows — which also
   * means it waits for the same thing the screenshot does, a device that is online.
   */
  const runEmuControl = async () => {
    const target = targetDevice || ''
    if (!target) { pushLog('err', '暂无在线设备,请先启动模拟器'); return }
    const [action, direction] = emuControl.split(':')
    const named = emuControlLabel(emuControl)
    setBusy('control')
    try {
      const value = await rpc('emu.control', { target, action, direction: direction || undefined })
      pushLog(value.code === 0 ? 'ok' : 'err', `${named} [${target}] 退出码=${value.code ?? '-'}${value.output ? `\n${value.output}` : ''}`)
    } catch (error) {
      pushLog('err', `${named}失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }
  /**
   * Pick the local end of a transfer. The shell offers a directory chooser and nothing else — its own
   * listing cannot even enumerate files — so this fills a folder, which is exactly what a download
   * needs: the CLI keeps the source file's own name inside it. An upload appends the file name by hand.
   */
  const pickLocalPath = async () => {
    try {
      const ui = ctx.get('uiWorkspace')
      if (!ui || typeof ui.pickDirectory !== 'function') { pushLog('err', '系统目录选择不可用,请直接粘贴路径'); return }
      const picked = await ui.pickDirectory()
      if (!picked) return
      setFileLocal(picked)
      pushLog('info', `已选择本地目录:${picked}`)
    } catch (error) {
      pushLog('err', `选择目录失败:${error.message}`)
    }
  }
  /**
   * One file in or out. The direction arrives with the press, because the button that was pressed is
   * the direction — which is what keeps each field's meaning fixed. The local end may be relative,
   * which the host reads against the workspace, and an empty one on a fetch means the workspace itself:
   * measured against the CLI, which then keeps the source file's own name.
   */
  const runFileTransfer = async (direction: 'send' | 'recv') => {
    const device = targetDevice || ''
    if (!device) { pushLog('err', '暂无在线设备,请先启动模拟器'); return }
    const remote = fileRemote.trim()
    if (!remote) { pushLog('err', '请填写设备路径'); return }
    const asked = fileLocal.trim() || (direction === 'recv' ? scopeCwd : '')
    if (!asked) { pushLog('err', '请填写本地路径'); return }
    setBusy(direction === 'send' ? 'file-send' : 'file-recv')
    try {
      const v = await rpc('device.file', { direction, device, local: asked, remote, root: scopeCwd })
      // Only a path that worked is worth offering back: recording every attempt would fill the list with
      // whatever was tried first, typo included.
      setRecentRemote((prev) => [v.remote, ...prev.filter((p) => p !== v.remote)].slice(0, RECENT_PATH_MAX))
      setRecentLocal((prev) => [v.local, ...prev.filter((p) => p !== v.local)].slice(0, RECENT_PATH_MAX))
      pushLog('ok', direction === 'send'
        ? `已上传:${v.local} → ${v.remote}`
        : `已下载:${v.remote} → ${v.local}`)
    } catch (error) {
      pushLog('err', `${direction === 'send' ? '上传' : '下载'}失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }
  /**
   * One route, three intents. The button deploys, the build-only switch stops after the build, and the
   * clean button removes what a previous build produced. Clean touches no device, so it asks for
   * neither an online device nor a module.
   */
  const runDeploy = async (mode: 'run' | 'skipbuild' | 'build' | 'clean') => {
    if (!project.trim()) { pushLog('err', '请先在“应用项目”选择项目'); return }
    // Clean touches no device and build only compiles, so only the two that reach a device need one.
    if ((mode === 'run' || mode === 'skipbuild') && !targetDevice) { pushLog('err', '请先在“设备操作”选择在线设备'); return }
    setBusy(mode === 'clean' ? 'clean' : 'deploy')
    pushLog('info', mode === 'clean'
      ? `开始清理构建 → ${project}`
      : mode === 'build'
        ? `开始构建 → ${project}${moduleSel ? `(模块 ${moduleSel})` : ''}(构建可能需要数分钟)`
        : `开始构建并部署 → ${project} @ ${targetDevice}(构建可能需要数分钟)`)
    try {
      const res = await fetch(`${API}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectPath: project,
          device: targetDevice || undefined,
          module: modules.length > 1 ? moduleSel : undefined,
          buildOnly: mode === 'build',
          skipBuild: mode === 'skipbuild',
          mode,
        }),
      })
      if (res.status !== 200) {
        let msg = `HTTP ${res.status}`
        try { const j = await res.json(); if (j && j.error && j.error.message) msg = j.error.message } catch { /* not JSON */ }
        pushLog('err', `${mode === 'clean' ? '清理' : '构建'}失败:${msg}`)
        return
      }
      if (!res.body) { pushLog('err', '宿主未返回可读内容'); return }
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      let exitCode = null
      const flushLine = (line) => {
        if (!line) return
        const code = exitCodeOf(line)
        if (code !== null) { exitCode = code; return }
        const clean = cleanCliLine(line)
        if (clean.trim()) pushLog('raw', clean)
      }
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() || ''
        for (const l of lines) flushLine(l.replace(/\r$/, ''))
      }
      if (buf.trim()) flushLine(buf.replace(/\r/g, ''))
      // -2 is the host's marker for "cancelled", not a build failure. The wording follows the intent:
      // only a deploy released a device, and only a deploy installs anything.
      const verb = mode === 'clean' ? '清理' : '构建'
      pushLog(exitCode === 0 ? 'ok' : 'err', exitCode === 0
        ? mode === 'clean' ? '构建产物已清理' : mode === 'build' ? '构建完成' : '部署完成'
        : exitCode === -2
          ? `${verb}已取消${mode === 'run' ? '(设备已释放)' : ''}`
          : `${verb}结束(退出码 ${exitCode ?? '未知'})`)
    } catch (error) {
      pushLog('err', `${mode === 'clean' ? '清理' : '构建'}失败:${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy('')
    }
  }
  // Manually check whether the instance serial came online (no polling).
  const checkReady = async () => {
    const serial = (selInst && selInst.serial) || manualSerial.trim()
    if (!serial) { pushLog('err', '请先选择模拟器实例或填写串号'); return }
    setBusy('ready')
    try {
      const r = await rpc('device.ready', { serial })
      if (r.online) { pushLog('ok', `设备 ${serial} 已就绪`); setDevices(r.devices || []); setDevice(r.serial) }
      else pushLog('info', `设备 ${serial} 尚未上线,请稍后再试`)
    } catch (error) {
      pushLog('err', `就绪检测失败:${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy('')
    }
  }
  // Screenshot: the host runs devecocli ui screenshot and stores the PNG under
  // <workspace>/screenshots.
  const takeShot = async () => {
    if (!targetDevice) { pushLog('err', '请先选择在线设备(设备操作)'); return }
    setBusy('shot')
    try {
      const root = (scope && scope.cwd) || ''
      const v = await rpc('screenshot', { device: targetDevice, root, preview: true })
      if (v && v.path) {
        pushLog('ok', `截图已保存 → ${v.path}`)
        setShot({ path: v.path, dataUrl: v.dataUrl || null })
        setShotView({ zoom: 1, x: 0, y: 0 })
      } else pushLog('info', '截图完成,但宿主未返回保存路径')
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      pushLog('err', `截图失败:${msg}${/unknown method|非 JSON/.test(msg) ? '(宿主端尚未加载新 API,请重启 dsh web 后重试)' : ''}`)
    } finally {
      setBusy('')
    }
  }
  // One global install at a time: this panel's one-click install and the banner's action rewrite the
  // same global tree, so neither may start while the other runs.
  const installing = busy === 'cli' || busy === 'cli-up'
  const installCli = async () => {
    if (installing) return
    setBusy('cli')
    try {
      const v = await rpc('deveco.install')
      pushLog(v.code === 0 ? 'ok' : 'err', `${v.note}\n${v.output}`)
      if (v.code === 0) {
        const t = await rpc('toolchain', { refresh: true })
        setTc(t)
        pushLog('ok', '已重新检测工具链')
      }
    } catch (error) {
      pushLog('err', `安装失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }

  // Screenshot image: drag to pan (stop propagation so the panel drag-scroll does not fire).
  const onShotImgDragStart = (e) => {
    if (!shot) return
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startY = e.clientY
    const base = shotView
    const move = (ev) => setShotView((v) => ({ zoom: v.zoom, x: base.x + (ev.clientX - startX), y: base.y + (ev.clientY - startY) }))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  // Panel content can be drag-scrolled vertically from empty space (buttons/inputs unaffected).
  const onPanelDragStart = (e) => {
    if (e.target !== e.currentTarget) return
    const el = e.currentTarget
    const startY = e.clientY
    const startTop = el.scrollTop
    const move = (ev) => { el.scrollTop = startTop - (ev.clientY - startY) }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  // Copy to clipboard: the control that was pressed briefly shows a copied state as feedback, which is why the
  // flag is passed in rather than read from a shared one. If the async clipboard API is unavailable — a host
  // that renders the panel in a frame without the permission, or an old browser — the selection-based path is
  // tried before giving up: that one needs nothing but the user gesture this click already is.
  const copyText = (text, set = setCopied) => {
    const done = () => {
      set(true)
      if (copyHold.current) clearTimeout(copyHold.current)
      copyHold.current = setTimeout(() => set(false), 1800)
    }
    const legacy = () => {
      // The temporary field is removed on every path: a throwing select() or execCommand() must not leave one
      // hidden node behind per attempt.
      let ta
      try {
        ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.top = '-1000px'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        if (ok) done()
        else pushLog('err', '复制失败(浏览器未授权剪贴板)')
      } catch {
        pushLog('err', '复制失败(浏览器不支持剪贴板 API)')
      } finally {
        if (ta && ta.parentNode) ta.parentNode.removeChild(ta)
      }
    }
    try {
      navigator.clipboard.writeText(text)
        .then(done)
        .catch(legacy)
    } catch {
      legacy()
    }
  }

  // Update devecocli: the check names the build its channel points at, and the banner's own action runs
  // this install. The channel travels with the notice rather than being read here: a standing banner can
  // outlive a change of this setting, and it must install what its own sentence said.
  const updateCli = async (named?: string) => {
    if (installing) return
    setBusy('cli-up')
    try {
      const v = await rpc('deveco.update', { channel: named || cliChannel })
      pushLog(v.code === 0 ? 'ok' : 'err', `${v.note}\n${v.output}`)
      if (v.code === 0) {
        const t = await rpc('toolchain', { refresh: true })
        setTc(t)
        pushLog('ok', '已重新检测工具链')
      }
    } catch (error) {
      pushLog('err', `更新失败:${error.message}`)
    } finally {
      setBusy('')
    }
  }

  /**
   * The check reports through the shell's banner, which is not part of this panel: ask the host what
   * the chosen channel points at and hand the answer to the notice source.
   */
  const askUpdateCli = async () => {
    if (busy !== '') return
    setBusy('cli-plan')
    try {
      notices.show(await rpc('deveco.plan', { channel: cliChannel }))
    } catch (error) {
      notices.fail(error)
      pushLog('err', `无法确认更新目标:${error.message}`)
    } finally {
      setBusy('')
    }
  }

  // The banner's action installs, and the banner can outlive the render that raised it, so the run is
  // refreshed after every render. This panel instance owns the store while it is mounted: a host switch
  // can hold two panels for a moment, and the retiring one's cleanup must not clear what the arriving
  // one published.
  useEffect(() => { notices.own(owner) })
  useEffect(() => { notices.setInstallRunner(updateCli) })
  useEffect(() => () => { notices.release(owner) }, [])
  // The banner follows this column rather than the middle of the window, and only the panel knows
  // which node that is. It is fixed near the window top either way; this only moves it sideways.
  //
  // Nothing clears the anchor here: `release` does, and it is guarded by ownership. A switch holds two
  // panels for a moment, and an unguarded clear from the retiring one would centre the arriving one's
  // banner on the window instead of its column.
  useEffect(() => { notices.setAnchor(panelRef.current) }, [])

  // ── Render ──────────────────────────────────────────────────────────
  // ── Render ──────────────────────────────────────────────────────────
  const nodes = []
  nodes.push(...renderHeader({
    busy, refresh, showMount, setShowMount, mount, askMount, tc, cliChannel, pickCliChannel,
    copyText, press, loginCopied, setLoginCopied, loginHold, release, logoutCopied, setLogoutCopied,
    logoutHold, installing, installCli, askUpdateCli,
  }))
  nodes.push(renderEmulatorCard({
    busy, instanceSel, instances, emuTarget, pickInstance, scanEmus, emuStart, emuStop, selInst,
    selTone, selToneColor, checkReady, toggleManual, showManual, showRaw, setShowRaw, setEmuTarget,
    manualSerial, setManualSerial, manualType, setManualType, manualOs, setManualOs, setDevice, emuRaw,
  }))
  nodes.push(renderProjectCard({
    busy, scanRoot, scanRootEdited, setScanRoot, pickNative, project, projectOptions, setProject,
    runScan, modules, moduleSel, setModuleSel, lsSet, lsModuleKey, runLint, lintReady, sendLint,
    fixReady, lintTitle, lintSec,
  }))
  nodes.push(renderDeployCard({
    busy, targetDevice, devices, instances, deviceLabel, pickDeviceTarget, deployAction,
    setDeployAction, runDeploy,
  }))
  nodes.push(renderDeviceOpsCard({
    busy, targetDevice, deviceLabel, instances, showDevOps, setShowDevOps, emuControl, setEmuControl,
    runEmuControl, fileLocal, setFileLocal, scopeCwd, recentLocal, setRecentLocal, pickLocalPath,
    fileRemote, setFileRemote, recentRemote, setRecentRemote, runFileTransfer, takeShot,
  }))
  const { toggleFollow, readLog, exportLog, exportDeviceLog } = createLogActions({
    ctx, targetDevice, logLevel, logBundle, logKeyword, logFrom, logLines, following,
    followCtl, setFollowing, setLogs, setBusy, pushLog, logs,
  })
  nodes.push(renderLogCard({
    busy, logs, exportLog, clearLogs, logBundle, setLogBundle, logKeyword, setLogKeyword, logLevel,
    setLogLevel, following, toggleFollow, logLines, setLogLines, logFrom, setLogFrom, readLog,
    exportDeviceLog, logBox,
  }))
  if (tcMsg) nodes.push(h('div', { key: 'tcerr', style: { color: s.danger, fontSize: 12, marginTop: 6 } }, tcMsg))

  if (shot) nodes.push(renderScreenshotCard({
    shot, shotView, setShot, setShotView, shotBoxRef, onShotImgDragStart, copied, copyText,
  }))

  // The panel scrolls by dragging from empty space, plus the wheel/scrollbar.
  // Frosted glass only on the panel content: the theme base color stays translucent
  // and blurs whatever sits behind it, so text stays readable without a black slab.
  return h('div', {
    ref: panelRef,
    onMouseDown: onPanelDragStart,
    style: {
      padding: 8, color: s.fg, height: '100%', overflowY: 'auto', boxSizing: 'border-box',
      background: 'var(--dsw-alias-bg-base, rgba(46, 52, 66, 0.55))',
      backdropFilter: 'blur(18px) saturate(1.15)',
      WebkitBackdropFilter: 'blur(18px) saturate(1.15)',
    },
  }, nodes)
}

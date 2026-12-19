/**
 * Tool-call behavior driven end to end through `execute()` with a stand-in devecocli
 * (`fake-devecocli.js`); shared fixtures live in `tools-helpers.ts`.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CAN_SPAWN, dir, mountAll, exec, installToolsHooks } from './tools-helpers.js'

installToolsHooks()

describe.skipIf(!CAN_SPAWN)('hmos_docs search open', () => {
  const docsOf = () => mountAll().find((def) => def.name === 'hmos_docs')

  it('brings the first hit back in full when open is asked for', async () => {
    const result = await docsOf().execute({ action: 'search', keywords: 'anything', open: 1 })
    expect(result.opened).toHaveLength(1)
    expect(result.opened[0]).toMatchObject({ id: 'sample/doc-1', title: 'Sample doc' })
    expect(result.opened[0].text).toContain('line one')
  })

  // The CLI appends its own lines to every answer (a docs version notice, and a prepare/ready pair
  // while it fetches the doc set). Measured on 1.3.10: `limit:1` answered with two entries, the
  // second being the notice — it parses as a document id, colour frames included.
  it('drops the CLI notices and colour frames instead of returning them as an entry', async () => {
    process.env.DSH_FAKE_DOCS_SEARCH = '\u001b[36m- Documentation is being prepared…\u001b[39m\n\u001b[32m√ Documentation ready.\u001b[39m\nsample/doc-2\n  Title: Real doc\n  Content: the body\n\n\u001b[36mNew docs version 1.3.10 available, run `devecocli docs update` to upgrade\u001b[39m\n'
    try {
      const result = await docsOf().execute({ action: 'search', keywords: 'x', limit: 1 })
      expect(result.count).toBe(1)
      expect(result.entries.map((entry) => entry.id)).toEqual(['sample/doc-2'])
      expect(JSON.stringify(result)).not.toContain('\u001b')
    } finally {
      delete process.env.DSH_FAKE_DOCS_SEARCH
    }
  })

  it('strips the notice from a read body too', async () => {
    process.env.DSH_FAKE_DOCS_READ = 'line one\nline two\n\nNew version 1.3.10 available, run `devecocli update` to upgrade\n'
    try {
      const result = await docsOf().execute({ action: 'read', documentId: 'sample/doc-1' })
      expect(result.text).toContain('line one')
      expect(result.text).not.toContain('New version')
    } finally {
      delete process.env.DSH_FAKE_DOCS_READ
    }
  })
})

// A fault log pulled from the device is analyzed in place: one call returns a compact report
// (measured: ~294 characters for a 27 KB jscrash), so the model never reads the file itself.

describe.skipIf(!CAN_SPAWN)('hmos_log local fault log', () => {
  const logOf = () => mountAll().find((def) => def.name === 'hmos_log')
  const argvLines = () => (existsSync(process.env.DSH_FAKE_ARGV_LOG)
    ? readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [])
  const faultFile = () => {
    const file = join(dir, 'jscrash-com.example.vproj-1.log')
    writeFileSync(file, 'fake crash log body')
    return file
  }

  it('analyzes the file once and strips the CLI notice from the report', async () => {
    const file = faultFile()
    process.env.DSH_FAKE_LOG = '【基本信息】\n故障原因：TypeError\n错误信息：Cannot read property id of null\n\n\u001b[36mNew docs version 1.3.10 available, run `devecocli docs update` to upgrade\u001b[39m\n'
    const result = await logOf().execute({ path: file }, exec)
    expect(result.ok).toBe(true)
    expect(result.mode).toBe('crash')
    expect(result.path).toBe(file)
    expect(result.report).toContain('TypeError')
    expect(JSON.stringify(result)).not.toContain('New docs version')
    expect(argvLines().find((a) => a[0] === 'log')).toEqual(['log', '--crash', '--path', file, '--format', 'report'])
  })

  it('takes the stack mode from stack:true', async () => {
    const file = faultFile()
    process.env.DSH_FAKE_LOG = '【采样栈】\n热点 1'
    const result = await logOf().execute({ path: file, stack: true }, exec)
    expect(result.mode).toBe('stack')
    expect(argvLines().find((a) => a[0] === 'log')).toContain('--stack')
  })

  // Handed a directory, devecocli analyses the largest file in it and says nothing about which: in a
  // real fault logger that was an eight-day-old 456 KB cppcrash while the newest entry was a 27 KB
  // jscrash. The tool chooses by modification time instead and names the file it read.
  it('picks the newest .log in a directory and says which file it read', async () => {
    const logs = join(dir, 'faultlogger')
    mkdirSync(logs, { recursive: true })
    const older = join(logs, 'cppcrash-big.log')
    const newest = join(logs, 'jscrash-small.log')
    writeFileSync(older, 'x'.repeat(4000))
    writeFileSync(newest, 'newest body')
    utimesSync(older, new Date('2026-10-01T10:00:00Z'), new Date('2026-10-01T10:00:00Z'))
    utimesSync(newest, new Date('2026-10-05T10:00:00Z'), new Date('2026-10-05T10:00:00Z'))
    process.env.DSH_FAKE_LOG = '【基本信息】\n故障原因：TypeError'
    const result = await logOf().execute({ path: logs }, exec)
    expect(result.ok).toBe(true)
    // The newest file wins even though the older one is far larger.
    expect(result.path).toBe(newest)
    expect(result.candidates).toBe(2)
    expect(result.picked).toBe('newest')
    expect(argvLines().find((a) => a[0] === 'log')).toEqual(['log', '--crash', '--path', newest, '--format', 'report'])
  })

  it('refuses a directory that holds no .log file, before spawning anything', async () => {
    const empty = join(dir, 'no-logs')
    mkdirSync(empty, { recursive: true })
    const result = await logOf().execute({ path: empty }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('没有 .log')
    expect(argvLines().some((a) => a[0] === 'log')).toBe(false)
  })

  it('refuses a file it cannot see, before spawning anything', async () => {
    const result = await logOf().execute({ path: join(dir, 'nope.log') }, exec)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('本地文件不存在')
    expect(argvLines().some((a) => a[0] === 'log')).toBe(false)
  })
})

// devecocli cannot crop, so a region capture is cut locally — which needs a PNG encoder to
// mirror the decoder the baseline diff already had.

// the point of `clip` is that the attachment preview stays ~1:1 (a full 1320x2856 screen is
// downscaled to 874x1890 before the model sees it).

describe.skipIf(!CAN_SPAWN)('hmos_log', () => {
  const logTool = () => mountAll().find((def) => def.name === 'hmos_log')

  /**
   * Set fakes for one case and put the previous values back afterwards. The harness seeds some of these for
   * the whole file (DSH_FAKE_INSTANCES among them), so deleting them would starve every case that follows.
   */
  const withFakes = async (vars: Record<string, string | undefined>, run: () => Promise<void>) => {
    const saved = Object.keys(vars).map((key) => [key, process.env[key]] as const)
    for (const [key, value] of Object.entries(vars)) if (value === undefined) delete process.env[key]; else process.env[key] = value
    try { await run() } finally {
      for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value
    }
  }

  it('reads from the start of the buffer when asked for the earliest lines', async () => {
    // `--tail` means the newest N of whatever window it is given, so the start of the buffer is only
    // reachable by asking for no window at all and keeping the head of the answer. The filler is what proves
    // the tail was not what came back.
    // Enough lines that the head cannot be confused with the tail, and few enough that the fixture stays a
    // small environment variable: Linux caps one variable at 128 KB, and a larger filler made `spawn` fail
    // with E2BIG there while passing on Windows.
    const filler = Array.from({ length: 400 }, (_, i) => `10-13 00:00:0${i % 10}.000     1     1 I A/B: filler line ${i} ................`)
    await withFakes({
      DSH_FAKE_ARGV_LOG: join(dir, 'log-early-argv.log'),
      DSH_FAKE_INSTANCES: '[{"name":"Pura 90","status":"running","serial":"127.0.0.1:5555"}]',
      DSH_FAKE_LOG: [
        '10-12 23:11:57.392     0     0 I I00000/HiLog: ========Zeroth log of type: init',
        ...filler,
      ].join('\n'),
    }, async () => {
      const r = await logTool().execute({ since: 'earliest', tail: 2 }, exec)
      expect(r.ok).toBe(true)
      expect(r.fromStart).toBe(true)
      expect(r.lines).toHaveLength(2)
      expect(String(r.lines[0].message)).toContain('Zeroth log of type: init')
      expect(String(r.lines[1].message)).toContain('filler line 0')
      expect(JSON.stringify(r.lines)).not.toContain('filler line 399')
      // No `--tail` and no `--from`: the CLI is asked for the buffer itself.
      const argvLines = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      expect(argvLines[argvLines.length - 1]).toEqual(['log', '--device', '127.0.0.1:5555'])
    })
  })

  it('keeps the newest lines of a window, as it did before', async () => {
    // The ordinary read is unchanged: a window, `--tail`, and the newest N of that window.
    await withFakes({
      DSH_FAKE_ARGV_LOG: join(dir, 'log-window-argv.log'),
      DSH_FAKE_INSTANCES: '[{"name":"Pura 90","status":"running","serial":"127.0.0.1:5555"}]',
      DSH_FAKE_LOG: '10-13 00:00:01.000     1     1 I A/B: one\n10-13 00:00:02.000     1     1 I A/B: two',
    }, async () => {
      const r = await logTool().execute({ since: '5m', tail: 10 }, exec)
      expect(r.ok).toBe(true)
      expect(r.fromStart).toBeUndefined()
      expect(String(r.lines[r.lines.length - 1].message)).toContain('two')
      const argvLines = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      expect(argvLines[argvLines.length - 1]).toEqual(['log', '--device', '127.0.0.1:5555', '--tail', '10', '--from', '5m'])
    })
  })
  it('strips the CLI colour from what it hands back', async () => {
    // Measured: the CLI wraps its own banner and error text in ANSI escapes (`No active devices found` comes
    // back red). This output goes to a model, so the escapes are stripped here the way `emu` strips its own.
    await withFakes({
      DSH_FAKE_INSTANCES: '[{"name":"Pura 90","status":"running","serial":"127.0.0.1:5555"}]',
      DSH_FAKE_LOG: '\u001b[31mred banner\u001b[39m\n10-13 00:00:02.000     1     1 I A/B: two',
    }, async () => {
      const r = await logTool().execute({ raw: true, tail: 5 }, exec)
      expect(r.ok).toBe(true)
      expect(JSON.stringify(r)).not.toContain('\u001b')
    })
  })

  it('blocks on log --follow and stops as soon as the keyword appears', async () => {
    // The fake keeps emitting after the match, so returning fast proves the tool killed the follow
    // instead of waiting for the stream to end.
    await withFakes({
      DSH_FAKE_ARGV_LOG: join(dir, 'log-follow-argv.log'),
      DSH_FAKE_INSTANCES: '[{"name":"Pura 90","status":"running","serial":"127.0.0.1:5555"}]',
      DSH_FAKE_LOG: '10-13 00:00:01.000     1     1 I A/B: booting\n10-13 00:00:02.000     1     1 I A/B: READY now\n',
      DSH_FAKE_LOG_HOLD_MS: '15000',
      DSH_FAKE_LOG_EXTRA: '10-13 00:00:03.000     1     1 I A/B: tick {n}\n',
    }, async () => {
      const started = Date.now()
      const r = await logTool().execute({ waitFor: 'READY', bundle: 'com.example.app', timeoutMs: 5000 }, exec)
      expect(r.ok).toBe(true)
      expect(r.matched).toBe(true)
      expect(r.waitFor).toBe('READY')
      expect(JSON.stringify(r.lines)).toContain('READY')
      expect(Date.now() - started).toBeLessThan(5000)
      const argvLines = readFileSync(process.env.DSH_FAKE_ARGV_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      expect(argvLines[argvLines.length - 1]).toEqual([
        'log', '--device', '127.0.0.1:5555', '--follow', '--bundle-name', 'com.example.app',
      ])
    })
  })

  it('reports a waitFor timeout with the lines it saw and no match', async () => {
    await withFakes({
      DSH_FAKE_INSTANCES: '[{"name":"Pura 90","status":"running","serial":"127.0.0.1:5555"}]',
      DSH_FAKE_LOG: '10-13 00:00:01.000     1     1 I A/B: still here\n',
      DSH_FAKE_LOG_HOLD_MS: '15000',
    }, async () => {
      const r = await logTool().execute({ waitFor: 'NEVER', timeoutMs: 300 }, exec)
      expect(r.ok).toBe(false)
      expect(r.matched).toBe(false)
      expect(r.timedOut).toBe(true)
      expect(r.error).toContain('NEVER')
      expect(r.error).toContain('timeoutMs')
      expect(JSON.stringify(r.lines)).toContain('still here')
      expect(r.elapsedMs).toBeGreaterThanOrEqual(250)
      expect(r.elapsedMs).toBeLessThan(5000)
    })
  })

  it('stops waiting when the tool call is aborted', async () => {
    await withFakes({
      DSH_FAKE_INSTANCES: '[{"name":"Pura 90","status":"running","serial":"127.0.0.1:5555"}]',
      DSH_FAKE_LOG: '10-13 00:00:01.000     1     1 I A/B: still here\n',
      DSH_FAKE_LOG_HOLD_MS: '15000',
    }, async () => {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 150)
      try {
        await expect(logTool().execute({ waitFor: 'NEVER', timeoutMs: 5000 }, { ...exec, signal: ctl.signal }))
          .rejects.toMatchObject({ code: 'ABORTED' })
      } finally {
        clearTimeout(timer)
      }
    })
  })

  it('refuses an already-aborted wait before spawning the CLI', async () => {
    const argvLog = join(dir, 'log-abort-argv.log')
    await withFakes({ DSH_FAKE_ARGV_LOG: argvLog }, async () => {
      await expect(logTool().execute({ waitFor: 'X' }, { ...exec, signal: AbortSignal.abort() }))
        .rejects.toMatchObject({ code: 'ABORTED' })
      expect(existsSync(argvLog)).toBe(false)
    })
  })
})

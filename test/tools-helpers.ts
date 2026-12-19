import { beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountPlugin } from './harness.js'

export const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), 'fake-devecocli.js')

/**
 * This spec drives a real child process, and a confined sandbox refuses one with piped stdio
 * (EPERM) — the plugin's own `runCli` could not work there either, so the spec skips instead of
 * reporting a failure that is really an environment limit (same rule as the git-backed cases).
 */
export const CAN_SPAWN = spawnSync(process.execPath, ['-e', 'process.stdout.write("ok")'], { encoding: 'utf8' }).status === 0

/** Two layout captures of the same shape: the second is the first without its drawer row. */
export const WITH_DRAWER = [
  '[0,0,1320,2856]',
  '  Column [0,137,1320,2856]',
  '    Row [0,137,1320,318] clickable',
  '      Text [140,190,1096,264] "Page title"',
  '    Text [56,360,519,409] "Drawer"',
].join('\n')

export const WITHOUT_DRAWER = [
  '[0,0,1320,2856]',
  '  Column [0,137,1320,2856]',
  '    Row [0,137,1320,318] clickable',
  '      Text [140,190,1096,264] "Page title"',
].join('\n')

export const INSTANCES = JSON.stringify([{ serial: '127.0.0.1:5555', status: 'running' }])

export let dir = ''
export let stateFile = ''
let savedCli
/** Arguments each call handed to the harness attachment store, proving the image really went in. */
export const savedImages: any[] = []

/** Mount the plugin with an attachment service (or without one); every registered tool by name. */
export function mountAll({ attachments = true } = {}) {
  const attachmentService = attachments
    ? {
        saveImage: async (input) => {
          savedImages.push(input)
          return { attachmentId: 'sha256:fake', mediaType: input.mediaType, bytes: input.data.length, width: 1320, height: 2856, name: input.name }
        },
      }
    : undefined
  return mountPlugin({ attachments: attachmentService }).tools
}

export const mountTools = (options = {}) => mountAll(options).find((def) => def.name === 'hmos_ui')

/** The tool-call context the host passes: it names the session workspace, which is where auto-shots go. */
export const exec = { agent: { session: { header: { cwd: '' } } } }

export const textOf = (blocks) => blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')

/** Install the fake-CLI environment and per-test workspace hooks for one spec file. */
export function installToolsHooks() {
  beforeAll(() => {
    savedCli = process.env.DSH_HMOS_DEVECO_CLI
    process.env.DSH_HMOS_DEVECO_CLI = FAKE_CLI
    process.env.DSH_FAKE_INSTANCES = INSTANCES
  })

  afterAll(() => {
    if (savedCli === undefined) delete process.env.DSH_HMOS_DEVECO_CLI
    else process.env.DSH_HMOS_DEVECO_CLI = savedCli
    for (const key of ['DSH_FAKE_INSTANCES', 'DSH_FAKE_STATE', 'DSH_FAKE_ARGV_LOG', 'DSH_FAKE_PNG_B64', 'DSH_FAKE_LOG', 'DSH_FAKE_LOG_CODE', 'DSH_FAKE_DOCS_SEARCH', 'DSH_FAKE_DOCS_READ', 'DSH_FAKE_LAYOUT_FIRST', 'DSH_FAKE_LAYOUT_LATER', 'DSH_FAKE_BUILD', 'DSH_FAKE_BUILD_CODE', 'DSH_FAKE_RUN', 'DSH_FAKE_RUN_CODE']) delete process.env[key]
  })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-emu-ui-'))
    exec.agent.session.header.cwd = dir
    stateFile = join(dir, 'layout-calls')
    savedImages.length = 0
    process.env.DSH_FAKE_STATE = stateFile
    process.env.DSH_FAKE_ARGV_LOG = join(dir, 'argv.log')
    process.env.DSH_FAKE_LAYOUT_FIRST = WITH_DRAWER
    process.env.DSH_FAKE_LAYOUT_LATER = WITHOUT_DRAWER
  })

  // Per test, not per file: every case gets its own workspace, so removing only the last one in
  // afterAll left one temp directory behind for each case that ran before it.
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })
}

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

export const PATCH_SOURCES = [
  'adapter-patches.mjs',
  'box-desktop-mcp.mjs',
  'skills-sync.mjs',
  'skills-plugin.mjs',
  'skills-reload.mjs',
  'claude-session-env.mjs',
  'computer-use-permission.mjs',
]
export const STAMP_SOURCES = [
  'prepare.mjs',
  'computer-use-permission.swift',
  'mac-screen-host.swift',
  'point-helper.swift',
  'rtc-host/main.go',
  'rtc-host/openh264.go',
  'rtc-host/OPENH264-BINARY-LICENSE.txt',
  'rtc-host/go.mod',
  'rtc-host/go.sum',
  'desktop-session.mjs',
  ...PATCH_SOURCES,
]
/** The backend's fixed attachment program, which the local runtime runs as its own job. */
export const ATTACHMENT_JOB = '../../backend/src/lib/claude-code-preview/attachment-job.mjs'
/** The backend's fixed program that reclaims an archived conversation's home, run the same way. */
export const SESSION_HOMES_JOB =
  '../../backend/src/lib/claude-code-preview/session-home-reclaim-job.mjs'
/** The runtime image's adapters, staged as the image stages them. */
export const RUNTIME_DIR = join(here, '../../runtime/image')
/** The openab source the runtime image and the Local runtime both build. */
export const OPENAB_DIR = join(here, '../../runtime/openab')
export const RUNTIME_SOURCES = [
  'patch-session.mjs',
  'runtime-defaults.mjs',
  'cmd-shell.mjs',
  'network-env.mjs',
  'claude-login.mjs',
  'codex-login.mjs',
  'panel-job.mjs',
  'grok-login.mjs',
  'antigravity-login.mjs',
  'antigravity-provider.mjs',
  'opencode-login.mjs',
  'dsh-auth.mjs',
  'dsh-login.mjs',
  'dsh-sign-in.mjs',
  'hermes-login.mjs',
  'hermes-providers.json',
  'acp-shim.mjs',
  'hermes-session.mjs',
  'copilot-session.mjs',
  'omp-config.yml',
  'opencode-mcp-ask/index.mjs',
  'opencode-session.mjs',
  'pi-login.mjs',
  'pi-session.mjs',
  'pi-acp/package.json',
  'pi-acp/package-lock.json',
  'browser-login.mjs',
  'cursor-login.mjs',
  'codebuddy-login.mjs',
  'minimax-auth.mjs',
  'minimax-login.mjs',
  'copilot-auth.mjs',
  'copilot-login.mjs',
  'omp-login.mjs',
  'reply-images.mjs',
  'reply-image-stream.mjs',
  'mcp-aliases.mjs',
  'mcp-bridge-config.mjs',
  'mcp-http-bridge.mjs',
  'runtime-guard.sh',
  'native-question.mjs',
  'session-home.mjs',
  'process-death.mjs',
  ATTACHMENT_JOB,
  SESSION_HOMES_JOB,
  ...[
    'package.json',
    'package-lock.json',
    'patch-adapter.mjs',
    'turn-completion.mjs',
    'session-state.mjs',
    'default-effort.mjs',
    'project-instructions.mjs',
    'ask-user-question.mjs',
    'mcp-delivery.mjs',
  ].map((file) => `claude-agent-acp/${file}`),
  ...[
    'package.json',
    'package-lock.json',
    'patch-adapter.mjs',
    'session-config.mjs',
    'steering.mjs',
    'restore-history.mjs',
    'process-death.mjs',
    'ask-user-input.mjs',
    'ultrafast.mjs',
    'turn-usage.mjs',
    'stderr-tail.mjs',
    'project-folder.mjs',
    'app-server.mjs',
  ].map((file) => `codex-acp/${file}`),
]

/** A digest of the given files, so a changed pin or patch yields a different value. */
export function digestOf(files, dir = here) {
  const hash = createHash('sha256')

  for (const file of files)
    hash
      .update(file)
      .update('\0')
      .update(readFileSync(join(dir, file)))

  return hash.digest('hex').slice(0, 16)
}

/** What a bundle staged by the current prepare.mjs and runtime image records in its manifest. */
export function bundleStamp(dir = here, runtimeDir = RUNTIME_DIR) {
  return digestOf(STAMP_SOURCES, dir) + digestOf(RUNTIME_SOURCES, runtimeDir)
}

/**
 * The git tree of OPENAB_DIR as it is on disk, uncommitted edits included, so it
 * equals the committed tree the runtime image is tagged with when the checkout is
 * clean. null without git.
 */
export function openabRevision(dir = OPENAB_DIR) {
  const scratch = mkdtempSync(join(tmpdir(), 'openab-index-'))
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      env: { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()

  try {
    git('add', '--all', '.')

    return git('write-tree', `--prefix=${git('rev-parse', '--show-prefix')}`)
  } catch {
    return null
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** What a bundle records as its stamp: the staging sources and the openab it carries. */
export function stagedStamp() {
  return `${bundleStamp()}-${openabRevision()}`
}

/** ready, missing (no usable bundle) or stale (staged from other sources). */
export function bundleState(bundleDir, stamp = stagedStamp()) {
  let manifest

  try {
    manifest = JSON.parse(readFileSync(join(bundleDir, 'manifest.json'), 'utf8'))
  } catch {
    return 'missing'
  }
  if (!manifest.openab || !existsSync(join(bundleDir, manifest.openab))) return 'missing'
  for (const adapter of Object.keys(manifest.adapters ?? {}))
    if (!existsSync(join(bundleDir, 'adapters', adapter, manifest.adapters[adapter].entry)))
      return 'missing'

  return manifest.stamp === stamp ? 'ready' : 'stale'
}

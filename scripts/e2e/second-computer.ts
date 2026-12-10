// Another computer, as `nuphos agent` runs one: the real host on a home of its own, with no
// agent CLI. Adding an agent there installs fixture-install.sh's `claude`.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { backendLog } from './backend-log.ts'
import { artifacts, frozen, spawn, stop, until } from './processes.ts'

import type { Stack } from './stack.ts'

export const DESKTOP_DIR = resolve(import.meta.dirname, '../../apps/desktop')

// It dials the backend at `apiUrl` and runs its agents from the bundle in `runtimeDir`. With
// `stagedUpdate` it reports that update downloaded, as a Nuphos Desktop does; updating it stops
// the host, which starts again on its own without one, as the Desktop opens again once installed.
export async function startSecondComputer(
  stack: Stack,
  label: string,
  {
    apiUrl = stack.apiUrl,
    runtimeDir = join(DESKTOP_DIR, 'build', 'local-runtime', 'linux-x64'),
    stagedUpdate = '',
    env: extra = {},
    prepare,
    token = stack.token,
  }: {
    apiUrl?: string
    runtimeDir?: string
    stagedUpdate?: string
    env?: Record<string, string>
    /** Runs on the computer's home and its agent home before the host starts. */
    prepare?: (home: string, agentHome: string) => void
    /** Whose sign-in the computer carries; the team's owner by default. */
    token?: string
  } = {},
) {
  const deviceId = randomUUID()
  const home = join(artifacts, `computer-${deviceId.slice(0, 8)}`)
  const agentHome = join(home, '.nuphos-agent')
  // Beside the app's node_modules, which the host resolves its keyring module from.
  const host = join(DESKTOP_DIR, 'build', 'e2e-host.mjs')

  // Signed in as `nuphos login` leaves it, beside the app's sign-in files the artifacts leave out.
  const cliConfig = join(artifacts, 'sign-in', `computer-${deviceId.slice(0, 8)}.yaml`)

  mkdirSync(agentHome, { recursive: true })
  mkdirSync(dirname(cliConfig), { recursive: true })
  writeFileSync(cliConfig, `token: ${token}\n`, { mode: 0o600 })
  writeFileSync(
    join(agentHome, 'device-identity.json'),
    JSON.stringify({ deviceId, label, createdAt: new Date().toISOString() }),
  )
  prepare?.(home, agentHome)
  execFileSync(
    'bun',
    [
      'build',
      'electron/main/local-runtime/cli-host.ts',
      '--target=node',
      '--format=esm',
      '--external',
      '@napi-rs/keyring',
      `--outfile=${host}`,
    ],
    { cwd: DESKTOP_DIR, stdio: 'ignore' },
  )
  const env = {
    HOME: home,
    NUPHOS_AGENT_HOME: agentHome,
    NUPHOS_LOCAL_RUNTIME_DIR: runtimeDir,
    NUPHOS_API_URL: apiUrl,
    NUPHOS_CLI_CONFIG: cliConfig,
    NUPHOS_E2E_AGENT_INSTALLER: resolve(import.meta.dirname, 'fixture-install.sh'),
    // Its own CLIs come first, ahead of anything this runner has on its PATH.
    PATH: `${join(home, '.local', 'bin')}:${process.env.PATH ?? ''}`,
    ...extra,
  }
  let stopped = false
  let restarts = 0
  let child = spawn(`computer-${label}`, ['node', host], {
    env: stagedUpdate ? { ...env, NUPHOS_E2E_STAGED_UPDATE: stagedUpdate } : env,
  })

  if (stagedUpdate)
    child.once('exit', () => {
      if (stopped) return
      restarts++
      child = spawn(`computer-${label}`, ['node', host], { env })
    })

  const opened = () =>
    backendLog().filter(
      (line) => line.includes('tunnel_opened') && line.includes(`"device_id":"${deviceId}"`),
    ).length

  await until(`${label} to connect`, async () => opened() > 0)

  return {
    deviceId,
    home,
    /** How often the host stopped and started again on its own. */
    restarts: () => restarts,
    /** The status the host exited with, null while it runs. */
    exitCode: () => child.exitCode,
    stop: () => {
      stopped = true

      return stop(child)
    },
    /** Stops the host and its agents, so their sockets stay open and nothing answers, runs `whileFrozen`, then lets them go on. */
    freeze: (whileFrozen: () => Promise<void>) => frozen(child, whileFrozen),
    /** The same computer coming back after stop(), with `more` in its environment. */
    start: async (more: Record<string, string> = {}) => {
      const before = opened()

      stopped = false
      child = spawn(`computer-${label}`, ['node', host], { env: { ...env, ...more } })
      await until(`${label} to reconnect`, async () => opened() > before)
    },
  }
}

/**
 * The app's local-runtime bundle with the fixture agent as the computer's own `provider`;
 * E2E_WAIT_RELEASE waits for `release`. `env` is what the fixture reads beyond its defaults.
 */
export function fixtureBundle(
  stack: Stack,
  name = 'tunnel',
  release = join(artifacts, 'tunnel-release'),
  { provider = 'claude-code', env = {} }: { provider?: string; env?: Record<string, string> } = {},
): string {
  const real = join(DESKTOP_DIR, 'build', 'local-runtime', 'linux-x64')
  const root = join(artifacts, `${name}-bundle`)
  const adapter = join(root, 'adapters', provider)
  const manifest = JSON.parse(readFileSync(join(real, 'manifest.json'), 'utf8')) as {
    adapters: Record<string, { version: string }>
  }
  const settings = {
    E2E_ACP_LOG: stack.acpLog,
    E2E_AGENT: name,
    E2E_RELEASE: release,
    E2E_HOLD_OPENING: join(artifacts, `${name}-never`),
    ...env,
  }

  // Copies, not links: the bundle's scripts run only when started by their own path.
  cpSync(real, root, {
    recursive: true,
    filter: (source) => !source.startsWith(join(real, 'adapters')) || source === real,
  })
  mkdirSync(adapter, { recursive: true })
  cpSync(
    join(real, 'adapters', 'claude-code', 'mcp-http-bridge.mjs'),
    join(adapter, 'mcp-http-bridge.mjs'),
  )
  // OpenAB passes the adapter only the runtime's own environment, so the fixture's is set here.
  writeFileSync(
    join(adapter, 'agent.mjs'),
    [
      ...Object.entries(settings).map(
        ([key, value]) => `process.env.${key} = ${JSON.stringify(value)}`,
      ),
      `await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'acp-fixture.mjs')).href)})`,
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(root, 'manifest.json'),
    JSON.stringify({
      ...manifest,
      adapters: {
        [provider]: { entry: 'agent.mjs', version: manifest.adapters[provider]?.version },
      },
    }),
  )

  return root
}

/**
 * Claude Code installed and signed in as `ownerId` on the computer, as fixture-claude.mjs's
 * sign-in leaves it, or the computer's own `codex`, which never is a vendor's CLI. For
 * startSecondComputer's `prepare` and `env`.
 */
export function signedInAgent(ownerId: string, provider: 'claude-code' | 'codex' = 'claude-code') {
  return {
    prepare: (home: string, agentHome: string) => {
      const bin = join(home, '.local', 'bin')

      mkdirSync(bin, { recursive: true })
      if (provider === 'codex') {
        writeFileSync(
          join(bin, 'codex'),
          [
            '#!/bin/sh',
            'case "$*" in',
            '  *--version*) echo "codex-cli 0.169.0" ;;',
            '  *login*status*) echo "Logged in using ChatGPT" ;;',
            '  *) exit 0 ;;',
            'esac',
            '',
          ].join('\n'),
          { mode: 0o755 },
        )

        return
      }
      const config = join(agentHome, 'users', ownerId, 'claude-home')

      copyFileSync(join(import.meta.dirname, 'fixture-claude.mjs'), join(bin, 'claude'))
      chmodSync(join(bin, 'claude'), 0o755)
      mkdirSync(config, { recursive: true })
      writeFileSync(
        join(config, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'e2e', subscriptionType: 'max' } }),
      )
    },
  }
}

/** A teammate's own signed-in computer, the agent a member runs on when no team agent exists. */
export async function startMemberComputer(stack: Stack, member: { id: string; token: string }) {
  const computer = await startSecondComputer(stack, `E2E agent of ${member.id.slice(-6)}`, {
    token: member.token,
    runtimeDir: fixtureBundle(stack, `member-${member.id.slice(-6)}`, join(artifacts, 'release'), {
      provider: 'claude-code',
      env: {},
    }),
    ...signedInAgent(member.id),
  })

  await agentOnline(stack, member.token, computer.deviceId)

  return computer
}

/** Waits for a computer's agent to answer; its tunnel is open before that, and a turn sent in between finds it offline. */
export async function agentOnline(stack: Stack, token: string, deviceId: string) {
  await until(`the agent on ${deviceId} to be online`, async () => {
    const listed = await fetch(`${stack.apiUrl}/teams/${stack.teamId}/agent-runtimes`, {
      headers: { authorization: `Bearer ${token}` },
    })
    const { runtimes = [] } = (await listed.json()) as {
      runtimes?: { local?: { deviceId: string; online?: boolean } }[]
    }

    return runtimes.some(
      (runtime) => runtime.local?.deviceId === deviceId && runtime.local.online === true,
    )
  })
}

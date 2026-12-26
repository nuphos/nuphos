import { execFile } from 'node:child_process'
import path from 'node:path'

import { cmdShell } from '../../../../runtime/image/cmd-shell.mjs'

import {
  envValue,
  executable,
  forgetWindowsStorePackages,
  homeOf,
  powershellPath,
} from './agent-cli-apps.ts'
import { LOCAL_AGENT_NAMES, WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS } from './providers.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

const INSTALL_TIMEOUT_MS = 10 * 60_000

type Command = { file: string; args: string[]; shell?: boolean }

/** Every agent Nuphos can install. */
export const INSTALLABLE = [
  'claude-code',
  'codex',
  'antigravity',
  'pi',
  'grok',
  'hermes',
  'opencode',
  'dsh',
  'cursor',
  'codebuddy',
  'minimax',
  'copilot',
  'omp',
] as const

type Installable = (typeof INSTALLABLE)[number]

/** The npm package each vendor installs its CLI as. */
const NPM_PACKAGE = {
  codex: '@openai/codex',
  pi: '@earendil-works/pi-coding-agent',
  opencode: 'opencode-ai',
  // Every release so far is a prerelease, which a bare name never matches.
  dsh: '@deepseek-ai/dsh@latest',
  codebuddy: '@tencent-ai/codebuddy-code',
  minimax: '@minimax-ai/code',
  copilot: '@github/copilot',
}

/** The Node.js range `@minimax-ai/code` declares in its `engines`; npm only warns about a miss. */
export function minimaxNodeSupported(version: string): boolean {
  const [major, minor] = version.replace(/^v/u, '').split('.').map(Number)

  return (major === 22 && minor >= 19) || (major >= 24 && major < 27)
}

/** Fails fast, with the reason, when the `node` that would run mcode is outside that range. */
function checkMinimaxNode(env: NodeJS.ProcessEnv): Promise<void> {
  const node = onPath('node', env)

  if (!node) return Promise.resolve()

  return new Promise((resolve, reject) => {
    execFile(node, ['--version'], { env, timeout: 10_000, windowsHide: true }, (error, stdout) => {
      const version = stdout.trim()

      if (error || minimaxNodeSupported(version)) return resolve()
      reject(
        new Error(
          `MiniMax Code needs Node.js 22.19 to 22.x or 24 and newer, but this computer has ${version}. Install a supported Node.js from https://nodejs.org, then try again.`,
        ),
      )
    })
  })
}

/**
 * Makes every `curl` the vendor script runs give up on a dead connection (no connection in 20 s, or
 * under 1 KB/s for 60 s) instead of waiting out INSTALL_TIMEOUT_MS, so a stalled download fails with
 * the manual command at hand. An exported function leaves the script and the user's own curl config
 * (proxy settings) untouched. A slow but moving download is not cut.
 */
const CURL_GIVES_UP =
  'curl() { command curl --connect-timeout 20 --speed-limit 1024 --speed-time 60 "$@"; }; export -f curl'

/** The vendors whose own script installs their CLI: macOS and Linux, then Windows if it runs there. */
const SCRIPT: Partial<Record<Installable, [string, string?]>> = {
  'claude-code': [
    'curl -fsSL https://claude.ai/install.sh | bash',
    'irm https://claude.ai/install.ps1 | iex',
  ],
  grok: ['curl -fsSL https://x.ai/cli/install.sh | bash', 'irm https://x.ai/cli/install.ps1 | iex'],
  // https://antigravity.google/docs/getting-started
  antigravity: [
    'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    'irm https://antigravity.google/cli/install.ps1 | iex',
  ],
  hermes: [
    'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive',
    '& ([scriptblock]::Create((irm https://hermes-agent.nousresearch.com/install.ps1))) -NonInteractive',
  ],
  // Its Windows login lives in APPDATA, which Nuphos does not share with a conversation yet.
  cursor: ['curl -fsSL https://cursor.com/install | bash'],
  // https://github.com/can1357/oh-my-pi: a standalone binary in ~/.local/bin, or %LOCALAPPDATA%\omp.
  omp: ['curl -fsSL https://omp.sh/install | bash', 'irm https://omp.sh/install.ps1 | iex'],
}

/** Whether the agent installs from npm, and so lands in ~/.local/bin on macOS and Linux. */
export const installsFromNpm = (provider: string): boolean => provider in NPM_PACKAGE

function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const names = process.platform === 'win32' ? [`${name}.cmd`, `${name}.exe`] : [name]

  for (const dir of (envValue(env, 'PATH') ?? '').split(path.delimiter).filter(Boolean))
    for (const candidate of names)
      if (executable(path.join(dir, candidate))) return path.join(dir, candidate)

  return null
}

/** Each vendor's own installer for this platform; none of them needs administrator rights. */
export function installCommand(provider: Installable, env: NodeJS.ProcessEnv): Command | null {
  const windows = process.platform === 'win32'
  // The end-to-end harness's stand-in, so a run installs no vendor's CLI.
  const standIn = envValue(env, 'NUPHOS_E2E_AGENT_INSTALLER')

  if (standIn) return { file: '/bin/sh', args: [standIn, provider] }
  const script = SCRIPT[provider]

  if (script) {
    const [posix, powershell] = script

    if (!windows) return { file: '/bin/bash', args: ['-c', `${CURL_GIVES_UP}; ${posix}`] }
    if (!powershell) return null

    return {
      file: powershellPath(env),
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', powershell],
    }
  }

  // CodeBuddy's npm command is a .cmd there, which the shim cannot start without a shell.
  if (windows && WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS.includes(provider)) return null
  const npm = onPath('npm', env)
  const pkg = NPM_PACKAGE[provider as keyof typeof NPM_PACKAGE]

  // Into ~/.local, where findAgentCli already looks: the user's own npm prefix may not be on PATH.
  if (npm)
    return cmdShell(npm, [
      'install',
      '-g',
      ...(windows ? [] : ['--prefix', path.join(homeOf(env), '.local')]),
      pkg,
    ])
  // Without Node.js, Windows gets Codex from the ChatGPT app, which ships codex.exe.
  const winget = windows && provider === 'codex' ? onPath('winget', env) : null

  if (winget)
    return {
      file: winget,
      args: [
        'install',
        '--id',
        '9PLM9XGG6VKS',
        '--source',
        'msstore',
        '--accept-package-agreements',
        '--accept-source-agreements',
        '--disable-interactivity',
      ],
    }

  return null
}

/** Installs the agent's CLI the way its vendor documents, as the signed-in user. */
export function installAgentCli(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const installable = (INSTALLABLE as readonly string[]).includes(provider)
  const command = installable ? installCommand(provider as Installable, env) : null

  // Only the npm installs can find nothing to run: this computer has no Node.js.
  if (!command)
    return Promise.reject(
      new Error(
        process.platform === 'win32' && WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS.includes(provider)
          ? `${LOCAL_AGENT_NAMES[provider]} runs as a local runtime on macOS and Linux.`
          : 'Install Node.js from https://nodejs.org there, then try again.',
      ),
    )

  return (provider === 'minimax' ? checkMinimaxNode(env) : Promise.resolve()).then(() =>
    run(command, env),
  )
}

function run(command: Command, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      command.file,
      command.args,
      { env, timeout: INSTALL_TIMEOUT_MS, windowsHide: true, shell: command.shell ?? false },
      (error, stdout, stderr) => {
        forgetWindowsStorePackages()
        if (!error) return resolve()
        // npm ends with an empty `npm error` and the path of its log: keep the lines before them.
        const output = `${stderr}${stdout}`
          .split(/\r?\n/u)
          .filter((line) => line.trim() && !/^npm error\s*$|complete log of this run/u.test(line))
          .slice(-3)
          .join('\n')

        reject(new Error(output || error.message))
      },
    )
  })
}

import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'

import {
  claudeDesktopClis,
  envValue,
  executable,
  homeOf,
  windowsStoreClis,
} from './agent-cli-apps.ts'

import type { LocalAgentProvider } from './agent-cli.ts'

/** Where `bun install -g` links a package's bin: `$BUN_INSTALL/bin`, by default `~/.bun/bin`.
 *  Bun's installer adds it to PATH only in the shell rc file it picks (e.g. ~/.bashrc, which a
 *  macOS login shell skips), so an app or service may not see it. */
function bunBinDirs(home: string, env: NodeJS.ProcessEnv): string[] {
  const own = path.join(home, '.bun', 'bin')
  const install = envValue(env, 'BUN_INSTALL')?.trim()
  const custom = install && path.join(install, 'bin')

  return custom && custom !== own ? [custom, own] : [own]
}

function fallbackDirs(home: string, env: NodeJS.ProcessEnv): string[] {
  if (process.platform === 'win32') {
    const appData = envValue(env, 'APPDATA') ?? path.join(home, 'AppData', 'Roaming')
    const localAppData = envValue(env, 'LOCALAPPDATA') ?? path.join(home, 'AppData', 'Local')

    return [
      path.join(home, '.local', 'bin'),
      // Grok Build's own installer (x.ai/cli/install.ps1), which leaves PATH alone.
      path.join(home, '.grok', 'bin'),
      // Antigravity's own installer (antigravity.google/cli/install.ps1), which leaves PATH alone.
      path.join(localAppData, 'agy', 'bin'),
      // Oh My Pi's own installer (omp.sh/install.ps1).
      path.join(localAppData, 'omp'),
      path.join(appData, 'npm'),
      ...bunBinDirs(home, env),
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      // Command aliases of Microsoft Store apps.
      path.join(localAppData, 'Microsoft', 'WindowsApps'),
    ]
  }

  return [
    // Also where Antigravity's own installer (antigravity.google/cli/install.sh) puts `agy`.
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    // Grok Build's own installer (x.ai/cli/install.sh), which leaves PATH alone.
    path.join(home, '.grok', 'bin'),
    // OpenCode's own installer (opencode.ai/install), which only adds it to PATH in some shells.
    path.join(home, '.opencode', 'bin'),
    ...bunBinDirs(home, env),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
}

/** The CLI a macOS desktop app ships inside itself. */
const MAC_APP_CLI: Partial<Record<LocalAgentProvider, string>> = {
  codex: path.join('ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
  opencode: path.join('OpenCode.app', 'Contents', 'Resources', 'opencode-cli'),
}

/** The CLI a desktop app ships, for users without a separate install: the ChatGPT app carries
 *  Codex, and the OpenCode app carries OpenCode as `opencode-cli`, never on PATH. */
function appClis(provider: LocalAgentProvider, home: string, env: NodeJS.ProcessEnv): string[] {
  if (process.platform === 'darwin') {
    const inside = MAC_APP_CLI[provider]

    return inside
      ? ['/Applications', path.join(home, 'Applications')].map((dir) => path.join(dir, inside))
      : []
  }
  if (provider !== 'opencode') return []
  if (process.platform === 'win32') {
    const localAppData = envValue(env, 'LOCALAPPDATA') ?? path.join(home, 'AppData', 'Local')

    return [path.join(localAppData, 'Programs', 'OpenCode', 'resources', 'opencode-cli.exe')]
  }

  return ['/opt/OpenCode/resources/opencode-cli']
}

/** The package's own shim behind `<VOLTA_HOME>\bin\<name>.cmd`, which only says `volta run`. */
function voltaShim(file: string, shim: string): string | undefined {
  if (!/^@echo off\s+volta run %~n0 %\*\s*$/iu.test(shim)) return undefined
  const tools = path.join(path.dirname(file), '..', 'tools')
  const name = path.basename(file, path.extname(file))

  try {
    const bin = JSON.parse(
      readFileSync(path.join(tools, 'user', 'bins', `${name}.json`), 'utf8'),
    ) as {
      package: string
    }

    // Only a plain package name, so the path stays inside Volta's packages.
    if (!/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/u.test(bin.package)) return undefined

    return path.join(tools, 'image', 'packages', ...bin.package.split('/'), `${name}.cmd`)
  } catch {
    return undefined
  }
}

/** The file under `node_modules` that a Windows `.cmd` shim runs, else the file itself.
 *  npm's shim has it directly below, pnpm's a few folders down, in its global store. Yarn's global
 *  bin only calls a second shim in `node_modules\.bin`, which runs `..\<package>`, and Volta's
 *  only starts Volta; only that one hop to another shim is followed. */
function shimRuns(file: string, entry: RegExp, follow = true): string {
  if (path.extname(file).toLowerCase() !== '.cmd') return file
  let shim: string

  try {
    shim = readFileSync(file, 'utf8')
  } catch {
    return file
  }
  const below = (relative?: string) =>
    relative && path.join(path.dirname(file), ...relative.split('\\'))
  const forwarded =
    below(/^@"%~dp0\\([^"%]+\.cmd)"\s+%\*\s*$/iu.exec(shim)?.[1]) ?? voltaShim(file, shim)
  const target = forwarded ?? below(entry.exec(shim)?.[1])

  if (!target || !executable(target)) return file
  if (!forwarded) return target
  const runs = follow ? shimRuns(target, entry, false) : target

  return runs === target ? file : runs
}

/**
 * npm and pnpm install a CLI on Windows as a `.cmd` shim, and for a package whose bin is an
 * executable (Claude Code's `claude.exe`, OpenCode's `opencode.exe`) the shim just runs it.
 * Agents spawn their CLI without a shell, and Node refuses to spawn a .cmd that way (EINVAL), so
 * they get the executable the shim runs.
 */
export function npmShimTarget(file: string): string {
  // A shim around a Node script names `%dp0%\node.exe` too, which is not the CLI.
  return shimRuns(file, /"%~?dp0%?\\((?:(?:[^"%:]+\\)?node_modules|\.\.)\\[^"]+\.exe)"/iu)
}

/**
 * Claude Code up to 2.1.112 installs as a Node script, which its adapter starts with `node` when
 * given the script itself. Only the adapter gets it: Windows cannot run a script file to probe it.
 */
export function claudeCodeScript(file: string): string {
  return shimRuns(
    file,
    /"%~?dp0%?\\((?:(?:[^"%:]+\\)?node_modules|\.\.)\\@anthropic-ai\\claude-code\\cli\.js)"/iu,
  )
}

/**
 * npm installs GitHub Copilot CLI's `copilot` as a Node script that only starts the native binary
 * of the platform package installed beside it, and that script needs a recent Node: under an
 * older `node` first on PATH it exits at once ("no platform package found"). Agents run the
 * native binary directly when it is there, so the `node` on PATH does not matter.
 */
export function copilotNativeBinary(file: string): string {
  let loader: string

  try {
    if (path.extname(file).toLowerCase() === '.cmd') {
      const relative = /"%~?dp0%?\\(node_modules\\@github\\copilot\\npm-loader\.js)"/iu.exec(
        readFileSync(file, 'utf8'),
      )?.[1]

      if (!relative) return file
      loader = path.join(path.dirname(file), ...relative.split('\\'))
    } else loader = realpathSync(file)
  } catch {
    return file
  }
  if (path.basename(loader) !== 'npm-loader.js') return file
  const pkg = path.dirname(loader)
  // The loader's own order: a musl Linux tries its own package first.
  const platforms: string[] =
    process.platform === 'linux' ? ['linuxmusl', 'linux'] : [process.platform]

  for (const platform of platforms) {
    const name = `copilot-${platform}-${process.arch}`

    for (const dir of [
      path.join(pkg, 'node_modules', '@github', name),
      path.join(pkg, '..', name),
    ]) {
      const binary = platformEntry(dir)

      if (binary && executable(binary)) return binary
    }
  }

  return file
}

/** The file a platform package exports as its entry: the native binary. */
function platformEntry(dir: string): string | null {
  try {
    const { exports } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      exports?: unknown
    }
    const entry =
      typeof exports === 'string'
        ? exports
        : (exports as Record<string, unknown> | undefined)?.['.']

    return typeof entry === 'string' ? path.join(dir, entry) : null
  } catch {
    return null
  }
}

/** The last CLI found inside a Microsoft Store app, which only an async lookup can find, or picked by hand. */
export const storeCli: Partial<Record<LocalAgentProvider, string>> = {}

/** The command each agent installs as, when it is not the provider's own id. */
const CLI_NAME: Partial<Record<LocalAgentProvider, string>> = {
  'claude-code': 'claude',
  antigravity: 'agy',
  cursor: 'cursor-agent',
  minimax: 'mcode',
}

/** The CLI a terminal would run, falling back to the installers' default locations and
 *  then to the copy a desktop app (Claude, ChatGPT) keeps for itself. */
export function findAgentCli(provider: LocalAgentProvider, env: NodeJS.ProcessEnv): string | null {
  const home = homeOf(env)
  const dirs = [
    ...(envValue(env, 'PATH') ?? '').split(path.delimiter).filter(Boolean),
    ...fallbackDirs(home, env),
    // Claude Code is no Store app: a claude.exe among their aliases is an older Claude Desktop.
  ].filter(
    (dir) => provider !== 'claude-code' || path.basename(dir).toLowerCase() !== 'windowsapps',
  )
  const command = CLI_NAME[provider] ?? provider
  const names = process.platform === 'win32' ? [`${command}.exe`, `${command}.cmd`] : [command]

  for (const file of [
    ...dirs.flatMap((dir) => names.map((name) => path.join(dir, name))),
    ...appClis(provider, home, env),
  ])
    if (executable(file))
      return provider === 'copilot' ? copilotNativeBinary(file) : npmShimTarget(file)
  if (provider === 'claude-code') {
    const [desktop] = claudeDesktopClis(env)

    if (desktop) return desktop
  }
  const stored = storeCli[provider]

  return stored && executable(stored) ? stored : null
}

/** findAgentCli, after also looking inside the Microsoft Store apps on Windows. */
export async function locateAgentCli(
  provider: LocalAgentProvider,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const found = findAgentCli(provider, env)

  if (found || process.platform !== 'win32') return found
  const [store] = await windowsStoreClis(provider)

  if (store) storeCli[provider] = store

  return store ?? null
}

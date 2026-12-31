// Stages what the Local runtime ships inside the app, per target:
//   build/local-runtime/<platform>-<arch>/{openab[.exe], adapters/<agent>/, manifest.json}
//
//   node local-runtime/prepare.mjs [--targets darwin-arm64,darwin-x64] [--openab <binary> | --no-openab] [--require]
//
// The adapters are this repository's apps/runtime/image adapters, patched as
// the image patches them.
// openab is built from apps/runtime/openab unless --openab (or
// NUPHOS_OPENAB_BINARY) supplies one. Its build lives in ~/.cache/nuphos, so
// every checkout on this computer shares it. Without --require a target that cannot
// get an openab binary is staged without one, and the app reports the Local
// runtime as unavailable in that build.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { patchDesktopAdapter, patchDesktopBridge, patchDesktopShim } from './adapter-patches.mjs'
import { findBrokenLinks, findMissingShared } from './bundle-check.mjs'
import {
  ATTACHMENT_JOB,
  bundleStamp,
  OPENAB_DIR,
  openabRevision,
  RUNTIME_DIR,
  RUNTIME_SOURCES,
  SESSION_HOMES_JOB,
  stagedStamp,
} from './bundle-stamp.mjs'

<<<<<<< ours
// openab pins no toolchain, so this keeps a runner image's rustc out of the build.
const RUST_TOOLCHAIN = '1.99.0'
=======
export const NUPHOS_RUNTIME_COMMIT = 'c32595ab3b69db57843a07b7b0aaf2b5c74d1a98'
export const OPENAB_COMMIT = '79848bc18b9c694ba40fcb08e0784faa5feeb146'
>>>>>>> theirs

/** One nuphos-runtime adapter per agent the desktop can run, patched as its image patches it. */
export const ADAPTERS = {
  'claude-code': {
    dir: 'claude-agent-acp',
    patchTarget: 'node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js',
    entry: 'node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js',
    version: 'claude-agent-acp@0.74.0',
  },
  codex: {
    dir: 'codex-acp',
    patchTarget: 'node_modules/@agentclientprotocol/codex-acp/dist/index.js',
    entry: 'node_modules/@agentclientprotocol/codex-acp/dist/index.js',
    version: 'codex-acp@1.1.4',
  },
  // Agents that speak ACP themselves run behind the image's ACP shim, on the
  // computer's own CLI.
  grok: { shim: true, entry: 'index.mjs', version: 'grok@acp-shim' },
  antigravity: { shim: true, entry: 'index.mjs', version: 'antigravity-cli@acp-shim' },
  opencode: { shim: true, entry: 'index.mjs', version: 'opencode@acp-shim' },
  dsh: { shim: true, entry: 'index.mjs', version: 'dsh@acp-shim' },
  hermes: { shim: true, entry: 'index.mjs', version: 'hermes@acp-shim' },
  // Pi speaks its own RPC: the shim runs it through the pi-acp adapter, installed beside it.
  cursor: { shim: true, entry: 'index.mjs', version: 'cursor@acp-shim' },
  codebuddy: { shim: true, entry: 'index.mjs', version: 'codebuddy@acp-shim' },
  minimax: { shim: true, entry: 'index.mjs', version: 'minimax@acp-shim' },
  copilot: { shim: true, entry: 'index.mjs', version: 'copilot@acp-shim' },
  omp: { shim: true, entry: 'index.mjs', version: 'omp@acp-shim' },
  custom: { shim: true, entry: 'index.mjs', version: 'custom@acp-shim' },
  pi: { shim: true, dir: 'pi-acp', entry: 'index.mjs', version: 'pi-acp@0.0.34' },
}
/** The shim and the modules it imports, as the image ships them. */
export const SHIM_SOURCES = [
  'acp-shim.mjs',
  'agent-adopt.mjs',
  'cmd-shell.mjs',
  'copilot-session.mjs',
  'hermes-session.mjs',
  'omp-config.yml',
  'opencode-mcp-ask/index.mjs',
  'opencode-session.mjs',
  'pi-session.mjs',
  'process-death.mjs',
  'mcp-aliases.mjs',
  'mcp-bridge-config.mjs',
  'mcp-http-bridge.mjs',
  'minimax-auth.mjs',
  'runtime-defaults.mjs',
  'reply-images.mjs',
  'reply-image-stream.mjs',
  'session-home.mjs',
  'antigravity-provider.mjs',
]
const RUST_TARGETS = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'win32-x64': 'x86_64-pc-windows-msvc',
}

const desktopDir = dirname(dirname(fileURLToPath(import.meta.url)))
const outRoot = join(desktopDir, 'build', 'local-runtime')
const cache = join(outRoot, '.cache')

function run(command, args, cwd) {
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32' && command === 'npm',
  })
}

function hasCommand(command) {
  try {
    execFileSync(command, ['--version'], { stdio: 'ignore' })

    return true
  } catch {
    return false
  }
}

function buildShim(provider, out) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  for (const file of SHIM_SOURCES) cpSync(join(RUNTIME_DIR, file), join(out, file))
  const patch = (file, transform) =>
    writeFileSync(join(out, file), transform(readFileSync(join(out, file), 'utf8')))

  patch('mcp-bridge-config.mjs', patchDesktopBridge)
  patch('acp-shim.mjs', patchDesktopShim)
  writeFileSync(
    join(out, 'index.mjs'),
    `import { runShim } from './acp-shim.mjs'\n\nrunShim({ provider: ${JSON.stringify(provider)} })\n`,
  )
  // The adapter the shim runs the agent through, at the version its lockfile pins.
  const { dir } = ADAPTERS[provider]

  if (dir) {
    for (const file of ['package.json', 'package-lock.json'])
      cpSync(join(RUNTIME_DIR, dir, file), join(out, file))
    run(
      'npm',
      ['ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'],
      out,
    )
    rmSync(join(out, 'node_modules', '.bin'), { recursive: true, force: true })
  }
  writeFileSync(join(out, '.complete'), '')

  return out
}

async function buildAdapter(provider) {
  const adapter = ADAPTERS[provider]
  const out = join(cache, `adapter-${provider}-${bundleStamp()}`)

  if (existsSync(join(out, '.complete'))) return out
  if (adapter.shim) return buildShim(provider, out)
  const work = join(cache, `adapter-work-${provider}`)

  rmSync(work, { recursive: true, force: true })
  for (const file of RUNTIME_SOURCES) {
    mkdirSync(dirname(join(work, file)), { recursive: true })
    cpSync(join(RUNTIME_DIR, file), join(work, file))
  }
  const adapterDir = join(work, adapter.dir)

  run(
    'npm',
    ['ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'],
    adapterDir,
  )
  const target = join(adapterDir, adapter.patchTarget)

  run(process.execPath, ['patch-adapter.mjs', target], adapterDir)
  writeFileSync(target, patchDesktopAdapter(readFileSync(target, 'utf8'), provider))
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  rmSync(join(adapterDir, 'node_modules', '.bin'), { recursive: true, force: true })
  cpSync(join(adapterDir, 'node_modules'), join(out, 'node_modules'), {
    recursive: true,
    verbatimSymlinks: true,
  })
  cpSync(join(adapterDir, 'package.json'), join(out, 'package.json'))
  cpSync(join(work, 'mcp-http-bridge.mjs'), join(out, 'mcp-http-bridge.mjs'))
  writeFileSync(join(out, '.complete'), '')
  rmSync(work, { recursive: true, force: true })

  return out
}

/**
 * The Cua Driver (MIT, github.com/trycua/cua) behind `local_cua` on a Mac or a Windows computer,
 * pinned to one release and a digest per archive. Its LICENSE and THIRD_PARTY_NOTICES ship beside
 * it. The Mac's archive is universal; Windows publishes one per architecture.
 */
const CUA_DRIVER = {
  version: '0.73.0',
  archives: {
    'darwin-universal': {
      ext: 'tar.gz',
      sha256: '9e2451ab3f2a41049c8fc6ff2ade97f30e37f0bdbfe28945c9fd8a85378f5035',
    },
    'windows-x86_64': {
      ext: 'zip',
      sha256: '5b18998aabbd3e3f6b5d0f25473ff661dc167ec3d5e906daf614c22abf78cced',
    },
    'windows-arm64': {
      ext: 'zip',
      sha256: '0426cf18d7be78191148ae001f6ed3b0c5848e3863e80a58ec5a1f67ae6a3665',
    },
  },
}

/** The tar that reads a .zip: the one Windows ships beside its shell, and elsewhere the one on PATH. */
function bsdtar() {
  return process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar'
}

/** Downloads one pinned Cua Driver archive once, verifies its digest, and returns its directory. */
function cuaDriverRelease(flavour) {
  const { ext, sha256 } = CUA_DRIVER.archives[flavour]
  const name = `cua-driver-rs-${CUA_DRIVER.version}-${flavour}`
  const dir = join(homedir(), '.cache', 'nuphos', name)
  const archive = `${dir}.${ext}`

  if (existsSync(dir)) return dir
  const partial = `${dir}.partial`

  rmSync(partial, { recursive: true, force: true })
  mkdirSync(partial, { recursive: true })
  run('curl', [
    '-fsSL',
    '-o',
    archive,
    `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${CUA_DRIVER.version}/${name}.${ext}`,
  ])
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex')

  if (digest !== sha256) throw new Error(`${name}.${ext} has sha256 ${digest}`)
  // bsdtar, the tar macOS and Windows ship, reads the .zip too; a Windows bundle is built there.
  // Windows is named by its full path: on PATH a Git Bash GNU tar can come first, and that one
  // reads neither a .zip nor the `C:` a Windows path starts with.
  run(bsdtar(), ['-xf', archive, '-C', partial])
  renameSync(join(partial, name), dir)
  rmSync(partial, { recursive: true })
  rmSync(archive)

  return dir
}

/**
 * Stages the driver this target runs: a Mac's thinned to its architecture and ad-hoc signed until
 * a release signs it as Nuphos, or a Windows computer's `cua-driver.exe`, which the release
 * already builds per architecture. The helpers beside it in the Windows archive stay out: the
 * driver imports none of them, and its uiAccess worker is a default-off daemon-internal boundary.
 */
function stageCuaDriver(out, target) {
  const arch = target.endsWith('arm64') ? 'arm64' : 'x86_64'

  if (target.startsWith('win32')) {
    const dir = cuaDriverRelease(`windows-${arch}`)

    cpSync(join(dir, 'cua-driver.exe'), join(out, 'cua-driver.exe'))
    stageCuaDriverNotices(dir, out)

    return
  }
  const dir = cuaDriverRelease('darwin-universal')

  run('lipo', [join(dir, 'cua-driver'), '-thin', arch, '-output', join(out, 'cua-driver')])
  run('codesign', ['--force', '--sign', '-', join(out, 'cua-driver')])
  stageCuaDriverNotices(dir, out)
}

function stageCuaDriverNotices(dir, out) {
  cpSync(join(dir, 'LICENSE'), join(out, 'cua-driver-LICENSE'))
  cpSync(join(dir, 'THIRD_PARTY_NOTICES.md'), join(out, 'cua-driver-THIRD_PARTY_NOTICES.md'))
}

/**
 * The screen's WebRTC peer (rtc-host.ts) for a Mac or a Linux desktop pool, a static Go program
 * with no C in it. Without Go the build has none, and viewers get the screen over the tunnel as before.
 */
function buildRtcHost(out, target) {
  try {
    execFileSync('go', ['version'], { stdio: 'ignore' })
  } catch {
    console.warn('[local-runtime] no Go toolchain: this build offers screens without WebRTC')

    return
  }
  const [os, arch] = target.split('-')
  const go = {
    cwd: join(desktopDir, 'local-runtime', 'rtc-host'),
    env: {
      ...process.env,
      GOOS: os,
      GOARCH: arch === 'arm64' ? 'arm64' : 'amd64',
      CGO_ENABLED: '0',
    },
  }

  execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', join(out, 'rtc-host'), '.'], {
    ...go,
    stdio: 'inherit',
  })
  // Pion and the rest are MIT or BSD: their licences ship beside the binary they are built into.
  const modules = execFileSync(
    'go',
    [
      'list',
      '-deps',
      '-f',
      '{{with .Module}}{{if not .Main}}{{.Path}} {{.Dir}}{{end}}{{end}}',
      '.',
    ],
    go,
  )
  const notices = [...new Set(modules.toString().split('\n').filter(Boolean))].map((line) => {
    const [module, dir] = line.split(' ')
    const texts = readdirSync(dir)
      .filter((name) => /^(licen[cs]e|copying|notice|patents)/i.test(name))
      .filter((name) => statSync(join(dir, name)).isFile())
      .map((name) => readFileSync(join(dir, name), 'utf8'))

    if (texts.length === 0) throw new Error(`rtc-host: ${module} has no licence file`)

    return `${module}\n\n${texts.join('\n')}`
  })
  const goroot = execFileSync('go', ['env', 'GOROOT'], go).toString().trim()
  notices.push(`Go standard library\n\n${readFileSync(join(goroot, 'LICENSE'), 'utf8')}`)
  // Not built in: the OpenH264 a Linux computer downloads from Cisco, whose terms ask for this.
  if (os === 'linux')
    notices.push(readFileSync(join(go.cwd, 'OPENH264-BINARY-LICENSE.txt'), 'utf8'))

  writeFileSync(join(out, 'rtc-host-LICENSES.txt'), notices.join(`\n${'-'.repeat(72)}\n\n`))
}

function buildOpenab(target, revision) {
  const triple = RUST_TARGETS[target]

  if (!triple || !revision) return null
  const name = target.startsWith('win32') ? 'openab.exe' : 'openab'
  const cacheDir = join(homedir(), '.cache', 'nuphos')
  const binary = join(cacheDir, `openab-${revision}`, 'target', triple, 'release', name)

  // A revision names its source, so a built binary is final. Release jobs
  // restore it from the cache openab-cache.yml fills, and compile only on a miss.
  if (existsSync(binary)) return binary
  if (!hasCommand('cargo')) return null
  // One target directory for every revision keeps a rebuild after an edit incremental.
  const targetDir = join(cacheDir, 'openab-target')
  const rustup = hasCommand('rustup')

  if (rustup)
    run(
      'rustup',
      ['toolchain', 'install', RUST_TOOLCHAIN, '--profile', 'minimal', '--target', triple],
      OPENAB_DIR,
    )
  run(
    'cargo',
    [
      ...(rustup ? [`+${RUST_TOOLCHAIN}`] : []),
      'build',
      '--release',
      '--locked',
      '--features',
      'unified',
      '--target',
      triple,
      '--target-dir',
      targetDir,
    ],
    OPENAB_DIR,
  )
  mkdirSync(dirname(binary), { recursive: true })
  cpSync(join(targetDir, triple, 'release', name), binary)

  return binary
}

export async function prepare({ targets, openab, skipOpenab, require }) {
  const adapters = {}
  const revision = openabRevision()

  for (const provider of Object.keys(ADAPTERS)) adapters[provider] = await buildAdapter(provider)

  for (const target of targets) {
    const final = join(outRoot, target)
    const out = `${final}.staging`
    const binaryName = target.startsWith('win32') ? 'openab.exe' : 'openab'

    rmSync(out, { recursive: true, force: true })
    mkdirSync(out, { recursive: true })
    for (const [provider, dir] of Object.entries(adapters))
      cpSync(dir, join(out, 'adapters', provider), {
        recursive: true,
        verbatimSymlinks: true,
        filter: (path) => !path.endsWith('.complete'),
      })
    cpSync(join(RUNTIME_DIR, ATTACHMENT_JOB), join(out, 'attachment-job.mjs'))
    cpSync(join(RUNTIME_DIR, SESSION_HOMES_JOB), join(out, 'session-home-reclaim-job.mjs'))
    // Each agent's sign-in wrapper openab runs on request from Nuphos, the ones the runtime image ships,
    // and the proxy and CA settings every one of them passes on to its CLI.
    cpSync(join(RUNTIME_DIR, 'network-env.mjs'), join(out, 'network-env.mjs'))
    cpSync(join(RUNTIME_DIR, 'claude-login.mjs'), join(out, 'claude-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'codex-login.mjs'), join(out, 'codex-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'grok-login.mjs'), join(out, 'grok-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'antigravity-login.mjs'), join(out, 'antigravity-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'antigravity-provider.mjs'), join(out, 'antigravity-provider.mjs'))
    cpSync(join(RUNTIME_DIR, 'opencode-login.mjs'), join(out, 'opencode-login.mjs'))
    // Every bash an agent runs sources it to read the current conversation token.
    cpSync(join(RUNTIME_DIR, 'runtime-guard.sh'), join(out, 'runtime-guard.sh'))
    cpSync(join(RUNTIME_DIR, 'dsh-auth.mjs'), join(out, 'dsh-auth.mjs'))
    cpSync(join(RUNTIME_DIR, 'dsh-login.mjs'), join(out, 'dsh-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'dsh-sign-in.mjs'), join(out, 'dsh-sign-in.mjs'))
    cpSync(join(RUNTIME_DIR, 'hermes-login.mjs'), join(out, 'hermes-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'hermes-providers.json'), join(out, 'hermes-providers.json'))
    cpSync(join(RUNTIME_DIR, 'pi-login.mjs'), join(out, 'pi-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'pi-session.mjs'), join(out, 'pi-session.mjs'))
    // How Pi's and DSH's wrappers launch a `.cmd` on Windows.
    cpSync(join(RUNTIME_DIR, 'cmd-shell.mjs'), join(out, 'cmd-shell.mjs'))
    cpSync(join(RUNTIME_DIR, 'browser-login.mjs'), join(out, 'browser-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'cursor-login.mjs'), join(out, 'cursor-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'codebuddy-login.mjs'), join(out, 'codebuddy-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'minimax-auth.mjs'), join(out, 'minimax-auth.mjs'))
    cpSync(join(RUNTIME_DIR, 'minimax-login.mjs'), join(out, 'minimax-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'copilot-auth.mjs'), join(out, 'copilot-auth.mjs'))
    cpSync(join(RUNTIME_DIR, 'copilot-login.mjs'), join(out, 'copilot-login.mjs'))
    cpSync(join(RUNTIME_DIR, 'omp-login.mjs'), join(out, 'omp-login.mjs'))
    // The `panel` job a machine Nuphos made offers, the one the runtime image runs.
    cpSync(join(RUNTIME_DIR, 'panel-job.mjs'), join(out, 'panel-job.mjs'))
    // A Linux Box's one desktop, shared by every session: the MCP wrapper Claude runs there.
    cpSync(
      join(desktopDir, 'local-runtime', 'desktop-session.mjs'),
      join(out, 'desktop-session.mjs'),
    )
    if (target.startsWith('darwin')) {
      const arch = target.endsWith('arm64') ? 'arm64' : 'x86_64'

      run(
        'xcrun',
        [
          'swiftc',
          '-O',
          '-target',
          `${arch}-apple-macosx12.0`,
          join(desktopDir, 'local-runtime', 'computer-use-permission.swift'),
          '-o',
          join(out, 'cua-permission'),
        ],
        desktopDir,
      )
      // This Mac's screen as a desktop, without Screen Sharing (mac-screen.ts).
      run(
        'xcrun',
        [
          'swiftc',
          '-O',
          '-target',
          `${arch}-apple-macosx14.0`,
          join(desktopDir, 'local-runtime', 'mac-screen-host.swift'),
          '-o',
          join(out, 'mac-screen-host'),
        ],
        desktopDir,
      )
      // Point and Ask's picture of what the pointer is over (point-helper.ts).
      run(
        'xcrun',
        [
          'swiftc',
          '-O',
          '-target',
          `${arch}-apple-macosx14.0`,
          join(desktopDir, 'local-runtime', 'point-helper.swift'),
          '-o',
          join(out, 'point-helper'),
        ],
        desktopDir,
      )
      buildRtcHost(out, target)
      stageCuaDriver(out, target)
    }
    if (target.startsWith('linux')) buildRtcHost(out, target)
    if (target.startsWith('win32')) stageCuaDriver(out, target)
    const binary = skipOpenab ? null : (openab ?? buildOpenab(target, revision))

    if (binary) {
      cpSync(binary, join(out, binaryName))
      chmodSync(join(out, binaryName), 0o755)
    } else if (require) {
      throw new Error(`No openab binary for ${target}: install a Rust toolchain or pass --openab`)
    } else {
      console.warn(
        `[local-runtime] ${target}: no openab binary; the Local runtime is unavailable in this build. Install a Rust toolchain (https://rustup.rs) or pass --openab`,
      )
    }
    writeFileSync(
      join(out, 'manifest.json'),
      `${JSON.stringify(
        {
          stamp: stagedStamp(),
          ...(revision ? { openabCommit: revision } : {}),
          adapters: Object.fromEntries(
            Object.entries(ADAPTERS).map(([provider, adapter]) => [
              provider,
              { entry: adapter.entry, version: adapter.version },
            ]),
          ),
          openab: binary ? binaryName : null,
        },
        null,
        2,
      )}\n`,
    )
    const broken = findBrokenLinks(out)

    if (broken.length)
      throw new Error(`${target}: symlinks that leave the bundle: ${broken.join(', ')}`)
    const missing = findMissingShared(out, ADAPTERS)

    if (missing.length)
      throw new Error(`${target}: missing shared runtime code: ${missing.join(', ')}`)
    rmSync(final, { recursive: true, force: true })
    renameSync(out, final)
    console.log(`[local-runtime] staged ${final}`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      targets: { type: 'string', default: `${process.platform}-${process.arch}` },
      openab: { type: 'string' },
      require: { type: 'boolean', default: false },
      'no-openab': { type: 'boolean', default: false },
    },
  })

  await prepare({
    targets: values.targets.split(',').filter(Boolean),
    openab: values.openab ?? process.env.NUPHOS_OPENAB_BINARY,
    skipOpenab: values['no-openab'],
    require: values.require,
  })
}

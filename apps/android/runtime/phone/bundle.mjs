// Assembles bundle.zip, the JavaScript half of the phone runtime the Android app extracts at first start:
//
//   phone.cjs          this directory's phone.ts, bundled by bun
//   rt/                the Codex part of the desktop Local runtime for linux-arm64 (adapters/codex,
//                      codex-login.mjs and a manifest.json listing only Codex), without openab, which
//                      the app ships as libopenab.so, plus the phone's patches (bundle-patches.mjs)
//   tools/             busybox-applets.txt, licences and SOURCES.txt for the executables in executables.json,
//                      and the licences of the npm packages in the Codex adapter (licenses/npm/) and in
//                      npm itself (licenses/npm-cli-packages/)
//   npm/               npm from the pinned Node.js source (../scripts/container/npm.sh), which the
//                      `npm` command (libnpm.so) runs with the bundled node
//
//   node bundle.mjs --out bundle.zip [--executables-out <dir>] [--phone <phone.cjs>]
//
// --executables-out is the output of ../scripts/build-all.sh (or the CI artifacts holding it). The zip
// is reproducible: sorted entries, one fixed timestamp, no extra attributes. Every entry is 0644: the
// app runs nothing in it directly (the JavaScript runs through the bundled node, the executables ship
// as native libraries), so no file needs the executable bit.
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import {
  hasBridgeEnv,
  patchBridgeEntry,
  patchBridgeEnv,
  patchCodexAppServer,
} from './bundle-patches.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const runtimeDir = dirname(here)
const repo = join(runtimeDir, '..', '..', '..')
const desktop = join(repo, 'apps', 'desktop')

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
}

function patchFile(file, transform) {
  writeFileSync(file, transform(readFileSync(file, 'utf8'), file))
}

/**
 * The parts of the desktop runtime (`src`) the phone runs, copied to `rt`: Codex's adapter, its
 * sign-in wrapper with the network settings module it imports, and a manifest.json that lists
 * only Codex. The other adapters, their sign-in
 * wrappers and the desktop's jobs and shell guard stay out: the phone runs no other agent, has no
 * /usr/bin/env for the jobs and no bash to source the guard.
 */
export const RUNTIME_FILES = ['codex-login.mjs', 'network-env.mjs']

export function stageRuntime(src, rt) {
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8'))
  const codex = manifest.adapters?.codex
  if (!codex) throw new Error('Phone bundle: the desktop runtime has no codex adapter')
  mkdirSync(join(rt, 'adapters'), { recursive: true })
  cpSync(join(src, 'adapters', 'codex'), join(rt, 'adapters', 'codex'), {
    recursive: true,
    dereference: true,
  })
  for (const file of RUNTIME_FILES) cpSync(join(src, file), join(rt, file))
  writeFileSync(
    join(rt, 'manifest.json'),
    `${JSON.stringify({ ...manifest, adapters: { codex } }, null, 2)}\n`,
  )
}

/** Applies the phone's changes to the staged Codex adapter. */
export function patchRuntime(rt) {
  const codex = join(rt, 'adapters', 'codex')
  patchFile(
    join(codex, 'node_modules/@agentclientprotocol/codex-acp/dist/index.js'),
    patchCodexAppServer,
  )
  patchFile(join(codex, 'mcp-http-bridge.mjs'), patchBridgeEntry)
  let bridged = 0
  for (const file of walk(codex)) {
    if (!/\.(m|c)?js$/.test(file)) continue
    const source = readFileSync(file, 'utf8')
    if (!hasBridgeEnv(source)) continue
    writeFileSync(file, patchBridgeEnv(source, file))
    bridged++
  }
  if (bridged === 0) throw new Error('Phone bundle patch: no MCP bridge env in the Codex adapter')
}

/** The Apache-2.0 terms from the repository LICENSE, without its copyright appendix. */
function apacheTerms() {
  const text = readFileSync(join(repo, 'LICENSE'), 'utf8')
  const end = text.indexOf('END OF TERMS AND CONDITIONS')
  if (end < 0) throw new Error('Phone bundle: LICENSE has no Apache-2.0 terms')
  return `${text.slice(0, end + 'END OF TERMS AND CONDITIONS'.length)}\n`
}

/**
 * The licence of every npm package in the Codex adapter, under tools/licenses/npm/<name>@<version>/,
 * and a list of them with their declared licences in tools/licenses/npm/PACKAGES.txt. A package
 * that ships no licence file gets the Apache-2.0 terms when it declares Apache-2.0 (@openai/codex
 * does), and fails the build otherwise, unless `withoutText` names the package with that licence.
 */
export function stageNpmLicenses(adapter, tools, group = 'npm', withoutText = {}) {
  const dest = join(tools, 'licenses', group)
  mkdirSync(dest, { recursive: true })
  const lines = []
  for (const file of walk(adapter)) {
    if (!/(^|\/)node_modules\/(@[^/]+\/)?[^@/][^/]*\/package\.json$/.test(file)) continue
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    if (!pkg.name || !pkg.version) continue
    const id = `${pkg.name}@${pkg.version}`
    const license = pkg.license ?? pkg.licenses?.map((l) => l.type).join(' OR ')
    if (!license) throw new Error(`Phone bundle: ${id} declares no licence`)
    const dir = dirname(file)
    const texts = readdirSync(dir).filter((name) => /^(licen[cs]e|copying|notice)/i.test(name))
    mkdirSync(join(dest, id), { recursive: true })
    for (const name of texts) cpSync(join(dir, name), join(dest, id, name), { recursive: true })
    let note = texts.join(' ')
    if (texts.length === 0 && license === 'Apache-2.0') {
      writeFileSync(join(dest, id, 'LICENSE'), apacheTerms())
      note = 'LICENSE (Apache-2.0 terms)'
    } else if (texts.length === 0) {
      if (withoutText[pkg.name] !== license)
        throw new Error(`Phone bundle: ${id} ships no licence text`)
      note = 'none: the package ships no licence text'
    }
    lines.push(`${id}\t${license}\t${note}`)
  }
  writeFileSync(join(dest, 'PACKAGES.txt'), `${[...new Set(lines)].sort().join('\n')}\n`)
}

/** BusyBox applets the phone must not offer: the bundled curl fetches URLs (scripts/container/busybox.sh). */
const DROPPED_APPLETS = ['wget', 'ssl_client']

/**
 * Licences, the BusyBox applet list and the sources of every packaged executable. Returns the npm
 * tree the build produced, if any.
 */
export function stageTools(tools, executablesOut) {
  let npm
  mkdirSync(join(tools, 'licenses'), { recursive: true })
  const outs = executablesOut
    ? [executablesOut, ...readdirSync(executablesOut).map((name) => join(executablesOut, name))]
    : []
  for (const out of outs) {
    if (!statSync(out).isDirectory()) continue
    if (existsSync(join(out, 'licenses')))
      cpSync(join(out, 'licenses'), join(tools, 'licenses'), { recursive: true })
    if (existsSync(join(out, 'busybox-applets.txt'))) {
      const applets = readFileSync(join(out, 'busybox-applets.txt'), 'utf8').split('\n')
      const dropped = applets.filter((a) => DROPPED_APPLETS.includes(a))
      if (dropped.length)
        throw new Error(`Phone bundle: BusyBox still has ${dropped.join(', ')}; fetch URLs with curl`)
      cpSync(join(out, 'busybox-applets.txt'), join(tools, 'busybox-applets.txt'))
    }
    if (existsSync(join(out, 'npm', 'bin', 'npm-cli.js'))) npm = join(out, 'npm')
  }
  cpSync(join(runtimeDir, 'NOTICE'), join(tools, 'NOTICE'))
  const manifest = JSON.parse(readFileSync(join(runtimeDir, 'executables.json'), 'utf8'))
  const lines = manifest.executables.map((e) => {
    const source =
      e.source.type === 'github-release'
        ? `${e.source.repo} ${e.source.tag} ${e.source.asset} (sha256 ${e.source.assetSha256})`
        : `built from pinned sources (${e.source.from}, upstream.env)`
    return `${e.name}\t${e.component} ${e.version ?? ''}\t${e.license}\tsha256 ${e.sha256}\t${source}`
  })
  writeFileSync(join(tools, 'SOURCES.txt'), `${lines.join('\n')}\n`)
  return npm
}

/**
 * Packages in npm that publish no licence file, with the licence they declare. They ship in the
 * Node.js source tarball the same way. A new one, or a changed licence, fails the build.
 */
export const NPM_WITHOUT_LICENSE_TEXT = {
  '@npmcli/agent': 'ISC',
  'spdx-exceptions': 'CC-BY-3.0',
  'spdx-license-ids': 'CC0-1.0',
}

/** npm, for the `npm` command, with the licences of the packages it bundles. */
export function stageNpm(npm, stage) {
  cpSync(npm, join(stage, 'npm'), { recursive: true })
  stageNpmLicenses(
    join(stage, 'npm'),
    join(stage, 'tools'),
    'npm-cli-packages',
    NPM_WITHOUT_LICENSE_TEXT,
  )
}

function writeZip(stage, out, epoch) {
  // Python's zipfile writes exactly the entries, order and timestamps given; zip(1) does not.
  const script = `
import os, sys, time, zipfile
stage, out, epoch = sys.argv[1], sys.argv[2], int(sys.argv[3])
date = time.gmtime(max(epoch, 315532800))[:6]
files = sorted(os.path.relpath(os.path.join(d, f), stage) for d, _, fs in os.walk(stage) for f in fs)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for rel in files:
        path = os.path.join(stage, rel)
        info = zipfile.ZipInfo(rel.replace(os.sep, '/'), date)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        with open(path, 'rb') as f:
            z.writestr(info, f.read())
`
  execFileSync('python3', ['-I', '-c', script, stage, out, String(epoch)], { stdio: 'inherit' })
}

export function assemble({ out, executablesOut, phone }) {
  const stage = mkdtempSync(join(tmpdir(), 'phone-bundle-'))
  try {
    if (phone) cpSync(phone, join(stage, 'phone.cjs'))
    else
      execFileSync(
        'bun',
        [
          'build',
          'phone.ts',
          '--target=node',
          '--format=cjs',
          `--outfile=${join(stage, 'phone.cjs')}`,
        ],
        { cwd: here, stdio: 'inherit' },
      )
    execFileSync(
      process.execPath,
      ['local-runtime/prepare.mjs', '--targets', 'linux-arm64', '--no-openab'],
      { cwd: desktop, stdio: 'inherit' },
    )
    const rt = join(stage, 'rt')
    stageRuntime(join(desktop, 'build', 'local-runtime', 'linux-arm64'), rt)
    patchRuntime(rt)
    const npm = stageTools(join(stage, 'tools'), executablesOut)
    if (npm) stageNpm(npm, stage)
    stageNpmLicenses(join(rt, 'adapters', 'codex'), join(stage, 'tools'))
    const epoch = /^SOURCE_DATE_EPOCH=(\d+)$/m.exec(
      readFileSync(join(runtimeDir, 'upstream.env'), 'utf8'),
    )?.[1]
    rmSync(out, { force: true })
    writeZip(stage, out, Number(epoch ?? 0))
    console.log(`[phone-bundle] ${relative(process.cwd(), out)}: ${walk(stage).length} files`)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: join(here, 'dist', 'bundle.zip') },
      'executables-out': { type: 'string' },
      phone: { type: 'string' },
    },
  })
  mkdirSync(dirname(values.out), { recursive: true })
  assemble({ out: values.out, executablesOut: values['executables-out'], phone: values.phone })
}

// Assembles bundle.zip, the JavaScript half of the phone runtime the Android app extracts at first start:
//
//   phone.cjs          this directory's phone.ts, bundled by bun
//   rt/                the desktop Local runtime for linux-arm64 (adapters, sign-in wrappers, manifest.json)
//                      without openab, which the app ships as libopenab.so, plus the phone's patches
//                      (bundle-patches.mjs) and spawn-shim.cjs
//   tools/             busybox-applets.txt, licences and SOURCES.txt for the executables in executables.json
//
//   node bundle.mjs --out bundle.zip [--executables-out <dir>] [--phone <phone.cjs>]
//
// --executables-out is the output of ../scripts/build-all.sh (or the CI artifacts holding it). The zip
// is reproducible: sorted entries, one fixed timestamp, no extra attributes.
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

/** Applies the phone's changes to a staged desktop runtime. */
export function patchRuntime(rt) {
  const adapters = join(rt, 'adapters')
  patchFile(
    join(adapters, 'codex/node_modules/@agentclientprotocol/codex-acp/dist/index.js'),
    patchCodexAppServer,
  )
  let bridged = 0
  for (const provider of readdirSync(adapters)) {
    const dir = join(adapters, provider)
    patchFile(join(dir, 'mcp-http-bridge.mjs'), patchBridgeEntry)
    for (const file of walk(dir)) {
      if (!/\.(m|c)?js$/.test(file)) continue
      const source = readFileSync(file, 'utf8')
      if (!hasBridgeEnv(source)) continue
      writeFileSync(file, patchBridgeEnv(source, file))
      bridged++
    }
  }
  if (bridged < 2)
    throw new Error(`Phone bundle patch: MCP bridge env found in only ${bridged} files`)
  cpSync(join(here, 'spawn-shim.cjs'), join(rt, 'spawn-shim.cjs'))
}

/** Licences, the BusyBox applet list and the sources of every packaged executable. */
export function stageTools(tools, executablesOut) {
  mkdirSync(join(tools, 'licenses'), { recursive: true })
  const outs = executablesOut
    ? [executablesOut, ...readdirSync(executablesOut).map((name) => join(executablesOut, name))]
    : []
  for (const out of outs) {
    if (!statSync(out).isDirectory()) continue
    if (existsSync(join(out, 'licenses')))
      cpSync(join(out, 'licenses'), join(tools, 'licenses'), { recursive: true })
    if (existsSync(join(out, 'busybox-applets.txt')))
      cpSync(join(out, 'busybox-applets.txt'), join(tools, 'busybox-applets.txt'))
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
    cpSync(join(desktop, 'build', 'local-runtime', 'linux-arm64'), rt, {
      recursive: true,
      dereference: true,
    })
    patchRuntime(rt)
    stageTools(join(stage, 'tools'), executablesOut)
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

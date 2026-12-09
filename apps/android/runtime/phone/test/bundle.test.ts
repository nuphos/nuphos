import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { patchDesktopBridge } from '../../../../desktop/local-runtime/adapter-patches.mjs'
import { stageTools } from '../bundle.mjs'
import { patchBridgeEntry, patchBridgeEnv, patchCodexAppServer } from '../bundle-patches.mjs'
import { runtimeAdapter } from '../phone-lib.ts'

const image = path.join(import.meta.dirname, '../../../../runtime/image')

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'phone-bundle-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the MCP bridge keeps the Android library path, CA roots and TMPDIR', async (t) => {
  const source = readFileSync(path.join(image, 'mcp-bridge-config.mjs'), 'utf8')
  const dir = tempDir(t)
  const file = path.join(dir, 'mcp-bridge-config.mjs')
  writeFileSync(file, patchBridgeEnv(patchDesktopBridge(source)))
  for (const name of readFileSync(file, 'utf8').matchAll(/from '\.\/([\w-]+\.mjs)'/g))
    writeFileSync(path.join(dir, name[1]), readFileSync(path.join(image, name[1])))
  const { nuphosBridgeMcpServers } = await import(pathToFileURL(file).href)
  const env = {
    OPENAB_CREDENTIALS_DIR: '/creds',
    LD_LIBRARY_PATH: '/lib',
    SSL_CERT_FILE: '/ca.pem',
    HOME: '/home',
  }
  const [server] = nuphosBridgeMcpServers(
    [
      {
        type: 'http',
        name: 'nuphos',
        url: 'https://example.invalid/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer test' }],
      },
    ],
    env,
    '/node',
  )
  assert.deepEqual(
    server.env.map((e: { name: string }) => e.name),
    ['OPENAB_CREDENTIALS_DIR', 'ELECTRON_RUN_AS_NODE', 'LD_LIBRARY_PATH', 'SSL_CERT_FILE'],
  )
})

test('the MCP bridge runs when Android starts it through another path to the same file', (t) => {
  const dir = tempDir(t)
  const real = path.join(dir, 'real')
  mkdirSync(real)
  const bridge = readFileSync(path.join(image, 'mcp-http-bridge.mjs'), 'utf8')
  writeFileSync(
    path.join(real, 'bridge.mjs'),
    // Stop at the entry point: the test checks only that it is reached.
    patchBridgeEntry(bridge).replace('if (isMain) {', 'if (isMain) {\n  process.exit(42)'),
  )
  symlinkSync(real, path.join(dir, 'alias'))
  const run = () =>
    execFileSync(process.execPath, [path.join(dir, 'alias', 'bridge.mjs'), 'http://x'], {
      stdio: 'ignore',
    })
  assert.throws(run, (error: { status?: number }) => error.status === 42)
})

test('Codex app-server gets the bundled code mode host only when one is running', () => {
  const patched = patchCodexAppServer(
    'codex = spawn(codexPath, ["app-server"], { env: spawnEnv });',
  )
  assert.match(patched, /--code-mode-host/)
  assert.match(patched, /process\.env\.CODEX_CODE_MODE_HOST \?/)
  assert.throws(() => patchCodexAppServer('spawn(codexPath, ["serve"])'), /anchor moved/)
})

test('Codex and the extra CLIs use the adapters manifest.json lists', (t) => {
  const rt = tempDir(t)
  writeFileSync(
    path.join(rt, 'manifest.json'),
    JSON.stringify({
      adapters: { codex: { entry: 'node_modules/x/index.js', version: 'codex-acp@1.1.4' } },
    }),
  )
  assert.deepEqual(runtimeAdapter(rt, 'codex'), {
    entry: path.join(rt, 'adapters/codex/node_modules/x/index.js'),
    bridge: path.join(rt, 'adapters/codex/mcp-http-bridge.mjs'),
    version: 'codex-acp@1.1.4',
  })
  assert.throws(() => runtimeAdapter(rt, 'grok'), /no grok adapter/)
})

test('tools/ collects every build part licences, the applet list and the pinned sources', (t) => {
  const out = tempDir(t)
  for (const [part, file] of [
    ['android-runtime-musl', 'busybox'],
    ['android-runtime-ndk', 'git'],
  ]) {
    mkdirSync(path.join(out, part, 'licenses', file), { recursive: true })
    writeFileSync(path.join(out, part, 'licenses', file, 'LICENSE'), file)
  }
  writeFileSync(path.join(out, 'android-runtime-musl', 'busybox-applets.txt'), 'awk\nwget\n')
  const tools = path.join(tempDir(t), 'tools')
  stageTools(tools, out)
  assert.equal(readFileSync(path.join(tools, 'licenses/busybox/LICENSE'), 'utf8'), 'busybox')
  assert.equal(readFileSync(path.join(tools, 'licenses/git/LICENSE'), 'utf8'), 'git')
  assert.equal(readFileSync(path.join(tools, 'busybox-applets.txt'), 'utf8'), 'awk\nwget\n')
  const sources = readFileSync(path.join(tools, 'SOURCES.txt'), 'utf8')
  assert.match(
    sources,
    /^libcodex\.so\tcodex 0\.173\.0\tApache-2\.0\tsha256 [0-9a-f]{64}\topenai\/codex/m,
  )
  assert.match(sources, /^libbusybox\.so\t.*built from pinned sources/m)
  assert.match(readFileSync(path.join(tools, 'NOTICE'), 'utf8'), /BusyBox/)
})

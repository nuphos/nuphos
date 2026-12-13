import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { patchDesktopBridge } from '../../../../desktop/local-runtime/adapter-patches.mjs'
import {
  NPM_WITHOUT_LICENSE_TEXT,
  patchRuntime,
  stageNpm,
  stageNpmLicenses,
  stageRuntime,
  stageTools,
} from '../bundle.mjs'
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
  writeFileSync(path.join(out, 'android-runtime-musl', 'busybox-applets.txt'), 'awk\nvi\n')
  const tools = path.join(tempDir(t), 'tools')
  stageTools(tools, out)
  assert.equal(readFileSync(path.join(tools, 'licenses/busybox/LICENSE'), 'utf8'), 'busybox')
  assert.equal(readFileSync(path.join(tools, 'licenses/git/LICENSE'), 'utf8'), 'git')
  assert.equal(readFileSync(path.join(tools, 'busybox-applets.txt'), 'utf8'), 'awk\nvi\n')
  const sources = readFileSync(path.join(tools, 'SOURCES.txt'), 'utf8')
  assert.match(
    sources,
    /^libcodex\.so\tcodex 0\.173\.0\tApache-2\.0\tsha256 [0-9a-f]{64}\topenai\/codex/m,
  )
  assert.match(sources, /^libbusybox\.so\t.*built from pinned sources/m)
  assert.match(readFileSync(path.join(tools, 'NOTICE'), 'utf8'), /BusyBox/)
})

test('tools/ refuses a BusyBox build that still has wget or ssl_client', (t) => {
  for (const applet of ['wget', 'ssl_client']) {
    const out = tempDir(t)
    mkdirSync(path.join(out, 'android-runtime-musl'), { recursive: true })
    writeFileSync(path.join(out, 'android-runtime-musl', 'busybox-applets.txt'), `awk\n${applet}\nvi\n`)
    assert.throws(() => stageTools(path.join(tempDir(t), 'tools'), out), new RegExp(`BusyBox still has ${applet}`))
  }
})

/** A desktop runtime with Codex and the other adapters, sign-in wrappers and jobs. */
function desktopRuntime(dir: string) {
  const adapters = ['claude-code', 'codex', 'pi', 'cursor', 'grok']
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), text)
  }
  for (const name of adapters) put(`adapters/${name}/mcp-http-bridge.mjs`, name)
  put(
    'adapters/codex/node_modules/@agentclientprotocol/codex-acp/package.json',
    JSON.stringify({ name: '@agentclientprotocol/codex-acp', version: '1.1.4', license: 'Apache-2.0' }),
  )
  put('adapters/codex/node_modules/@agentclientprotocol/codex-acp/LICENSE', 'apache')
  put(
    'adapters/codex/node_modules/zod/package.json',
    JSON.stringify({ name: 'zod', version: '4.5.4', license: 'MIT' }),
  )
  put('adapters/codex/node_modules/zod/LICENSE', 'mit')
  put(
    'adapters/codex/node_modules/@openai/codex/package.json',
    JSON.stringify({ name: '@openai/codex', version: '0.175.0', license: 'Apache-2.0' }),
  )
  put(
    'adapters/codex/node_modules/zod/locales/package.json',
    JSON.stringify({ type: 'module' }),
  )
  for (const file of [
    'codex-login.mjs',
    'network-env.mjs',
    'claude-login.mjs',
    'pi-login.mjs',
    'attachment-job.mjs',
    'desktop-session.mjs',
    'runtime-guard.sh',
  ])
    put(file, file)
  put(
    'manifest.json',
    JSON.stringify({
      stamp: 'x',
      adapters: Object.fromEntries(
        adapters.map((name) => [name, { entry: 'index.js', version: `${name}@1` }]),
      ),
      openab: null,
    }),
  )
}

test('rt/ holds only the Codex adapter, its sign-in wrapper and a Codex-only manifest', (t) => {
  const src = tempDir(t)
  desktopRuntime(src)
  const rt = path.join(tempDir(t), 'rt')
  stageRuntime(src, rt)
  assert.deepEqual(readdirSync(rt).sort(), [
    'adapters',
    'codex-login.mjs',
    'manifest.json',
    'network-env.mjs',
  ])
  assert.deepEqual(readdirSync(path.join(rt, 'adapters')), ['codex'])
  const manifest = JSON.parse(readFileSync(path.join(rt, 'manifest.json'), 'utf8'))
  assert.deepEqual(Object.keys(manifest.adapters), ['codex'])
  assert.equal(runtimeAdapter(rt, 'codex').version, 'codex@1')
  assert.throws(() => runtimeAdapter(rt, 'claude-code'), /no claude-code adapter/)
})

test('rt/ cannot be staged from a desktop runtime without Codex', (t) => {
  const src = tempDir(t)
  writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({ adapters: { pi: {} } }))
  assert.throws(() => stageRuntime(src, path.join(tempDir(t), 'rt')), /no codex adapter/)
})

test('the bundle patch fails when the Codex adapter has no MCP bridge env to patch', (t) => {
  const src = tempDir(t)
  desktopRuntime(src)
  const index = 'adapters/codex/node_modules/@agentclientprotocol/codex-acp/dist/index.js'
  mkdirSync(path.dirname(path.join(src, index)), { recursive: true })
  writeFileSync(path.join(src, index), 'codex = spawn(codexPath, ["app-server"], { env: spawnEnv });')
  writeFileSync(
    path.join(src, 'adapters/codex/mcp-http-bridge.mjs'),
    readFileSync(path.join(image, 'mcp-http-bridge.mjs')),
  )
  const rt = path.join(tempDir(t), 'rt')
  stageRuntime(src, rt)
  assert.throws(() => patchRuntime(rt), /no MCP bridge env/)
})

test('tools/ carries the licence of every npm package in the Codex adapter', (t) => {
  const src = tempDir(t)
  desktopRuntime(src)
  const tools = path.join(tempDir(t), 'tools')
  stageNpmLicenses(path.join(src, 'adapters', 'codex'), tools)
  const npm = path.join(tools, 'licenses', 'npm')
  assert.equal(readFileSync(path.join(npm, 'zod@4.5.4/LICENSE'), 'utf8'), 'mit')
  assert.equal(
    readFileSync(path.join(npm, '@agentclientprotocol/codex-acp@1.1.4/LICENSE'), 'utf8'),
    'apache',
  )
  const codex = readFileSync(path.join(npm, '@openai/codex@0.175.0/LICENSE'), 'utf8')
  assert.match(codex, /^\s*Apache License\n/)
  assert.match(codex, /END OF TERMS AND CONDITIONS\n$/)
  assert.equal(
    readFileSync(path.join(npm, 'PACKAGES.txt'), 'utf8'),
    [
      '@agentclientprotocol/codex-acp@1.1.4\tApache-2.0\tLICENSE',
      '@openai/codex@0.175.0\tApache-2.0\tLICENSE (Apache-2.0 terms)',
      'zod@4.5.4\tMIT\tLICENSE',
      '',
    ].join('\n'),
  )
})

test('an npm package with neither a licence file nor Apache-2.0 fails the bundle', (t) => {
  const adapter = tempDir(t)
  mkdirSync(path.join(adapter, 'node_modules/x'), { recursive: true })
  writeFileSync(
    path.join(adapter, 'node_modules/x/package.json'),
    JSON.stringify({ name: 'x', version: '1.0.0', license: 'MIT' }),
  )
  assert.throws(
    () => stageNpmLicenses(adapter, path.join(tempDir(t), 'tools')),
    /x@1\.0\.0 ships no licence text/,
  )
})

test('npm/ holds the npm build part, with the licences of the packages npm bundles', (t) => {
  const out = tempDir(t)
  const npm = path.join(out, 'android-runtime-musl', 'npm')
  mkdirSync(path.join(npm, 'bin'), { recursive: true })
  writeFileSync(path.join(npm, 'bin', 'npm-cli.js'), 'cli')
  for (const [name, license, text] of [
    ['semver', 'ISC', 'isc'],
    ['@npmcli/agent', 'ISC', ''],
  ]) {
    mkdirSync(path.join(npm, 'node_modules', name), { recursive: true })
    writeFileSync(
      path.join(npm, 'node_modules', name, 'package.json'),
      JSON.stringify({ name, version: '1.0.0', license }),
    )
    if (text) writeFileSync(path.join(npm, 'node_modules', name, 'LICENSE'), text)
  }
  const stage = tempDir(t)
  const staged = stageTools(path.join(stage, 'tools'), out)
  assert.equal(staged, npm)
  stageNpm(staged, stage)
  assert.equal(readFileSync(path.join(stage, 'npm/bin/npm-cli.js'), 'utf8'), 'cli')
  assert.equal(
    readFileSync(path.join(stage, 'tools/licenses/npm-cli-packages/PACKAGES.txt'), 'utf8'),
    [
      '@npmcli/agent@1.0.0\tISC\tnone: the package ships no licence text',
      'semver@1.0.0\tISC\tLICENSE',
      '',
    ].join('\n'),
  )
})

test('a package outside the known list, or with another licence, still needs a licence text', (t) => {
  const pkg = (name: string, license: string) => {
    const dir = tempDir(t)
    mkdirSync(path.join(dir, 'node_modules', name), { recursive: true })
    writeFileSync(
      path.join(dir, 'node_modules', name, 'package.json'),
      JSON.stringify({ name, version: '1.0.0', license }),
    )
    return dir
  }
  const tools = () => path.join(tempDir(t), 'tools')
  assert.throws(
    () => stageNpmLicenses(pkg('y', 'ISC'), tools(), 'n', NPM_WITHOUT_LICENSE_TEXT),
    /y@1\.0\.0 ships no licence text/,
  )
  assert.throws(
    () => stageNpmLicenses(pkg('@npmcli/agent', 'MIT'), tools(), 'n', NPM_WITHOUT_LICENSE_TEXT),
    /@npmcli\/agent@1\.0\.0 ships no licence text/,
  )
})

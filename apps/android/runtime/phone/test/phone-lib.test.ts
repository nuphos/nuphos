import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { agentLoginEnv } from '../../../../desktop/electron/main/local-runtime/config.ts'
import {
  agentsStatus,
  codexAuthWatcher,
  codexBundle,
  currentUid,
  extraCatalog,
  extraSignedIn,
  installedExtras,
  openProxyDecision,
  tlsEnv,
} from '../phone-lib.ts'

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'phone-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the uid falls back to os.userInfo when Node has no process.getuid, as on Android', () => {
  assert.equal(
    currentUid({}, () => ({ uid: 10423 })),
    10423,
  )
  assert.equal(
    currentUid({ getuid: () => 501 }, () => ({ uid: 10423 })),
    501,
  )
})

test('the Codex gateway gets a sign-in command from the bundle rt/ directory', (t) => {
  const asset = tempDir(t)
  mkdirSync(path.join(asset, 'rt'))
  writeFileSync(path.join(asset, 'rt', 'codex-login.mjs'), '')
  const adapter = { entry: path.join(asset, 'adapter.js'), bridge: '', version: '1.1.4' }
  const launch = {
    provider: 'codex' as const,
    bundle: codexBundle(asset, '/native', adapter),
    adapter,
    nodeExecPath: '/native/libnodeexec.so',
    cliPath: '/native/libcodex.so',
    agentHome: path.join(asset, 'codex'),
    workspace: path.join(asset, 'workspace'),
    openabHome: path.join(asset, 'gateway'),
    port: 1,
    authKey: 'k',
    env: { HOME: path.join(asset, 'codex') },
  }
  const env = agentLoginEnv(launch as Parameters<typeof agentLoginEnv>[0])
  const argv = JSON.parse(env.OPENAB_RUNTIME_LOGIN_COMMAND ?? '[]') as string[]

  assert.ok(
    argv.includes(path.join(asset, 'rt', 'codex-login.mjs')),
    env.OPENAB_RUNTIME_LOGIN_COMMAND,
  )
  assert.equal(launch.bundle.openab, path.join('/native', 'libopenab.so'))
})

test('a Codex sign-in or sign-out behind the runtime is noticed once', (t) => {
  const home = tempDir(t)
  const changed = codexAuthWatcher(home)
  assert.equal(changed(), false)

  writeFileSync(path.join(home, 'auth.json'), '{"auth_mode":"chatgpt"}')
  assert.equal(changed(), true)
  assert.equal(changed(), false)

  rmSync(path.join(home, 'auth.json'))
  assert.equal(changed(), true)
  assert.equal(changed(), false)
})

test('an empty Codex auth.json does not count as signed in', (t) => {
  const home = tempDir(t)
  const changed = codexAuthWatcher(home)
  writeFileSync(path.join(home, 'auth.json'), '{}')
  assert.equal(changed(), false)
})

test('only extra CLIs with both a program and an adapter are started', (t) => {
  const dir = tempDir(t)
  const bin = path.join(dir, 'native')
  const clis = path.join(dir, 'clis')
  const rt = path.join(dir, 'rt')
  mkdirSync(bin)
  mkdirSync(path.join(clis, 'pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle'), {
    recursive: true,
  })
  writeFileSync(path.join(bin, 'libgrok.so'), '')
  writeFileSync(
    path.join(clis, 'pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'),
    '',
  )
  writeFileSync(path.join(clis, 'opencode'), '')
  mkdirSync(path.join(rt, 'adapters', 'grok'), { recursive: true })
  mkdirSync(path.join(rt, 'adapters', 'pi'), { recursive: true })

  const found = installedExtras(extraCatalog(bin, clis), rt).map((e) => e.provider)
  // opencode has its program but no adapter; the others have neither.
  assert.deepEqual(found, ['grok', 'pi'])
})

test('a musl CLI runs through the bundled musl loader', () => {
  const opencode = extraCatalog('/native', '/clis').find((e) => e.provider === 'opencode')
  assert.deepEqual(opencode?.argv, [
    path.join('/native', 'libldmusl.so'),
    '--library-path',
    path.join('/clis', 'musl'),
    path.join('/clis', 'opencode'),
  ])
})

test('the status lists Codex and each running extra CLI with its sign-in', (t) => {
  const home = tempDir(t)
  mkdirSync(path.join(home, '.grok'))
  writeFileSync(path.join(home, '.grok', 'auth.json'), '{"token":1}')
  const [grok, opencode, cursor] = ['grok', 'opencode', 'cursor'].map((p) =>
    extraCatalog('/native', '/clis').find((e) => e.provider === p)!,
  )
  const running = [
    { extra: grok, port: 1, authKey: 'a', home },
    { extra: opencode, port: 2, authKey: 'b', home },
    { extra: cursor, port: 3, authKey: 'c', home },
  ]

  assert.equal(extraSignedIn(running[0]), true)
  assert.deepEqual(
    agentsStatus({ authenticated: true, apiKey: false, version: '0.173.0' }, running),
    {
      codex: { cli: { installed: true, loggedIn: true, apiKey: false }, version: '0.173.0' },
      grok: { cli: { installed: true, loggedIn: true }, version: grok.version },
      // opencode needs no sign-in; cursor has no credentials file yet.
      opencode: { cli: { installed: true, loggedIn: true }, version: opencode.version },
      cursor: { cli: { installed: true, loggedIn: false }, version: cursor.version },
    },
  )
})

test('the open proxy challenges first, then only lets the key through to port 443', () => {
  const key = 'Basic abc'
  assert.deepEqual(openProxyDecision('example.com:443', undefined, key), { status: 407 })
  assert.deepEqual(openProxyDecision('example.com:443', 'Basic wrong', key), { status: 403 })
  assert.deepEqual(openProxyDecision('example.com:22', key, key), { status: 403 })
  assert.deepEqual(openProxyDecision('example.com:22', undefined, key), { status: 403 })
  assert.deepEqual(openProxyDecision('example.com:443', key, key), { host: 'example.com' })
})

test('git and curl use the phone CA bundle only when there is one', () => {
  assert.deepEqual(tlsEnv('/certs.pem'), {
    GIT_SSL_CAINFO: '/certs.pem',
    CURL_CA_BUNDLE: '/certs.pem',
    GIT_HTTP_PROXY_AUTHMETHOD: 'basic',
  })
  assert.deepEqual(tlsEnv(undefined), { GIT_HTTP_PROXY_AUTHMETHOD: 'basic' })
})

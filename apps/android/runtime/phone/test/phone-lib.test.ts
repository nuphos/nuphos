import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { agentLoginEnv } from '../../../../desktop/electron/main/local-runtime/config.ts'
import {
  TOOL_LIBRARIES,
  agentsStatus,
  clientHeader,
  codexAuthWatcher,
  codexBundle,
  currentUid,
  npmEnv,
  runtimeStatus,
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
  assert.ok(env.OPENAB_RUNTIME_LOGIN_COMMAND, 'openab gets no OPENAB_RUNTIME_LOGIN_COMMAND')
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

test('the status lists Codex with its sign-in', () => {
  assert.deepEqual(agentsStatus({ authenticated: true, apiKey: false, version: '0.173.0' }), {
    codex: { cli: { installed: true, loggedIn: true, apiKey: false }, version: '0.173.0' },
  })
})

test('the status names Codex in the inventory, signed in or not (#6621)', () => {
  // Without it the backend hides a Codex that was never signed in, and there is no row to sign in from.
  for (const authenticated of [false, true]) {
    const status = runtimeStatus({ authenticated, apiKey: false, version: '0.173.0' })

    assert.deepEqual(status.agentInventory, ['codex'])
    assert.deepEqual(status.agents, {
      codex: { cli: { installed: true, loggedIn: authenticated, apiKey: false }, version: '0.173.0' },
    })
  }
})

test('only the tools the build ships are linked onto PATH', () => {
  assert.deepEqual(
    TOOL_LIBRARIES.map(([name]) => name),
    ['node', 'rg', 'jq', 'npm', 'git', 'busybox', 'curl', 'git-remote-http', 'git-remote-https'],
  )
})

test("the runtime's requests carry the app's client header, or a fixed one", () => {
  assert.equal(clientHeader('nuphos-android/1.42.0'), 'nuphos-android/1.42.0')
  assert.equal(clientHeader('nuphos-android/1.42.0-debug'), 'nuphos-android/1.42.0-debug')
  assert.equal(clientHeader(undefined), 'nuphos-android/unknown')
  assert.equal(clientHeader('nuphos-android/1\r\nx: y'), 'nuphos-android/unknown')
  assert.equal(clientHeader('nuphos-web/1.0'), 'nuphos-android/unknown')
})

test('git and curl use the phone CA bundle only when there is one', () => {
  assert.deepEqual(tlsEnv('/certs.pem'), {
    GIT_SSL_CAINFO: '/certs.pem',
    CURL_CA_BUNDLE: '/certs.pem',
    GIT_HTTP_PROXY_AUTHMETHOD: 'basic',
  })
  assert.deepEqual(tlsEnv(undefined), { GIT_HTTP_PROXY_AUTHMETHOD: 'basic' })
})

test('npm keeps its cache in TMPDIR, trusts the CA bundle and runs no install scripts', () => {
  assert.deepEqual(npmEnv('/b/npm', '/r/npm-global', '/t', '/certs.pem'), {
    NUPHOS_NPM_DIR: '/b/npm',
    npm_config_prefix: '/r/npm-global',
    npm_config_cache: '/t/npm',
    npm_config_cafile: '/certs.pem',
    npm_config_ignore_scripts: 'true',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  })
  assert.equal('npm_config_cafile' in npmEnv('/b/npm', '/r/npm-global', '/t', undefined), false)
})

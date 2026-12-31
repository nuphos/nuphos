import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, dirname, relative } from 'node:path'
import { createServer } from 'node:net'
import test from 'node:test'

import {
  nuphosSessionHomeEnv,
  nuphosClaudeSessionEnv,
  nuphosVaultToken,
} from '../image/session-home.mjs'
import { nuphosCodexSessionConfig } from '../image/codex-acp/session-config.mjs'
import { agentEnv } from '../image/acp-shim.mjs'

function runtime(t) {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-session-home-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { HOME: dir, PATH: process.env.PATH }
}

function put(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, { mode: 0o600 })
}

test('concurrent sessions keep HOME state separate, resume it, and never copy the runtime home', (t) => {
  const host = runtime(t)
  put(join(host.HOME, '.aws', 'credentials'), 'host-credentials')
  const originalEnv = { ...host }
  const a = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  const b = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  assert.notEqual(a.HOME, b.HOME)
  assert.deepEqual(host, originalEnv)
  assert.equal(statSync(a.HOME).mode & 0o777, 0o700)
  assert.throws(() => readFileSync(a.AWS_SHARED_CREDENTIALS_FILE), { code: 'ENOENT' })
  // These are the paths used by existing credential skills and ordinary CLI logins.
  for (const key of [
    'AWS_SHARED_CREDENTIALS_FILE',
    'AWS_CONFIG_FILE',
    'KUBECONFIG',
    'GIT_CONFIG_GLOBAL',
  ]) {
    put(b[key], 'session-b')
    put(a[key], 'session-a')
    assert.equal(readFileSync(b[key], 'utf8'), 'session-b')
  }
  for (const key of [
    'GOCACHE',
    'GOMODCACHE',
    'BUN_INSTALL_CACHE_DIR',
    'PLAYWRIGHT_BROWSERS_PATH',
    'PIP_CACHE_DIR',
    'UV_CACHE_DIR',
    'npm_config_cache',
    'pnpm_config_store_dir',
  ]) {
    assert.equal(a[key], b[key])
    assert.equal(relative(host.HOME, a[key]).startsWith('.nuphos'), false)
  }
  // Tools keep login state under XDG_CACHE_HOME (e.g. Hugging Face tokens).
  assert.notEqual(a.XDG_CACHE_HOME, b.XDG_CACHE_HOME)
  const resumed = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b', NUPHOS_TOKEN: 'refreshed' }, host)
  assert.deepEqual(resumed, b)
  assert.equal(readFileSync(resumed.AWS_SHARED_CREDENTIALS_FILE, 'utf8'), 'session-b')
  assert.equal(readFileSync(join(host.HOME, '.aws', 'credentials'), 'utf8'), 'host-credentials')
  const traversal = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: '../../outside' }, host)
  assert.match(
    relative(join(host.HOME, '.nuphos', 'session-homes'), traversal.HOME),
    /^[a-f0-9]{64}$/,
  )
  assert.throws(() => nuphosSessionHomeEnv({ NUPHOS_TOKEN: 'scoped' }, host), /SESSION_ID/)
})

test('on macOS a session finds the account login Keychain, as it would without a session home', (t) => {
  if (process.platform !== 'darwin') return t.skip('Only macOS finds the Keychain through HOME')
  const keychain = (HOME) =>
    spawnSync('security', ['default-keychain'], { env: { ...process.env, HOME }, encoding: 'utf8' })
  const account = keychain(userInfo().homedir)
  if (account.status !== 0) return t.skip('This account has no default Keychain')
  const host = runtime(t)
  // A bare HOME has none: Chrome then shows "Keychain Not Found" and waits for a click.
  assert.notEqual(keychain(host.HOME).status, 0)
  const a = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  assert.equal(keychain(a.HOME).stdout, account.stdout)
  assert.deepEqual(nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host), a)
})

test('Claude and Codex receive the same isolated paths without moving the agent login store', (t) => {
  const host = { ...runtime(t), CLAUDE_CONFIG_DIR: '/runtime/claude-login' }
  const context = {
    NUPHOS_SESSION_ID: 'conversation',
    NUPHOS_TOKEN: 'session-token',
    HOME: '/override',
  }
  const claude = nuphosClaudeSessionEnv({ ...host, ...context }, context, host)
  const codex = nuphosCodexSessionConfig({}, { 'ai.nuphos/codex': { env: context } }, host)
  assert.equal(claude.HOME, codex.shell_environment_policy.set.HOME)
  assert.equal(claude.CLAUDE_CONFIG_DIR, host.CLAUDE_CONFIG_DIR)
  assert.notEqual(claude.HOME, context.HOME)
  assert.equal(claude.NUPHOS_TOKEN, 'session-token')
  assert.equal(
    nuphosClaudeSessionEnv({}, context, { HOME: host.HOME }).CLAUDE_CONFIG_DIR,
    join(host.HOME, '.claude'),
  )
})

test('a teammate acting in a conversation gets their own HOME, the owner keeps theirs', (t) => {
  const host = runtime(t)
  const owner = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'c' }, host)
  const guest = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'c', NUPHOS_SESSION_ACTOR: 'g' }, host)
  const other = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'c', NUPHOS_SESSION_ACTOR: 'h' }, host)
  put(owner.KUBECONFIG, 'owner')
  assert.notEqual(owner.HOME, guest.HOME)
  // Named under the conversation, so reclaiming it finds every teammate's home.
  assert.match(guest.HOME, new RegExp(`^${owner.HOME}\\.[0-9a-f]{64}$`))
  assert.notEqual(guest.HOME, other.HOME)
  assert.throws(() => readFileSync(guest.KUBECONFIG), { code: 'ENOENT' })
  assert.deepEqual(
    nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'c', NUPHOS_SESSION_ACTOR: 'g' }, host),
    guest,
  )
  // Both adapters forward the actor, so Claude and Codex land in the same guest home.
  const context = { NUPHOS_SESSION_ID: 'c', NUPHOS_SESSION_ACTOR: 'g', NUPHOS_TOKEN: 't' }
  const claude = nuphosClaudeSessionEnv({ ...host, ...context }, context, host)
  const codex = nuphosCodexSessionConfig({}, { 'ai.nuphos/codex': { env: context } }, host)
  assert.equal(claude.HOME, guest.HOME)
  assert.equal(codex.shell_environment_policy.set.HOME, guest.HOME)
  assert.equal(agentEnv('grok', { env: context }, host).HOME, guest.HOME)
})

test('a selected connector beats credentials in the runtime environment; without one they stay', (t) => {
  const host = {
    ...runtime(t),
    AWS_ACCESS_KEY_ID: 'AKIARUNTIMEENV',
    AWS_SECRET_ACCESS_KEY: 'runtime',
    AWS_PROFILE: 'runtime-profile',
    GH_TOKEN: 'runtime-token',
  }
  const session = { NUPHOS_SESSION_ID: 'a', NUPHOS_TOKEN: 't' }
  // What the backend adds when AWS and GitHub connectors are selected (connectorEnv).
  const cleared = {
    AWS_ACCESS_KEY_ID: '',
    AWS_SECRET_ACCESS_KEY: '',
    AWS_SESSION_TOKEN: '',
    AWS_PROFILE: 'default',
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
  }
  // The Claude adapter spreads the session env over its own process env.
  const claude = (context) => nuphosClaudeSessionEnv({ ...host, ...context }, context, host)
  const grok = (context) => agentEnv('grok', { env: context }, host)

  for (const env of [claude(session), grok(session)]) {
    assert.equal(env.AWS_ACCESS_KEY_ID, 'AKIARUNTIMEENV')
    assert.equal(env.AWS_PROFILE, 'runtime-profile')
    assert.equal(env.GH_TOKEN, 'runtime-token')
  }
  for (const env of [claude({ ...session, ...cleared }), grok({ ...session, ...cleared })]) {
    put(
      env.AWS_SHARED_CREDENTIALS_FILE,
      '[default]\naws_access_key_id=AKIASESSIONFILE\naws_secret_access_key=s\n',
    )
    put(
      join(env.GH_CONFIG_DIR, 'hosts.yml'),
      'github.com:\n    oauth_token: session-token\n    user: bot\n',
    )
    if (spawnSync('aws', ['--version'], { stdio: 'ignore' }).status === 0) {
      const list = execFileSync('aws', ['configure', 'list'], { env, encoding: 'utf8' })
      assert.match(list, /access_key : \*+FILE +: shared-credentials-file/)
    }
    if (spawnSync('gh', ['--version'], { stdio: 'ignore' }).status === 0)
      assert.equal(
        execFileSync('gh', ['auth', 'token'], { env, encoding: 'utf8' }).trim(),
        'session-token',
      )
  }
})

test('real git global config changes stay in the calling session', (t) => {
  const host = runtime(t)
  const a = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  const b = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  const git = (env, ...args) =>
    execFileSync('git', ['config', '--global', ...args], { env, encoding: 'utf8' }).trim()
  git(b, 'user.name', 'Session B')
  git(a, 'user.name', 'Session A')
  assert.equal(git(b, 'user.name'), 'Session B')
  assert.equal(git(a, 'user.name'), 'Session A')
  assert.throws(() => readFileSync(join(host.HOME, '.gitconfig')), { code: 'ENOENT' })
})

test('two sessions install into one pnpm store, and a session keeps a store it chose', (t) => {
  const host = runtime(t)
  const a = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  const b = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  const store = join(host.HOME, '.local', 'share', 'pnpm', 'store')
  const rc = (env) => join(env.XDG_CONFIG_HOME, 'pnpm', 'rc')
  for (const env of [a, b]) {
    assert.equal(env.pnpm_config_store_dir, store)
    assert.equal(readFileSync(rc(env), 'utf8'), `store-dir=${store}\n`)
  }
  writeFileSync(rc(b), 'store-dir=/elsewhere\n')
  nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  assert.equal(readFileSync(rc(b), 'utf8'), 'store-dir=/elsewhere\n')
  writeFileSync(rc(b), `store-dir=${store}\n`)
  if (spawnSync('pnpm', ['--version'], { stdio: 'ignore' }).status !== 0)
    return t.skip('Optional real CLI check requires pnpm; no registry requests are made')
  // pnpm appends its store layout version (v3, v10, ...) to the configured directory.
  const path = (env) =>
    execFileSync('pnpm', ['store', 'path'], { cwd: env.HOME, env, encoding: 'utf8' }).trim()
  assert.equal(path(a), path(b))
  assert.equal(dirname(path(a)), store)
})

test('two sessions share Gradle caches but keep their own gradle.properties', (t) => {
  const host = runtime(t)
  const a = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  const b = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  const shared = join(host.HOME, '.gradle', 'caches')
  put(join(a.HOME, '.gradle', 'caches', 'modules-2', 'a.jar'), 'jar')
  assert.equal(readFileSync(join(b.HOME, '.gradle', 'caches', 'modules-2', 'a.jar'), 'utf8'), 'jar')
  assert.equal(realpathSync(join(a.HOME, '.gradle', 'caches')), realpathSync(shared))
  // Gradle keeps repository credentials in gradle.properties, beside the caches.
  put(join(a.HOME, '.gradle', 'gradle.properties'), 'token=a')
  assert.throws(() => readFileSync(join(b.HOME, '.gradle', 'gradle.properties')), {
    code: 'ENOENT',
  })
  // A home that already has caches of its own keeps them.
  rmSync(join(b.HOME, '.gradle', 'caches'))
  mkdirSync(join(b.HOME, '.gradle', 'caches'))
  nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  assert.equal(lstatSync(join(b.HOME, '.gradle', 'caches')).isDirectory(), true)
})

test('two sessions share pnpm metadata and nothing else in its cache', (t) => {
  const host = runtime(t)
  const a = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  const b = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  const cache = (env, ...path) => join(env.XDG_CACHE_HOME, 'pnpm', ...path)
  for (const dir of ['metadata-v1.3', 'metadata-full-v1.3', 'v11/metadata', 'v12/metadata']) {
    put(cache(a, dir, 'demo.json'), dir)
    assert.equal(readFileSync(cache(b, dir, 'demo.json'), 'utf8'), dir)
    assert.equal(realpathSync(cache(a, dir)), realpathSync(join(host.HOME, '.cache', 'pnpm', dir)))
  }
  for (const own of ['dlx/pkg', 'lockfile-verified.jsonl', 'v12/metadata-private/demo.json']) {
    put(cache(a, own), 'a')
    assert.throws(() => readFileSync(cache(b, own)), { code: 'ENOENT' })
  }
  // A home that already has metadata of its own keeps it.
  rmSync(cache(b, 'metadata-v1.3'))
  mkdirSync(cache(b, 'metadata-v1.3'))
  nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  assert.equal(lstatSync(cache(b, 'metadata-v1.3')).isDirectory(), true)
})

test('a session still starts when its pnpm rc cannot be written', (t) => {
  if (process.getuid?.() === 0) return t.skip('root writes through the read-only directory')
  const host = runtime(t)
  const first = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  const dir = join(first.XDG_CONFIG_HOME, 'pnpm')
  rmSync(join(dir, 'rc'))
  chmodSync(dir, 0o500)
  const warn = t.mock.method(process.stderr, 'write', () => true)
  const env = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  warn.mock.restore()
  chmodSync(dir, 0o700)
  assert.equal(env.HOME, first.HOME)
  assert.equal(env.pnpm_config_store_dir, first.pnpm_config_store_dir)
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /could not share the pnpm store/)
})

test('real gcloud active configuration and gh token reads remain session scoped', (t) => {
  const available = ['gcloud', 'gh'].every(
    (cli) => spawnSync(cli, ['--version'], { stdio: 'ignore' }).status === 0,
  )
  if (!available)
    return t.skip('Optional real CLI check requires gcloud and gh; no cloud requests are made')
  const host = runtime(t)
  const a = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'a' }, host)
  const b = nuphosSessionHomeEnv({ NUPHOS_SESSION_ID: 'b' }, host)
  const gcloud = (env, ...args) =>
    execFileSync('gcloud', ['config', ...args, '--quiet'], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  // B sets its account first; A switches afterwards, exactly the reported failure.
  for (const [env, account] of [
    [b, 'b'],
    [a, 'a'],
  ]) {
    gcloud(env, 'configurations', 'create', `session-${account}`)
    gcloud(env, 'set', 'core/account', `${account}@example.invalid`)
    put(
      join(env.GH_CONFIG_DIR, 'hosts.yml'),
      `isolation.example.invalid:\n    oauth_token: synthetic-${account}\n    user: same-bot\n    git_protocol: https\n`,
    )
  }
  for (const [env, account] of [
    [b, 'b'],
    [a, 'a'],
  ]) {
    assert.equal(gcloud(env, 'get-value', 'core/account'), `${account}@example.invalid`)
    const token = execFileSync('gh', ['auth', 'token', '--hostname', 'isolation.example.invalid'], {
      env,
      encoding: 'utf8',
    }).trim()
    assert.equal(token, `synthetic-${account}`)
  }
})

test('sessions get the long-lived token until it lapses, and an explicit one wins', (t) => {
  const host = runtime(t)
  const configDir = join(host.HOME, '.claude')
  const context = { NUPHOS_SESSION_ID: 'long-lived' }
  const now = Date.parse('2026-10-29T00:00:00Z')
  put(
    join(configDir, '.nuphos-oauth-token.json'),
    JSON.stringify({ token: 'sk-ant-oat01-fixture', expiresAt: '2027-10-29T00:00:00Z' }),
  )

  assert.equal(
    nuphosClaudeSessionEnv({}, context, host, now).CLAUDE_CODE_OAUTH_TOKEN,
    'sk-ant-oat01-fixture',
  )
  // Lapsed: the session falls back to whatever ordinary login the runtime still has.
  assert.equal(
    nuphosClaudeSessionEnv({}, context, host, Date.parse('2027-10-30T00:00:00Z'))
      .CLAUDE_CODE_OAUTH_TOKEN,
    undefined,
  )
  assert.equal(
    nuphosClaudeSessionEnv({}, context, { ...host, CLAUDE_CODE_OAUTH_TOKEN: 'set-on-purpose' }, now)
      .CLAUDE_CODE_OAUTH_TOKEN,
    undefined,
  )
  // A spawn with no Nuphos session (the model probe) gets the token too.
  assert.equal(
    nuphosClaudeSessionEnv({ PATH: 'x' }, {}, host, now).CLAUDE_CODE_OAUTH_TOKEN,
    'sk-ant-oat01-fixture',
  )
  assert.equal(nuphosClaudeSessionEnv({ PATH: 'x' }, {}, host, now).PATH, 'x')
  // An ordinary login alone adds nothing to the environment.
  rmSync(join(configDir, '.nuphos-oauth-token.json'))
  assert.equal(nuphosClaudeSessionEnv({}, context, host, now).CLAUDE_CODE_OAUTH_TOKEN, undefined)
})

// A stand-in for the host's vault socket (vault-token.ts): answers the right key with
// whatever `shared` holds now, nothing once it is unshared.
async function fakeHost(t, shared) {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-vault-'))
  const pipe = join(dir, 'token.sock')
  const server = createServer((socket) =>
    socket.once('data', (chunk) =>
      chunk.toString() === 'fictional-key' ? socket.end(shared.value ?? '') : socket.destroy(),
    ),
  )
  await new Promise((resolve) => server.listen(pipe, resolve))
  t.after(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { NUPHOS_VAULT_SOCKET: pipe, NUPHOS_VAULT_KEY: 'fictional-key' }
}

test('a computer’s sessions get the Claude Code token its owner shared from the vault', async (t) => {
  const host = runtime(t)
  const shared = { value: null }
  const env = { ...host, ...(await fakeHost(t, shared)) }
  const context = { NUPHOS_SESSION_ID: 'vault' }
  const token = async (runtimeEnv = env) =>
    nuphosClaudeSessionEnv({}, context, runtimeEnv, Date.now(), await nuphosVaultToken(runtimeEnv))
      .CLAUDE_CODE_OAUTH_TOKEN

  // Not shared: as before, no token.
  assert.equal(await token(), undefined)
  shared.value = 'sk-ant-oat01-fictional-vault\n'
  assert.equal(await token(), 'sk-ant-oat01-fictional-vault')
  // The vault's token wins over the long-lived one; an explicit one wins over both.
  put(
    join(host.HOME, '.claude', '.nuphos-oauth-token.json'),
    JSON.stringify({ token: 'sk-ant-oat01-fixture', expiresAt: '2999-01-01T00:00:00Z' }),
  )
  assert.equal(await token(), 'sk-ant-oat01-fictional-vault')
  assert.equal(await token({ ...env, CLAUDE_CODE_OAUTH_TOKEN: 'set-on-purpose' }), undefined)
  // Unshared: the next session no longer gets it.
  shared.value = null
  assert.equal(await token(), 'sk-ant-oat01-fixture')
  // A wrong key, no host or a host that is gone: no vault token, as before.
  shared.value = 'sk-ant-oat01-fictional-vault'
  assert.equal(await token({ ...env, NUPHOS_VAULT_KEY: 'other' }), 'sk-ant-oat01-fixture')
  assert.equal(await token(host), 'sk-ant-oat01-fixture')
  assert.equal(
    await token({ ...env, NUPHOS_VAULT_SOCKET: join(host.HOME, 'gone.sock') }),
    'sk-ant-oat01-fixture',
  )
})

test('a restored Task gets a distinct home generation across all adapters', (t) => {
  const host = runtime(t)
  const old = { NUPHOS_SESSION_ID: 'fictional', NUPHOS_SESSION_HOME_EPOCH: '1' }
  const restored = { ...old, NUPHOS_SESSION_HOME_EPOCH: '2' }
  const first = nuphosSessionHomeEnv(old, host)
  const next = nuphosSessionHomeEnv(restored, host)
  put(join(first.HOME, 'fixture'), 'old data')
  put(join(next.HOME, 'fixture'), 'restored data')
  assert.notEqual(first.HOME, next.HOME)
  assert.equal(readFileSync(join(first.HOME, 'fixture'), 'utf8'), 'old data')
  assert.equal(readFileSync(join(next.HOME, 'fixture'), 'utf8'), 'restored data')
  assert.equal(nuphosClaudeSessionEnv({ ...host, ...restored }, restored, host).HOME, next.HOME)
  assert.equal(
    nuphosCodexSessionConfig({}, { 'ai.nuphos/codex': { env: restored } }, host)
      .shell_environment_policy.set.HOME,
    next.HOME,
  )
  assert.equal(agentEnv('grok', { env: restored }, host).HOME, next.HOME)
})

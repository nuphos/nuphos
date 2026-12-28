import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { agentEnv } from '../image/acp-shim.mjs'
import { authorizePrompt, runAntigravityLogin } from '../image/antigravity-login.mjs'
import {
  keyFile,
  providerEnv,
  readProvider,
  removeProvider,
  saveProvider,
} from '../image/antigravity-provider.mjs'
import { antigravityStatus } from '../image/antigravity-status.mjs'

const AUTHORIZE =
  'https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=test'
const CLI = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'models') {
  if (process.env.TEST_STATUS === 'signed-out') {
    console.error('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.')
    process.exit(1)
  }
  if (process.env.TEST_STATUS === 'unavailable') { console.error('Network unavailable'); process.exit(1) }
  console.log('Gemini')
  process.exit(0)
}
if (JSON.stringify(args) !== JSON.stringify(['acp', '--login'])) process.exit(2)
if (process.env.NUPHOS_TOKEN) process.exit(3)
process.stderr.write('Open this link in a browser to log in with Google:\\n\\n  ${AUTHORIZE}\\n\\nThen paste the authorization code:\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (code) => {
  if (code === 'denied') {
    console.error('couldn\\'t log in: token exchange failed: oauth2: "invalid_grant" "Bad Request"')
    process.exit(1)
  }
  if (code === 'leaky') {
    console.error('\\x1b[31mError: invalid callback https://antigravity.google/oauth-callback?code=4/0Abc for 4/0AVGzR1Bx7yZaQ3kLmN0pQrStUvWxYz012345\\x1b[0m')
    process.exit(1)
  }
  if (code === 'silent') process.exit(1)
  fs.writeFileSync(process.env.HOME + '/cli-owned-login', code)
  fs.writeFileSync(process.env.HOME + '/token-storage', process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '')
  fs.writeFileSync(process.env.HOME + '/ssh-client', process.env.SSH_CLIENT ?? '')
  fs.writeFileSync(process.env.HOME + '/network', JSON.stringify([process.env.HTTPS_PROXY, process.env.no_proxy, process.env.NODE_EXTRA_CA_CERTS]))
  process.exit(0)
})
`

async function withCli(fn) {
  const home = await mkdtemp(join(tmpdir(), 'antigravity-login-test-'))
  const executable = join(home, 'agy')
  try {
    await writeFile(executable, CLI)
    await chmod(executable, 0o755)
    await fn({ home, executable })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

test('official authorize URLs only; the new terminal callback needs no loopback forwarding', () => {
  assert.equal(authorizePrompt(`Open: ${AUTHORIZE}\n`), AUTHORIZE)
  assert.equal(authorizePrompt('https://accounts.google.com/elsewhere'), null)
  assert.equal(authorizePrompt('https://accounts.google.com.evil/o/oauth2/auth'), null)
  assert.equal(authorizePrompt('https://attacker@accounts.google.com/o/oauth2/auth'), null)
})

test('the official CLI receives the code and owns the sign-in; no credential leaves it', async () => {
  await withCli(async ({ home, executable }) => {
    const input = new PassThrough()
    const frames = []
    await runAntigravityLogin({
      executable,
      env: {
        HOME: '/not-the-agent-home',
        NUPHOS_AGENT_HOME: home,
        PATH: process.env.PATH,
        NUPHOS_TOKEN: 'must-not-reach-cli',
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
        HTTPS_PROXY: 'http://proxy.test:3128',
        no_proxy: 'localhost',
        NODE_EXTRA_CA_CERTS: '/etc/ssl/gateway.pem',
      },
      input,
      emit: (frame) => {
        frames.push(frame)
        if (frame.type === 'choose') input.write('google\n')
        if (frame.type === 'authorize') input.write('4/test-code\n')
      },
    })
    assert.deepEqual(
      frames.map((frame) => frame.type),
      ['choose', 'authorize', 'authenticated'],
    )
    assert.equal(await readFile(join(home, 'cli-owned-login'), 'utf8'), '4/test-code')
    // The token goes to a file in this home, not the OS keyring every home shares.
    assert.equal(await readFile(join(home, 'token-storage'), 'utf8'), '1')
    // The CLI must not open a browser itself inside this isolated home.
    assert.equal(await readFile(join(home, 'ssh-client'), 'utf8'), 'nuphos')
    // Behind a proxy the code exchange with Google only gets through the proxy.
    assert.deepEqual(JSON.parse(await readFile(join(home, 'network'), 'utf8')), [
      'http://proxy.test:3128',
      'localhost',
      '/etc/ssl/gateway.pem',
    ])
  })
})

test('denied and cancelled sign-ins never report authenticated', async () => {
  await withCli(async ({ home, executable }) => {
    // What the CLI said last, without an address or a token; nothing when it said nothing or was stopped.
    for (const [code, detail] of [
      ['denied', 'couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Bad Request"'],
      ['leaky', 'Error: invalid callback [address] for [redacted]'],
      ['silent', undefined],
      [null, undefined],
    ]) {
      const input = new PassThrough()
      const controller = new AbortController()
      const frames = []
      await assert.rejects(
        runAntigravityLogin({
          executable,
          env: { HOME: home, PATH: process.env.PATH },
          input,
          signal: controller.signal,
          emit: (frame) => {
            frames.push(frame)
            if (frame.type === 'choose') input.write('google\n')
            else if (code) input.write(`${code}\n`)
            else controller.abort()
          },
        }),
        (error) => {
          assert.match(error.message, /did not complete/)
          assert.equal(error.detail, detail, code)
          return true
        },
      )
      assert.deepEqual(
        frames.map((frame) => frame.type),
        ['choose', 'authorize'],
      )
    }
  })
})

test('status uses the CLI model list: signed in, signed out, or unknown on failure', async () => {
  await withCli(async ({ home, executable }) => {
    for (const [status, expected] of [
      ['signed-in', true],
      ['signed-out', false],
      ['unavailable', null],
    ]) {
      assert.equal(
        await antigravityStatus(executable, {
          HOME: home,
          PATH: process.env.PATH,
          TEST_STATUS: status,
        }),
        expected,
      )
    }
    assert.equal(await antigravityStatus(join(home, 'missing'), { HOME: home }), null)
  })
})

// What each client sends is one line per step; the runtime keeps the result and nothing else.
async function signIn(env, answers, executable = 'agy') {
  const input = new PassThrough()
  const frames = []
  const queue = [...answers]
  await runAntigravityLogin({
    executable,
    env,
    input,
    emit: (frame) => {
      frames.push(frame)
      if (frame.type !== 'authenticated') input.write(`${queue.shift()}\n`)
    },
  })
  return frames
}

const KEY = 'AIzaSyTestKey0123456789abcdefghijklmn'

test('a Gemini API key is checked, kept in one private file and set only for agy', async () => {
  const requests = []
  const server = createServer((request, response) => {
    requests.push([request.url, request.headers['x-goog-api-key']])
    response.statusCode = request.headers['x-goog-api-key'] === KEY ? 200 : 400
    response.end('{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const home = await mkdtemp(join(tmpdir(), 'antigravity-provider-test-'))
  try {
    const env = { HOME: home, PATH: process.env.PATH }
    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
    await writeFile(join(home, '.gemini', 'antigravity-cli', 'settings.json'), '{"theme":"dark"}')
    await assert.rejects(signIn(env, ['gemini', 'custom', base, 'AIzaWrongKey0123456789']), {
      detail: 'Key rejected',
    })
    assert.equal(readProvider(home), undefined)
    const frames = await signIn(env, ['gemini', 'custom', base, KEY])
    assert.deepEqual(
      frames.map((frame) => [frame.type, frame.secret]),
      [
        ['choose', undefined],
        ['choose', undefined],
        ['input', undefined],
        ['input', true],
        ['authenticated', undefined],
      ],
    )
    assert.equal(JSON.stringify(frames).includes(KEY), false)
    assert.deepEqual(requests.at(-1), ['/v1beta/models?pageSize=1', KEY])
    assert.equal(
      (await stat(join(home, '.nuphos', 'antigravity-provider.json'))).mode & 0o777,
      0o600,
    )
    assert.deepEqual(providerEnv(home), { GEMINI_API_KEY: KEY, GOOGLE_GEMINI_BASE_URL: base })
    // agy only reads the key with the settings switch; its other settings stay.
    assert.deepEqual(
      JSON.parse(await readFile(join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')),
      { theme: 'dark', modelProvider: 'gemini' },
    )
    // A Google account sign-in afterwards stands alone.
    removeProvider(home)
    assert.deepEqual(providerEnv(home), {})
    assert.deepEqual(
      JSON.parse(await readFile(join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')),
      { theme: 'dark' },
    )
  } finally {
    server.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('the key check never follows a redirect to another address', async () => {
  const elsewhere = []
  const target = createServer((request, response) => {
    elsewhere.push(request.headers['x-goog-api-key'])
    response.end('{}')
  })
  let status
  const gateway = createServer((request, response) => {
    const to = `http://127.0.0.1:${target.address().port}${request.url}`
    response.writeHead(status, { location: to }).end()
  })
  for (const server of [target, gateway])
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${gateway.address().port}`
  const home = await mkdtemp(join(tmpdir(), 'antigravity-provider-test-'))
  try {
    for (status of [301, 302, 303, 307, 308]) {
      await assert.rejects(
        signIn({ HOME: home, PATH: process.env.PATH }, ['gemini', 'custom', base, KEY]),
        { detail: 'The address redirects. Enter the final address.' },
      )
    }
    assert.deepEqual(elsewhere, [])
    assert.equal(readProvider(home), undefined)
  } finally {
    target.close()
    gateway.close()
    await rm(home, { recursive: true, force: true })
  }
})

test("Google Cloud takes the computer's gcloud sign-in or a pasted service account key", async () => {
  const home = await mkdtemp(join(tmpdir(), 'antigravity-provider-test-'))
  try {
    const env = { HOME: home, PATH: process.env.PATH }
    const key = JSON.stringify({ type: 'service_account', project_id: 'my-project' })
    // No gcloud sign-in here, so the key is asked for at once.
    await assert.rejects(signIn(env, ['google-cloud', 'Bad Project', 'global']))
    await signIn(env, ['google-cloud', 'my-project', 'us-central1', key])
    assert.deepEqual(providerEnv(home), {
      AGY_ADC_AUTH: 'true',
      GOOGLE_CLOUD_PROJECT: 'my-project',
      GOOGLE_CLOUD_LOCATION: 'us-central1',
      GOOGLE_APPLICATION_CREDENTIALS: join(home, '.nuphos', 'antigravity-adc.json'),
    })
    assert.equal((await stat(join(home, '.nuphos', 'antigravity-adc.json'))).mode & 0o777, 0o600)
    await assert.rejects(signIn(env, ['google-cloud', 'my-project', 'global', '{"type":"user"}']))

    await mkdir(join(home, '.config', 'gcloud'), { recursive: true })
    await writeFile(join(home, '.config', 'gcloud', 'application_default_credentials.json'), '{}')
    const frames = await signIn(env, ['google-cloud', 'my-project', 'global', 'adc'])
    assert.equal(frames[3].type, 'choose')
    assert.equal(
      providerEnv(home).GOOGLE_APPLICATION_CREDENTIALS,
      join(home, '.config', 'gcloud', 'application_default_credentials.json'),
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("the status probe and the agent see the saved provider, and the runtime's own variables win", async () => {
  await withCli(async ({ home, executable }) => {
    saveProvider(home, { type: 'gemini', apiKey: KEY })
    const probe = `#!/usr/bin/env node
process.exit(process.env.GEMINI_API_KEY === '${KEY}' ? 0 : 1)
`
    await writeFile(executable, probe)
    assert.equal(await antigravityStatus(executable, { HOME: home, PATH: process.env.PATH }), true)
    assert.equal(
      await antigravityStatus(executable, {
        HOME: home,
        PATH: process.env.PATH,
        GEMINI_API_KEY: 'x',
      }),
      null,
    )
    const env = agentEnv('antigravity', undefined, { NUPHOS_AGENT_HOME: home, HOME: home })
    assert.equal(env.GEMINI_API_KEY, KEY)
    assert.equal(
      agentEnv('antigravity', undefined, { NUPHOS_AGENT_HOME: home, GEMINI_API_KEY: 'mine' })
        .GEMINI_API_KEY,
      'mine',
    )
  })
})

test('a host that clears the Gemini switch on start does not lose the key', async () => {
  await withCli(async ({ home }) => {
    saveProvider(home, { type: 'gemini', apiKey: KEY })
    const settings = join(home, '.gemini', 'antigravity-cli', 'settings.json')
    await writeFile(settings, '{}\n')
    agentEnv('antigravity', undefined, { NUPHOS_AGENT_HOME: home, HOME: home })
    assert.equal(JSON.parse(await readFile(settings, 'utf8')).modelProvider, 'gemini')
  })
})

test('a new provider drops the previous pasted service account key', async () => {
  await withCli(async ({ home }) => {
    await mkdir(dirname(keyFile(home)), { recursive: true })
    await writeFile(keyFile(home), '{}\n')
    saveProvider(home, { type: 'gemini', apiKey: KEY })
    assert.equal(existsSync(keyFile(home)), false)
  })
})

test("the runtime's own Google Cloud choice keeps a saved Gemini key out", async () => {
  await withCli(async ({ home }) => {
    saveProvider(home, { type: 'gemini', apiKey: KEY })
    const env = agentEnv('antigravity', undefined, {
      NUPHOS_AGENT_HOME: home,
      AGY_ADC_AUTH: 'true',
    })
    assert.equal(env.GEMINI_API_KEY, undefined)
  })
})

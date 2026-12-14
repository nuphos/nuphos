import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { authorizePrompt, runAntigravityLogin } from '../image/antigravity-login.mjs'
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
  if (process.env.TEST_STATUS === 'slow') {
    setTimeout(() => { console.log('Gemini'); process.exit(0) }, 10_500)
    return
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
        if (frame.type === 'authorize') input.write('4/test-code\n')
      },
    })
    assert.deepEqual(frames, [{ type: 'authorize', url: AUTHORIZE }, { type: 'authenticated' }])
    assert.equal(await readFile(join(home, 'cli-owned-login'), 'utf8'), '4/test-code')
    // The token goes to a file in this home, not the OS keyring every home shares.
    assert.equal(await readFile(join(home, 'token-storage'), 'utf8'), '1')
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
            if (code) input.write(`${code}\n`)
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
        ['authorize'],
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
      // `agy models` asks the network: a start slower than ten seconds is still signed in.
      ['slow', true],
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

import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { codebuddyAuthFile, loginPage, runCodeBuddyLogin } from '../image/codebuddy-login.mjs'

const PAGE = 'https://copilot.tencent.com/login?platform=CLI&state=abc&version=2.188.0'

// `codebuddy --acp` as it signs in: `authenticate` sends the page it polls, then writes the
// login file and answers once approved.
async function fakeCli(dir, { approve = true } = {}) {
  const cli = join(dir, 'codebuddy')
  await writeFile(
    cli,
    `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { createInterface } = require('node:readline')
const out = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\\n')
const calls = []
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  calls.push({ method, params })
  writeFileSync(join(${JSON.stringify(dir)}, 'seen.json'), JSON.stringify({ argv: process.argv.slice(2),
    home: process.env.HOME, token: process.env.NUPHOS_TOKEN, calls }))
  if (method === 'initialize') return out({ id, result: { protocolVersion: 1 } })
  out({ method: '_codebuddy.ai/authUrl', params: { authUrl: ${JSON.stringify(PAGE)} } })
  setTimeout(() => {
    if (!${approve}) return out({ id, error: { code: -32000, message: 'Authentication failed' } })
    const file = process.platform === 'darwin'
      ? join(process.env.HOME, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info')
      : join(process.env.HOME, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '{"accessToken":"secret"}')
    out({ id, result: {} })
  }, 50)
})
`,
  )
  await chmod(cli, 0o755)
  return cli
}

test('the login file sits where CodeBuddy Code keeps it on each platform', () => {
  const file = 'CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info'
  assert.equal(codebuddyAuthFile('/h', 'darwin'), `/h/Library/Application Support/${file}`)
  assert.equal(codebuddyAuthFile('/h', 'linux'), `/h/.local/share/${file}`)
})

test('the sign-in page is read from the CLI notification, and only an https one', () => {
  const frame = (authUrl) =>
    JSON.stringify({ jsonrpc: '2.0', method: '_codebuddy.ai/authUrl', params: { authUrl } })
  assert.deepEqual(loginPage(frame(PAGE)), { type: 'browser', url: PAGE })
  assert.equal(loginPage(frame('file:///etc/passwd')), null)
  assert.equal(loginPage('{"jsonrpc":"2.0","id":1,"result":{}}'), null)
  assert.equal(loginPage('not json'), null)
})

test('a sign-in shows the page, then reports signed in once the login file is written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-codebuddy-login-'))
  const prior = process.env.NUPHOS_TOKEN
  process.env.NUPHOS_TOKEN = 'conversation-token'
  try {
    const frames = []
    await runCodeBuddyLogin({
      executable: await fakeCli(dir),
      home: dir,
      emit: (f) => frames.push(f),
    })
    assert.deepEqual(frames, [{ type: 'browser', url: PAGE }, { type: 'authenticated' }])
    const seen = JSON.parse(await readFile(join(dir, 'seen.json'), 'utf8'))
    assert.deepEqual(seen.argv, ['--acp'])
    // WeChat, the sign-in CodeBuddy accounts use.
    assert.deepEqual(seen.calls[1], { method: 'authenticate', params: { methodId: 'internal' } })
    assert.equal(seen.home, dir)
    // Nothing of the gateway's environment reaches the CLI.
    assert.equal(seen.token, undefined)
    // No frame carries the credential.
    assert.doesNotMatch(JSON.stringify(frames), /secret/u)
  } finally {
    if (prior === undefined) delete process.env.NUPHOS_TOKEN
    else process.env.NUPHOS_TOKEN = prior
    await rm(dir, { recursive: true, force: true })
  }
})

test('a sign-in the CLI refuses fails, without reporting signed in', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-codebuddy-login-'))
  try {
    const frames = []
    await assert.rejects(
      runCodeBuddyLogin({
        executable: await fakeCli(dir, { approve: false }),
        home: dir,
        emit: (f) => frames.push(f),
      }),
      /did not complete/u,
    )
    assert.deepEqual(frames, [{ type: 'browser', url: PAGE }])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a stopped sign-in ends the CLI and fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-codebuddy-login-'))
  const cli = join(dir, 'codebuddy')
  await writeFile(
    cli,
    `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ method: '_codebuddy.ai/authUrl', params: { authUrl: '${PAGE}' } }) + '\\n')
setInterval(() => {}, 1000)
`,
  )
  await chmod(cli, 0o755)
  const controller = new AbortController()
  try {
    const login = runCodeBuddyLogin({
      executable: cli,
      home: dir,
      emit: () => controller.abort(),
      signal: controller.signal,
    })
    await assert.rejects(login, /did not complete/u)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

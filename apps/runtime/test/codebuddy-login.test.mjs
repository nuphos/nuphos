import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { codebuddyAuthFile, loginPage, runCodeBuddyLogin } from '../image/codebuddy-login.mjs'

const SCRIPT = fileURLToPath(new URL('../image/codebuddy-login.mjs', import.meta.url))
const PAGE = 'https://copilot.tencent.com/login?platform=CLI&state=abc&version=2.188.0'
const CHOOSE = {
  type: 'choose',
  message: 'How do you want to sign in to CodeBuddy?',
  options: [
    { value: 'internal', label: 'WeChat', hint: 'copilot.tencent.com' },
    { value: 'external', label: 'Google / GitHub', hint: 'codebuddy.ai' },
  ],
}
const answers = (...lines) => lines[Symbol.iterator]()

// `codebuddy --acp` as it signs in: `authenticate` sends the page it polls, then writes the
// login file and answers once approved.
async function fakeCli(dir, { approve = true, page = 'sent' } = {}) {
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
  if (${JSON.stringify(page)} === 'silent') return setInterval(() => {}, 1000)
  if (${JSON.stringify(page)} === 'refused') return out({ id, error: { code: -32000, message: 'Authentication required' } })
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

for (const method of ['internal', 'external'])
  test(`a sign-in with ${method} shows the page, then reports signed in once the login file is written`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuphos-codebuddy-login-'))
    const prior = process.env.NUPHOS_TOKEN
    process.env.NUPHOS_TOKEN = 'conversation-token'
    try {
      const frames = []
      await runCodeBuddyLogin({
        lines: answers(`${method}\n`),
        executable: await fakeCli(dir),
        home: dir,
        emit: (f) => frames.push(f),
      })
      assert.deepEqual(frames, [CHOOSE, { type: 'browser', url: PAGE }, { type: 'authenticated' }])
      const seen = JSON.parse(await readFile(join(dir, 'seen.json'), 'utf8'))
      assert.deepEqual(seen.argv, ['--acp'])
      assert.deepEqual(seen.calls[1], { method: 'authenticate', params: { methodId: method } })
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
        lines: answers('internal'),
        executable: await fakeCli(dir, { approve: false }),
        home: dir,
        emit: (f) => frames.push(f),
      }),
      { message: /did not complete/u, reason: 'failed' },
    )
    assert.deepEqual(frames, [CHOOSE, { type: 'browser', url: PAGE }])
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
      lines: answers('internal'),
      executable: cli,
      home: dir,
      emit: (f) => f.type === 'browser' && controller.abort(),
      signal: controller.signal,
    })
    await assert.rejects(login, /did not complete/u)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

for (const [page, method] of [
  ['silent', 'external'],
  ['refused', 'external'],
  ['refused', 'internal'],
])
  test(`${method}: a CLI that is ${page} before there is a page says so, not that approval is missing`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuphos-codebuddy-login-'))
    try {
      const frames = []
      await assert.rejects(
        runCodeBuddyLogin({
          lines: answers(method),
          executable: await fakeCli(dir, { page }),
          home: dir,
          emit: (f) => frames.push(f),
          pageTimeout: page === 'silent' ? 2_000 : undefined,
        }),
        { reason: `codebuddy_no_page_${method}` },
      )
      assert.deepEqual(frames, [CHOOSE])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

test('a silent CLI whose own child keeps its stdout open still ends at the time limit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-codebuddy-login-'))
  const cli = join(dir, 'codebuddy')
  const pidFile = join(dir, 'child.pid')
  await writeFile(
    cli,
    `#!/bin/sh
sleep 30 &
echo $! > "${pidFile}"
echo '{"jsonrpc":"2.0","id":1,"result":{}}'
exec sleep 30
`,
  )
  await chmod(cli, 0o755)
  // In a process of its own, to see that it also exits.
  const login = `import { runCodeBuddyLogin } from ${JSON.stringify(new URL('../image/codebuddy-login.mjs', import.meta.url).href)}
await runCodeBuddyLogin({ lines: ['external'].values(), executable: ${JSON.stringify(cli)}, pageTimeout: 1_000 })
  .catch((error) => console.log(error.reason))`
  const child = spawn(process.execPath, ['--input-type=module', '-e', login], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let output = ''
  child.stdout.on('data', (data) => (output += data))
  const late = setTimeout(() => child.kill('SIGKILL'), 10_000)
  try {
    const [exit] = await once(child, 'close')
    assert.match(output, /codebuddy_no_page_external/u)
    assert.equal(exit, 0)
  } finally {
    clearTimeout(late)
    process.kill(Number(await readFile(pidFile, 'utf8')), 'SIGKILL')
    await rm(dir, { recursive: true, force: true })
  }
})

test('no CLI starts without one of the offered choices, or once cancelled', async () => {
  const executable = join(tmpdir(), 'nuphos-codebuddy-must-not-start')
  const emit = () => {}
  for (const lines of [answers(), answers('iOA'), answers('')])
    await assert.rejects(runCodeBuddyLogin({ lines, executable, emit }), /No choice/u)
  const controller = new AbortController()
  const login = runCodeBuddyLogin({
    lines: { next: () => new Promise(() => {}) },
    executable,
    emit: () => setImmediate(() => controller.abort()),
    signal: controller.signal,
  })
  await assert.rejects(login, /No choice/u)
})

test('run as the login command, it takes the answer on stdin and ends with stdin still open', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-codebuddy-login-'))
  try {
    for (const [page, last, code] of [
      ['sent', { type: 'authenticated' }, 0],
      ['refused', { type: 'error', reason: 'codebuddy_no_page_external' }, 1],
    ]) {
      const child = spawn(process.execPath, [SCRIPT], {
        env: {
          PATH: process.env.PATH,
          NUPHOS_AGENT_HOME: dir,
          NUPHOS_AGENT_EXECUTABLE: await fakeCli(dir, { page }),
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      const frames = []
      createInterface({ input: child.stdout }).on('line', (line) => {
        frames.push(JSON.parse(line))
        if (frames.length === 1) child.stdin.write('external\n')
      })
      const [exit] = await once(child, 'close')
      assert.deepEqual(frames[0], CHOOSE)
      assert.deepEqual(frames.at(-1), last)
      assert.equal(exit, code)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

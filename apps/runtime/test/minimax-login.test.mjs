import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { minimaxRegion, minimaxSignedIn } from '../image/minimax-auth.mjs'
import { loginPage, runMinimaxLogin } from '../image/minimax-login.mjs'
import { agentEnv } from '../image/acp-shim.mjs'

async function* answer(...lines) {
  yield* lines
}

const PAGE = 'https://account.minimax.io/oauth-authorize?user_code=ABCD-1234&client_surface=tui'
const CN_PAGE = PAGE.replace('minimax.io', 'minimax.cn')
const CHOOSE = {
  type: 'choose',
  message: 'Sign in to MiniMax Code',
  options: [
    { value: 'global', label: 'MiniMax global (minimax.io)' },
    { value: 'cn', label: 'MiniMax China (minimax.cn)' },
  ],
}

// `mcode login --no-browser` as it prints and stores its login: the page, an `authorizing` state
// file while it waits, then another state once approved.
const seen = (dir) => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8'))

async function fakeCli(dir, { approve = true, region = 'en', page = PAGE } = {}) {
  const cli = join(dir, 'mcode')

  await writeFile(
    cli,
    `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
writeFileSync(join(${JSON.stringify(dir)}, 'seen.json'), JSON.stringify({ argv: process.argv.slice(2),
  home: process.env.HOME, token: process.env.NUPHOS_TOKEN }))
const file = join(process.env.HOME, '.minimax', 'auth', 'prod', '${region}', 'mcode-public', 'auth-state.json')
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, '{"status":"authorizing"}')
process.stdout.write('Open: ${page}\\nCode: ABCD-1234\\nWaiting for authorization…\\n')
setTimeout(() => {
  if (!${approve}) process.exit(1)
  writeFileSync(file, '{"status":"authenticated","secret":"secret"}')
}, 50)
`,
  )
  await chmod(cli, 0o755)

  return cli
}

test('the agent runs with a signed-in region, the chosen one first', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-minimax-region-'))
  const put = (file, value) => {
    mkdirSync(dirname(join(dir, '.minimax', file)), { recursive: true })
    writeFileSync(join(dir, '.minimax', file), JSON.stringify(value))
  }
  const state = (region, status) =>
    put(`auth/prod/${region}/mcode-public/auth-state.json`, { status })
  const region = () => agentEnv('minimax', undefined, { HOME: dir }).MAVIS_REGION

  try {
    assert.equal(region(), undefined)
    // A China sign-in given up on, beside a finished global one.
    state('cn', 'authorizing')
    state('en', 'authenticated')
    assert.equal(region(), 'en')
    put('preferences/mcode-region.json', { version: 1, regions: { prod: 'cn' } })
    assert.equal(region(), 'en')
    state('cn', 'authenticated')
    assert.equal(region(), 'cn')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the sign-in page is read from the CLI output', () => {
  assert.deepEqual(loginPage(`Open: ${PAGE}\nCode: ABCD-1234\n`), { type: 'browser', url: PAGE })
  assert.equal(loginPage('Waiting for authorization…'), null)
  assert.equal(loginPage(PAGE.replace('minimax.io', 'minimax.cn.example.com')), null)
})

test('a sign-in shows the page, then reports signed in once the login is stored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-minimax-login-'))
  const prior = process.env.NUPHOS_TOKEN

  process.env.NUPHOS_TOKEN = 'conversation-token'
  try {
    const frames = []

    await runMinimaxLogin({
      lines: answer('global'),
      executable: await fakeCli(dir),
      home: dir,
      emit: (f) => frames.push(f),
    })
    assert.deepEqual(frames, [CHOOSE, { type: 'browser', url: PAGE }, { type: 'authenticated' }])
    const run = seen(dir)

    assert.deepEqual(run.argv, ['login', '--no-browser', '--region', 'global'])
    assert.equal(run.home, dir)
    assert.equal(run.token, undefined)
    assert.ok(!JSON.stringify(frames).includes('secret'))
  } finally {
    if (prior === undefined) delete process.env.NUPHOS_TOKEN
    else process.env.NUPHOS_TOKEN = prior
    await rm(dir, { recursive: true, force: true })
  }
})

test('a China-region sign-in shows the minimax.cn page and reports signed in', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-minimax-login-'))

  try {
    const frames = []

    await runMinimaxLogin({
      lines: answer('cn'),
      executable: await fakeCli(dir, { region: 'cn', page: CN_PAGE }),
      home: dir,
      emit: (f) => frames.push(f),
    })
    assert.deepEqual(frames, [CHOOSE, { type: 'browser', url: CN_PAGE }, { type: 'authenticated' }])
    assert.deepEqual(seen(dir).argv, ['login', '--no-browser', '--region', 'cn'])
    assert.equal(minimaxRegion(dir), 'cn')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a sign-in the user never approves fails without a credential in any frame', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-minimax-login-'))

  try {
    const frames = []

    await assert.rejects(
      runMinimaxLogin({
        lines: answer('global'),
        executable: await fakeCli(dir, { approve: false }),
        home: dir,
        emit: (f) => frames.push(f),
      }),
      /did not complete/u,
    )
    assert.deepEqual(frames, [CHOOSE, { type: 'browser', url: PAGE }])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('only an authenticated or refreshing state is a login', () => {
  for (const status of ['authenticated', 'refreshing'])
    assert.ok(minimaxSignedIn(JSON.stringify({ status })), status)
  // The states mcode source defines besides those two, and files that are not state at all.
  for (const status of [
    'authorizing',
    'anonymous',
    'expired',
    'error',
    'logging_out',
    'logout_pending',
  ])
    assert.ok(!minimaxSignedIn(JSON.stringify({ status })), status)
  for (const text of ['', '{}', 'not json', '{"status":1}']) assert.ok(!minimaxSignedIn(text), text)
})

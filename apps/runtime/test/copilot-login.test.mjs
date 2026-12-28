import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { copilotConfigFile, copilotSignedIn, useFileTokenStore } from '../image/copilot-auth.mjs'
import { deviceCodePrompt, runCopilotLogin, VERIFICATION_URI } from '../image/copilot-login.mjs'

// What `copilot login --device-code` 1.0.129 prints without a terminal.
const OUTPUT =
  'To authenticate, visit https://github.com/login/device and enter code ABCD-1234\nWaiting for authorization...\n'

// `copilot login --device-code` as it prints and stores its login.
async function fakeCli(dir, { approve = true } = {}) {
  const cli = join(dir, 'copilot')

  await writeFile(
    cli,
    `#!/usr/bin/env node
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const settings = readFileSync(join(process.env.COPILOT_HOME, 'settings.json'), 'utf8')
writeFileSync(join(${JSON.stringify(dir)}, 'seen.json'), JSON.stringify({ argv: process.argv.slice(2),
  home: process.env.HOME, copilotHome: process.env.COPILOT_HOME, settings: JSON.parse(settings),
  token: process.env.NUPHOS_TOKEN, github: process.env.GH_TOKEN ?? process.env.COPILOT_GITHUB_TOKEN }))
process.stdout.write(${JSON.stringify(OUTPUT)})
setTimeout(() => {
  if (!${approve}) process.exit(1)
  mkdirSync(process.env.COPILOT_HOME, { recursive: true })
  writeFileSync(join(process.env.COPILOT_HOME, 'config.json'), '// User settings belong in settings.json.\\n' +
    JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'octocat' },
      loggedInUsers: [{ host: 'https://github.com', login: 'octocat' }],
      copilot_tokens: { 'https://github.com:octocat': 'secret' } }))
}, 50)
`,
  )
  await chmod(cli, 0o755)

  return cli
}

test('the device page and code are read from the CLI output', () => {
  assert.deepEqual(deviceCodePrompt(OUTPUT), {
    type: 'device',
    verificationUri: VERIFICATION_URI,
    userCode: 'ABCD-1234',
  })
  assert.equal(deviceCodePrompt('Waiting for authorization...'), null)
  // Another site's page is never shown as GitHub's.
  assert.equal(
    deviceCodePrompt('visit https://example.com/login/device and enter code ABCD-1234\n'),
    null,
  )
})

test('a sign-in shows the code, then reports signed in once the login is stored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-copilot-login-'))
  const prior = { NUPHOS_TOKEN: process.env.NUPHOS_TOKEN, GH_TOKEN: process.env.GH_TOKEN }

  process.env.NUPHOS_TOKEN = 'conversation-token'
  process.env.GH_TOKEN = 'github-token'
  try {
    const frames = []

    await runCopilotLogin({
      executable: await fakeCli(dir),
      home: dir,
      emit: (f) => frames.push(f),
    })
    assert.deepEqual(frames, [
      { type: 'device', verificationUri: VERIFICATION_URI, userCode: 'ABCD-1234' },
      { type: 'authenticated' },
    ])
    const seen = JSON.parse(await readFile(join(dir, 'seen.json'), 'utf8'))

    assert.deepEqual(seen.argv, ['login', '--device-code'])
    assert.equal(seen.home, dir)
    assert.equal(seen.copilotHome, join(dir, '.copilot'))
    // The login goes to a file in this home, not the keychain every home shares.
    assert.equal(seen.settings.storeTokenPlaintext, true)
    assert.equal(seen.token, undefined)
    assert.equal(seen.github, undefined)
    assert.ok(!JSON.stringify(frames).includes('secret'))
  } finally {
    for (const [key, value] of Object.entries(prior))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    await rm(dir, { recursive: true, force: true })
  }
})

test('a sign-in the user never approves fails without a credential in any frame', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-copilot-login-'))

  try {
    const frames = []

    await assert.rejects(
      runCopilotLogin({
        executable: await fakeCli(dir, { approve: false }),
        home: dir,
        emit: (f) => frames.push(f),
      }),
      /did not complete/u,
    )
    assert.equal(frames.length, 1)
    assert.equal(frames[0].type, 'device')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the file store is added to the settings already in the home', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-copilot-settings-'))
  const file = join(dir, '.copilot', 'settings.json')

  try {
    await mkdir(join(dir, '.copilot'))
    await writeFile(file, '// comment\n{"model":"gpt-5"}\n')
    await useFileTokenStore(dir)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
      model: 'gpt-5',
      storeTokenPlaintext: true,
    })
    // Settings that are not one JSON object are left as they are.
    await writeFile(file, '[1]')
    await useFileTokenStore(dir)
    assert.equal(await readFile(file, 'utf8'), '[1]')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('only a config.json that names a signed-in account is a login', () => {
  assert.equal(copilotConfigFile('/h'), '/h/.copilot/config.json')
  assert.ok(copilotSignedIn('{"loggedInUsers":[{"host":"https://github.com","login":"a"}]}'))
  assert.ok(copilotSignedIn('// header\n{"lastLoggedInUser":{"login":"a"}}'))
  for (const text of [
    '',
    '{}',
    'not json',
    '{"loggedInUsers":[]}',
    '{"logged_in_users":[{"login":"a"}]}',
    '{"trustedFolders":["/w"]}',
  ])
    assert.ok(!copilotSignedIn(text), text)
})

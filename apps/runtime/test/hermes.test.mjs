import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { agentEnv } from '../image/acp-shim.mjs'
import { runHermes, runHermesLogin, signInPage } from '../image/hermes-login.mjs'
import { hermesProfile, modelBlock } from '../image/hermes-session.mjs'

const ROOT_CONFIG =
  'agent:\n  max_turns: 9\nmodel:\n  provider: nous\n  default: z-ai/glm-5.3\nupdates:\n  check: true\n'

test('the sign-in model is the only part of the root config a profile copies', () => {
  assert.equal(modelBlock(ROOT_CONFIG), 'model:\n  provider: nous\n  default: z-ai/glm-5.3')
  assert.equal(modelBlock('agent:\n  max_turns: 9\n'), '')
})

test("a profile keeps the whole model block of an installer's config", () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-runtime-'))
  try {
    mkdirSync(join(home, '.hermes'))
    writeFileSync(
      join(home, '.hermes', 'config.yaml'),
      'model:\n  default: gpt-5.5\n\n# Inference provider\n  provider: openai-codex\n\nagent:\n  max_turns: 9\n',
    )
    const config = readFileSync(join(hermesProfile(home, home), 'config.yaml'), 'utf8')
    assert.ok(
      config.startsWith(
        'model:\n  default: gpt-5.5\n\n# Inference provider\n  provider: openai-codex\ngateway:\n',
      ),
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('each conversation and each teammate in it runs Hermes from a profile of its own', () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-runtime-'))
  try {
    mkdirSync(join(home, '.hermes'))
    writeFileSync(join(home, '.hermes', 'config.yaml'), ROOT_CONFIG)
    const env = (session) => agentEnv('hermes', { env: session }, { HOME: home, PATH: '/bin' })
    const owner = env({ NUPHOS_SESSION_ID: 'conversation-a', NUPHOS_TOKEN: 'a' })
    const again = env({ NUPHOS_SESSION_ID: 'conversation-a', NUPHOS_TOKEN: 'a' })
    const other = env({ NUPHOS_SESSION_ID: 'conversation-b', NUPHOS_TOKEN: 'b' })
    const teammate = env({
      NUPHOS_SESSION_ID: 'conversation-a',
      NUPHOS_SESSION_ACTOR: 'teammate',
      NUPHOS_TOKEN: 't',
    })
    // A profile per session home, under the root that holds the login.
    assert.equal(owner.HERMES_HOME, again.HERMES_HOME)
    assert.equal(new Set([owner, other, teammate].map((e) => e.HERMES_HOME)).size, 3)
    for (const { HERMES_HOME } of [owner, other, teammate]) {
      assert.equal(dirname(HERMES_HOME), join(home, '.hermes', 'profiles'))
      assert.match(basename(HERMES_HOME), /^[a-f0-9]{64}$/u)
    }
    const config = readFileSync(join(owner.HERMES_HOME, 'config.yaml'), 'utf8')
    assert.ok(config.startsWith('model:\n  provider: nous\n  default: z-ai/glm-5.3\n'))
    assert.match(config, /^ {2}standalone: true$/mu)
    assert.match(config, /^ {2}memory_enabled: false$/mu)
    assert.match(config, /^ {2}allow_lazy_installs: false$/mu)
    assert.doesNotMatch(config, /max_turns|check: true/u)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("a computer's profile lets Hermes install what its provider needs", () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-runtime-'))
  try {
    const computer = { HOME: home, NUPHOS_AGENT_HOME: home, PATH: '/bin' }
    const { HERMES_HOME } = agentEnv('hermes', { env: {} }, computer)
    const config = readFileSync(join(HERMES_HOME, 'config.yaml'), 'utf8')
    assert.match(config, /^ {2}adopt_external_logins: false\nupdates:$/mu)
    assert.doesNotMatch(config, /allow_lazy_installs/u)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("a computer's profile keeps installs off when its owner turned them off", () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-runtime-'))
  try {
    mkdirSync(join(home, '.hermes'))
    const computer = { HOME: home, NUPHOS_AGENT_HOME: home, PATH: '/bin' }
    const profile = (owned) => {
      writeFileSync(join(home, '.hermes', 'config.yaml'), owned)
      const { HERMES_HOME } = agentEnv('hermes', { env: {} }, computer)
      return readFileSync(join(HERMES_HOME, 'config.yaml'), 'utf8')
    }
    for (const off of [
      'security:\n  allow_lazy_installs: false\n',
      "security:\r\n# why\r\n\r\n  redact_secrets: true\r\n  allow_lazy_installs: 'Off'\r\n",
      'security: {allow_lazy_installs: false}\n',
      '{"security": {"allow_lazy_installs": false}}\n',
      'security:\n  "allow_lazy_installs": false\n',
      'security:\n  allow_lazy_installs: 0\n',
      'security:\n  allow_lazy_installs: n\n',
      'security:\n  allow_lazy_installs: null\n',
      'security:\n  allow_lazy_installs: ~\n',
      'security:\n  allow_lazy_installs: !!bool false\n',
      "security:\n  allow_lazy_installs: 'true'\n",
    ])
      assert.match(profile(off), /^security:\n {2}allow_lazy_installs: false$/mu)
    for (const on of [
      'security:\n  allow_lazy_installs: true\n',
      'security: {allow_lazy_installs: Yes, redact_secrets: true}\n',
      'security:\r\n  allow_lazy_installs: on # default\r\n',
      'security:\n  # allow_lazy_installs: false\n  redact_secrets: true\n',
    ])
      assert.doesNotMatch(profile(on), /allow_lazy_installs/u)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("installs stay off when the user's own Hermes, outside Nuphos's home, turned them off", () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-runtime-'))
  try {
    const home = join(dir, 'nuphos')
    const owner = join(dir, 'owner')
    mkdirSync(join(owner, '.hermes'), { recursive: true })
    writeFileSync(
      join(owner, '.hermes', 'config.yaml'),
      'security:\n  allow_lazy_installs: false\n',
    )
    const profile = hermesProfile(home, join(dir, 'session'), dir, true, owner)
    assert.match(readFileSync(join(profile, 'config.yaml'), 'utf8'), /allow_lazy_installs: false/u)
    // A config that cannot be read, here a directory, keeps them off instead of stopping anything.
    rmSync(join(owner, '.hermes', 'config.yaml'))
    mkdirSync(join(owner, '.hermes', 'config.yaml'))
    hermesProfile(home, join(dir, 'session'), dir, true, owner)
    assert.match(readFileSync(join(profile, 'config.yaml'), 'utf8'), /allow_lazy_installs: false/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a profile still starts before anyone has signed in', () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-runtime-'))
  try {
    const profile = hermesProfile(home, home, '/workspace')
    const config = readFileSync(join(profile, 'config.yaml'), 'utf8')
    assert.ok(config.startsWith('gateway:\n'))
    assert.match(config, /external_dirs: \["\/workspace\/\.agents\/skills"\]/u)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("a profile reads the provider keys the user keeps in the root's .env", () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-runtime-'))
  try {
    mkdirSync(join(home, '.hermes'))
    const env = join(home, '.hermes', '.env')
    writeFileSync(env, 'OPENCODE_GO_API_KEY=sk-go-test\n')
    const profile = hermesProfile(home, home, '/workspace')
    assert.ok(existsSync(join(profile, '.env')), 'the profile has no .env')
    assert.equal(readFileSync(join(profile, '.env'), 'utf8'), 'OPENCODE_GO_API_KEY=sk-go-test\n')
    assert.equal(statSync(join(profile, '.env')).mode & 0o777, 0o600)
    // A key removed from the root is gone from the profile the next time it starts.
    rmSync(env)
    hermesProfile(home, home, '/workspace')
    assert.ok(!existsSync(join(profile, '.env')))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

const PROVIDERS = [
  { id: 'openrouter', name: 'OpenRouter', key: true, oauth: true, model: 'z-ai/glm-5.3' },
  { id: 'anthropic', name: 'Anthropic', key: true, oauth: true, model: 'claude-x' },
  { id: 'nous', name: 'Nous Portal', key: false, oauth: true, model: 'z-ai/glm-5.3' },
  { id: 'lmstudio', name: 'LM Studio', key: true, oauth: false, model: '' },
]

/** A Hermes that answers each command the way the real one does, and records them. */
function fakeHermes(output = {}) {
  const calls = []
  const run = (command, args, options = {}) => {
    const call = { command, args, stdin: '', env: options.env }
    calls.push(call)
    let finish
    const done = new Promise((resolve) => {
      finish = resolve
    })
    if (args[0] === 'config' || args[0] === 'pm' || args[1] === 'list') finish('')
    else if (args[3] === 'api-key') {
      /* finishes once the key arrives */
    } else
      setImmediate(() => {
        options.onOutput?.(output[args[2]])
        // A device page stays up until the approval, well after the page settles.
        if (!output.paste) setTimeout(() => finish(''), 20)
      })
    return {
      write: (text) => {
        call.stdin += text
        finish('')
      },
      end: () => {},
      done,
    }
  }
  return { calls, run }
}

async function signIn(answers, hermes, windows = false, prepare = true) {
  const frames = []
  const lines = (async function* () {
    for (const answer of answers) yield answer
  })()
  await runHermesLogin({
    lines,
    emit: (frame) => frames.push(frame),
    run: hermes.run,
    settleMs: 0,
    providers: PROVIDERS,
    windows,
    prepare,
  })
  return frames
}

test("a computer's Hermes prepares its home while the user answers, and signs in after", async () => {
  const hermes = fakeHermes()
  const run = hermes.run
  let prepared
  // `hermes auth list` prepares a new home's dependencies first: here, until released.
  hermes.run = (command, args, options) => {
    if (args[1] !== 'list') return run(command, args, options)
    hermes.calls.push({ command, args })
    return { write() {}, end() {}, done: new Promise((resolve) => (prepared = resolve)) }
  }
  const frames = []
  const answers = ['openrouter', 'api-key', 'sk-secret']
  const login = runHermesLogin({
    lines: (async function* () {
      yield* answers
    })(),
    emit: (frame) => frames.push(frame),
    run: hermes.run,
    settleMs: 0,
    providers: PROVIDERS,
  })
  await new Promise((resolve) => setTimeout(resolve, 50))
  // Started before the first question, which says so; the key waits for it to finish.
  assert.deepEqual(hermes.calls[0].args, ['auth', 'list'])
  assert.equal(
    frames[0].message,
    'Choose a model provider. Hermes gets ready meanwhile, which can take a minute the first time',
  )
  assert.equal(frames.at(-1).type, 'input')
  assert.equal(
    hermes.calls.find((call) => call.args[1] === 'add'),
    undefined,
  )
  prepared('')
  await login
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
  assert.equal(hermes.calls.find((call) => call.args[1] === 'add').stdin, 'sk-secret\n')
})

test('the image, whose Hermes is prepared already, asks at once and prepares nothing', async () => {
  const hermes = fakeHermes()
  const frames = await signIn(['openrouter', 'api-key', 'sk-secret'], hermes, false, false)
  assert.equal(frames[0].message, 'Choose a model provider')
  assert.ok(hermes.calls.every((call) => call.args[1] !== 'list'))
})

test("a computer installs Anthropic's package at sign-in, before a key or account is added", async () => {
  const page = 'Open this link:\n  https://claude.ai/oauth/authorize?x=1\n\nAuthorization code: '
  for (const method of ['api-key', 'oauth']) {
    const hermes = fakeHermes({ paste: true, anthropic: page })
    await signIn(['anthropic', method, 'secret'], hermes)
    const ran = hermes.calls.map((call) => call.args.slice(0, 2).join(' '))
    assert.ok(ran.indexOf('pm install') > ran.indexOf('auth list'))
    assert.ok(ran.indexOf('pm install') < ran.indexOf('auth add'))
  }
})

test('a sign-in fails when that package cannot be installed', async () => {
  const hermes = fakeHermes()
  const { run } = hermes
  hermes.run = (command, args, options) =>
    args[0] === 'pm'
      ? { write() {}, end() {}, done: Promise.reject(new Error('offline')) }
      : run(command, args, options)
  await assert.rejects(signIn(['anthropic', 'api-key', 'sk-secret'], hermes), /offline/u)
  assert.ok(hermes.calls.every((call) => call.args[1] !== 'add'))
})

test('other providers, and the image, install nothing at sign-in', async () => {
  for (const [provider, prepare] of [
    ['openrouter', true],
    ['anthropic', false],
  ]) {
    const hermes = fakeHermes()
    await signIn([provider, 'api-key', 'sk-secret'], hermes, false, prepare)
    assert.ok(hermes.calls.every((call) => call.args[0] !== 'pm'))
  }
})

test('an API key reaches Hermes on stdin, never on its command line', async () => {
  const hermes = fakeHermes()
  const frames = await signIn(['lmstudio', 'sk-secret', 'qwen3-coder'], hermes)
  const add = hermes.calls.find((call) => call.args[1] === 'add')
  assert.deepEqual(add.args, ['auth', 'add', 'lmstudio', '--type', 'api-key'])
  assert.equal(add.stdin, 'sk-secret\n')
  assert.ok(hermes.calls.every((call) => !call.args.includes('sk-secret')))
  // No default model for this provider, so one is asked for.
  assert.deepEqual(frames.at(-2), { type: 'input', message: 'LM Studio model ID' })
  assert.deepEqual(
    hermes.calls.filter((call) => call.args[0] === 'config').map((call) => call.args.slice(3)),
    [
      ['model.provider', 'lmstudio'],
      ['model.default', 'qwen3-coder'],
    ],
  )
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
})

test('each provider in the list says whether it takes an API key, an account or either', async () => {
  const frames = await signIn(['lmstudio', 'sk-secret', 'qwen3-coder'], fakeHermes())
  assert.deepEqual(frames[0].options, [
    { value: 'nous', label: 'Nous Portal', hint: 'Account' },
    { value: 'anthropic', label: 'Anthropic', hint: 'API key or Account' },
    { value: 'openrouter', label: 'OpenRouter', hint: 'API key or Account' },
    { value: 'lmstudio', label: 'LM Studio', hint: 'API key' },
  ])
})

test('on Windows, the list says only what can be used there', async () => {
  const hermes = fakeHermes({
    paste: true,
    anthropic: 'Open this link:\n  https://claude.ai/oauth/authorize?x=1\n\nAuthorization code: ',
  })
  const frames = await signIn(['anthropic', 'pasted-code'], hermes, true)
  assert.deepEqual(frames[0].options, [
    { value: 'nous', label: 'Nous Portal', hint: 'Account' },
    { value: 'anthropic', label: 'Anthropic', hint: 'Account' },
  ])
})

test('a Claude subscription says what it needs, and its code is pasted back', async () => {
  const hermes = fakeHermes({
    paste: true,
    anthropic: 'Open this link:\n  https://claude.ai/oauth/authorize?x=1\n\nAuthorization code: ',
  })
  const frames = await signIn(['anthropic', 'oauth', 'pasted-code'], hermes)
  assert.deepEqual(frames[1].options[0], {
    value: 'oauth',
    label: 'Claude subscription',
    hint: 'Needs a Claude Max plan with extra usage turned on',
  })
  assert.deepEqual(frames[2], {
    type: 'browser',
    url: 'https://claude.ai/oauth/authorize?x=1',
    paste: 'code',
  })
  const add = hermes.calls.find((call) => call.args[1] === 'add')
  assert.deepEqual(add.args, ['auth', 'add', 'anthropic', '--type', 'oauth', '--no-browser'])
  assert.equal(add.stdin, 'pasted-code\n')
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
})

test('a device page shows its code and Hermes waits for the approval itself', async () => {
  const hermes = fakeHermes({
    nous: 'Portal: https://portal.nousresearch.com\n\nTo continue:\n  1. Open: https://portal.nousresearch.com/manage-subscription?user_code=QY8H-7RFM\n  2. If prompted, enter code: QY8H-7RFM\nWaiting for approval...',
  })
  // Nous has no API key, so there is no method to choose.
  const frames = await signIn(['nous'], hermes)
  assert.deepEqual(frames[1], {
    type: 'browser',
    url: 'https://portal.nousresearch.com/manage-subscription?user_code=QY8H-7RFM',
    instructions: 'Enter code: QY8H-7RFM',
  })
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
})

test('Codex prints its code on the line after the prompt, in color', () => {
  assert.deepEqual(
    signInPage(
      '  1. Open this URL in your browser:\n     \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n  2. Enter this code:\n     \u001b[94mGCRU-S2PVN\u001b[0m\n',
    ),
    { url: 'https://auth.openai.com/codex/device', instructions: 'Enter code: GCRU-S2PVN' },
  )
})

test('the shipped provider list has what the sign-in features and offers', () => {
  const providers = JSON.parse(
    readFileSync(new URL('../image/hermes-providers.json', import.meta.url), 'utf8'),
  )
  const ids = providers.map((provider) => provider.id)
  for (const id of ['nous', 'openai-codex', 'anthropic', 'openrouter'])
    assert.ok(ids.includes(id), id)
  assert.ok(!ids.includes('qwen-oauth'))
  // A Free ChatGPT plan answers HTTP 400 to gpt-6-sol; this one works on every plan.
  assert.equal(providers.find((provider) => provider.id === 'openai-codex').model, 'gpt-5.6-luna')
  assert.equal(new Set(providers.map((provider) => provider.name)).size, providers.length)
})

test('on Windows, only sign-ins that never use the hidden prompt are offered', async () => {
  const hermes = fakeHermes({
    paste: true,
    anthropic: 'Open this link:\n  https://claude.ai/oauth/authorize?x=1\n\nAuthorization code: ',
  })
  const frames = await signIn(['anthropic', 'pasted-code'], hermes, true)
  // No API key anywhere, and OpenRouter's code goes through the hidden prompt too.
  assert.deepEqual(
    frames[0].options.map((option) => option.value),
    ['nous', 'anthropic'],
  )
  assert.match(frames[0].message, /API keys cannot be added on Windows yet/u)
  // A Claude subscription is the only method left, so there is nothing to choose.
  assert.equal(frames[1].type, 'browser')
  assert.ok(hermes.calls.every((call) => !call.args.includes('api-key')))
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
})

/**
 * Signs in to DeepSeek by running the wrapper as a computer does: openab hands it the
 * CLI and a fresh home (shimEnv), and the CLI here is a stub. Like a Hermes from the
 * official installer, it refuses `auth add` until it may prepare the new home's
 * dependencies; `broken` never can, as when the package index is unreachable.
 */
function signInOnComputer({ env = {}, broken = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hermes-computer-'))
  const home = join(root, 'hermes-home')
  mkdirSync(home)
  const cli = join(root, 'hermes')
  writeFileSync(
    cli,
    [
      '#!/bin/sh',
      'case "$1" in',
      '  auth)',
      `    if ${broken ? 'true' : '[ -n "$HERMES_DISABLE_LAZY_INSTALLS" ]'}; then`,
      '      echo "error: no dependency environment is committed for this install; run hermes pm repair" >&2',
      '      exit 1',
      '    fi',
      '    read -r key',
      '    mkdir -p "$HERMES_HOME" && printf \'{"%s":"%s"}\' "$3" "$key" > "$HERMES_HOME/auth.json" ;;',
      '  config) printf \'%s: %s\\n\' "$4" "$5" >> "$HERMES_HOME/config.yaml" ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o755 },
  )
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../image/hermes-login.mjs', import.meta.url))],
    {
      input: 'deepseek\nsk-test\n',
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: home,
        NUPHOS_AGENT_EXECUTABLE: cli,
        NUPHOS_AGENT_HOME: home,
        ...env,
      },
    },
  )
  const frames = result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const read = (file) => {
    try {
      return readFileSync(join(home, '.hermes', file), 'utf8')
    } catch {
      return undefined
    }
  }
  const signedIn = { frames, auth: read('auth.json'), config: read('config.yaml') }
  rmSync(root, { recursive: true, force: true })
  return signedIn
}

test("a computer's Hermes prepares a fresh home and signs in", () => {
  const { frames, auth, config } = signInOnComputer()
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
  assert.equal(auth, '{"deepseek":"sk-test"}')
  assert.equal(config, 'model.provider: deepseek\nmodel.default: deepseek-flash\n')
})

test('the image still refuses on-demand installs when its environment says so', () => {
  const { frames, auth } = signInOnComputer({ env: { HERMES_DISABLE_LAZY_INSTALLS: '1' } })
  assert.equal(frames.at(-1).type, 'error')
  assert.equal(auth, undefined)
})

test('a home Hermes cannot prepare is reported as that, not as a wrong answer', () => {
  const { frames } = signInOnComputer({ broken: true })
  assert.deepEqual(frames.at(-1), { type: 'error', reason: 'environment' })
})

test('a Hermes that stops reading before the key is reported, not lost in the pipe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-computer-'))
  try {
    const cli = join(root, 'hermes')
    // Refuses, closes its stdin, and lives on a moment, so the key meets a closed pipe.
    writeFileSync(
      cli,
      [
        '#!/bin/sh',
        'exec 0<&-',
        'echo "error: no dependency environment is committed for this install"',
        'sleep 0.3',
        'exit 1',
        '',
      ].join('\n'),
      { mode: 0o755 },
    )
    let refused
    const said = new Promise((resolve) => {
      refused = resolve
    })
    const add = runHermes(cli, ['auth', 'add', 'deepseek', '--type', 'api-key'], {
      onOutput: refused,
    })
    await said
    add.write('sk-test\n')
    add.end()
    await assert.rejects(add.done, { reason: 'environment' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test(
  'a sign-in stopped the way OpenAB stops it leaves no Hermes behind',
  { skip: process.platform === 'win32' && 'no process groups on Windows' },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'hermes-cancel-'))
    const executable = join(root, 'hermes')
    const pidFile = join(root, 'cli.pid')
    let cli

    try {
      writeFileSync(executable, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`, {
        mode: 0o755,
      })
      // OpenAB starts the command in a session, and so a group, of its own and, on cancel, a
      // superseding sign-in or a lost connection, SIGKILLs that group, so no handler runs.
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('../image/hermes-login.mjs', import.meta.url))],
        {
          env: { PATH: process.env.PATH, HOME: root, NUPHOS_AGENT_EXECUTABLE: executable },
          stdio: ['pipe', 'pipe', 'inherit'],
          detached: true,
        },
      )

      for (let wait = 0; wait < 100 && !cli; wait++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        cli = Number(await readFile(pidFile, 'utf8').catch(() => '')) || undefined
      }
      assert.ok(cli && alive(cli), 'the CLI never started')
      process.kill(-child.pid, 'SIGKILL')
      for (let wait = 0; wait < 40 && alive(cli); wait++)
        await new Promise((resolve) => setTimeout(resolve, 50))
      assert.ok(!alive(cli), 'the CLI outlived its sign-in')
    } finally {
      if (cli && alive(cli)) process.kill(cli, 'SIGKILL')
      rmSync(root, { recursive: true, force: true })
    }
  },
)

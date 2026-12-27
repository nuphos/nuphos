import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  authorizeUrl,
  isAuthorizationCode,
  loginChoice,
  runClaudeLogin,
} from '../image/claude-login.mjs'

// A managed runtime's login is the file its agent signs in with. These tests only ever
// write where they are told to, but on such a pod they do not spawn a CLI at all.
const onManagedRuntime =
  process.env.HOME?.startsWith('/home/node') === true &&
  Object.keys(process.env).some((name) => name.startsWith('NUPHOS_RUNTIME'))
const spawnsCli = { skip: onManagedRuntime && 'never spawns a sign-in on a managed runtime' }

const URL_LINE =
  "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=c&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s\n"

// What `claude auth login --claudeai` does without a TTY in the pinned CLI: print the
// manual URL, then read `code#state` lines from stdin and store the credential under
// USER, as the macOS Keychain does; `auth status` finds it only for that same USER. The
// fixture stores it at the path the test passes as its first argument, never anywhere
// its environment points: in a managed runtime HOME is the runtime's real sign-in, and
// a test run there once overwrote it (NUPS-1172). A wrapper that leaked the wrong HOME
// or CLAUDE_CONFIG_DIR is caught by the recorded values, not by a file landing in the
// real login.
const FAKE_CLI = `
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
const target = process.argv[2];
const user = process.env.USER ?? null;
if (process.argv.slice(-3).join(' ') === 'auth status --json') {
  let loggedIn = false;
  try { loggedIn = JSON.parse(readFileSync(target, 'utf8')).user === user; } catch {}
  // Claude Code applies its settings' env, so a key there signs it in.
  try { loggedIn ||= Boolean(JSON.parse(readFileSync(process.env.CLAUDE_CONFIG_DIR + '/settings.json', 'utf8')).env.ANTHROPIC_API_KEY); } catch {}
  process.stdout.write(JSON.stringify({ loggedIn }));
  process.exit(loggedIn ? 0 : 1);
}
if (process.argv.slice(-3).join(' ') !== 'auth login --claudeai') process.exit(2);
process.stdout.write('Opening browser to sign in\\u2026\\n' + ${JSON.stringify(URL_LINE)} + 'Paste code here if prompted > ');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.includes('#')) process.exit(3);
  if (line !== 'good-code#state') process.exit(4);
  if (process.env.SKIP_WRITE !== '1') {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify({ env: Object.keys(process.env), home: process.env.HOME, configDir: process.env.CLAUDE_CONFIG_DIR, user }));
  }
  process.stdout.write('Login successful.\\n');
  process.exit(0);
});
`

const HOST_NOISE = ['__CF_USER_TEXT_ENCODING', 'UV_USE_IO_URING']

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'claude-login-test-'))
  const script = join(home, 'cli.mjs')

  await writeFile(script, FAKE_CLI)

  return { home, script }
}

function login({ script, credential, input, emit = () => {}, ...rest }) {
  return runClaudeLogin({
    executable: process.execPath,
    args: [script, credential],
    input,
    emit,
    ...rest,
  })
}

const pasteWhenAsked = (input) => (frame) => {
  if (frame.type === 'authorize') input.write('good-code#state\n')
}

test('reads the authorize URL the pinned CLI prints and refuses any other destination', () => {
  assert.equal(
    authorizeUrl(`\x1b[2mOpening browser\x1b[0m\n${URL_LINE}`),
    URL_LINE.slice(URL_LINE.indexOf('https://')).trim(),
  )
  assert.equal(
    authorizeUrl('visit: https://claude.ai/oauth/authorize?x=1'),
    'https://claude.ai/oauth/authorize?x=1',
  )
  assert.equal(authorizeUrl('visit: https://evil.example/oauth/authorize?x=1'), null)
  assert.equal(authorizeUrl('visit: https://claude.com/somewhere-else'), null)
  assert.equal(authorizeUrl('visit: http://claude.com/cai/oauth/authorize'), null)
  assert.equal(authorizeUrl(URL_LINE.slice(0, 20)), null)
})

test('only a single code#state line is treated as an authorization code', () => {
  assert.ok(isAuthorizationCode('abc-DEF_123#uoYDTanuto1Cz7W8Xq0pIbvDZZoNqnLELe6UFQ3qf7M'))
  assert.ok(!isAuthorizationCode('abc'))
  assert.ok(!isAuthorizationCode('a#b#c'))
  assert.ok(!isAuthorizationCode('a b#c'))
  assert.ok(!isAuthorizationCode('#state'))
})

test(
  'the pasted code signs the runtime in and the credential never leaves it',
  spawnsCli,
  async () => {
    const { home, script } = await fixture()
    const credential = join(home, '.claude', '.credentials.json')
    const input = new PassThrough()
    const frames = []

    try {
      await login({
        script,
        credential,
        home,
        input,
        emit: (frame) => {
          frames.push(frame)
          if (frame.type === 'authorize') {
            input.write('not a code\n')
            input.write('good-code#state\n')
          }
        },
      })
      assert.deepEqual(frames, [
        { type: 'authorize', url: URL_LINE.slice(URL_LINE.indexOf('https://')).trim() },
        { type: 'authenticated' },
      ])
      const stored = JSON.parse(await readFile(credential, 'utf8'))

      // The child sees exactly the home and config dir the caller chose, and nothing else.
      assert.deepEqual(stored.env.filter((name) => !HOST_NOISE.includes(name)).sort(), [
        'CLAUDE_CONFIG_DIR',
        'HOME',
        'PATH',
        'TERM',
      ])
      assert.equal(stored.home, home)
      assert.equal(stored.configDir, join(home, '.claude'))
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)

test(
  'an ambient CLAUDE_CONFIG_DIR is ignored: the caller decides where the login lands',
  spawnsCli,
  async () => {
    const { home, script } = await fixture()
    const configDir = join(home, 'runtime-config')
    const ambient = join(home, 'ambient-config')
    const input = new PassThrough()
    const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }

    // What a managed runtime pod or a desktop's local agent has in its environment.
    process.env.HOME = join(home, 'ambient-home')
    process.env.CLAUDE_CONFIG_DIR = ambient
    try {
      await login({
        script,
        credential: join(configDir, '.credentials.json'),
        home,
        configDir,
        input,
        emit: pasteWhenAsked(input),
      })
      const stored = JSON.parse(await readFile(join(configDir, '.credentials.json'), 'utf8'))

      assert.equal(stored.home, home)
      assert.equal(stored.configDir, configDir)
      await assert.rejects(readFile(join(ambient, '.credentials.json')), { code: 'ENOENT' })
    } finally {
      process.env.HOME = saved.HOME
      if (saved.CLAUDE_CONFIG_DIR === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved.CLAUDE_CONFIG_DIR
      await rm(home, { recursive: true, force: true })
    }
  },
)

test(
  'a credential that only exists in the ambient config dir does not count as a sign-in',
  spawnsCli,
  async () => {
    const { home, script } = await fixture()
    const ambient = join(home, 'ambient-config')
    const input = new PassThrough()
    const saved = process.env.CLAUDE_CONFIG_DIR

    await mkdir(ambient, { recursive: true })
    await writeFile(join(ambient, '.credentials.json'), '{"claudeAiOauth":{}}')
    process.env.CLAUDE_CONFIG_DIR = ambient
    try {
      // The CLI stores nothing; the only credential on disk is the ambient one.
      await assert.rejects(
        runClaudeLogin({
          executable: 'sh',
          args: ['-c', `SKIP_WRITE=1 exec "${process.execPath}" "${script}" "$@"`, 'sh', 'unused'],
          home,
          input,
          emit: pasteWhenAsked(input),
        }),
        { reason: 'failed' },
      )
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved
      await rm(home, { recursive: true, force: true })
    }
  },
)

test(
  'a gateway that cannot relay the code fails at once instead of waiting 15 minutes',
  spawnsCli,
  async () => {
    const { home, script } = await fixture()
    const input = new PassThrough()

    input.end()
    try {
      await assert.rejects(login({ script, credential: join(home, 'unused'), home, input }), {
        reason: 'input_unavailable',
      })
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)

test(
  'a CLI that exits cleanly without storing a credential is not a sign-in',
  spawnsCli,
  async () => {
    const { home, script } = await fixture()
    const input = new PassThrough()

    try {
      await assert.rejects(
        runClaudeLogin({
          executable: 'sh',
          args: ['-c', `SKIP_WRITE=1 exec "${process.execPath}" "${script}" "$@"`, 'sh', 'unused'],
          home,
          input,
          emit: pasteWhenAsked(input),
        }),
        { reason: 'failed' },
      )
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)

test(
  'the CLI entrypoint keeps HOME and hands an added agent only its own config and Keychain dirs',
  spawnsCli,
  async () => {
    const { home, script } = await fixture()
    const configDir = join(home, 'instance-claude')
    // Off macOS the wrapper checks for the login where the real CLI writes it.
    const credential = join(configDir, '.credentials.json')
    const executable = join(home, 'claude')

    try {
      await writeFile(
        executable,
        `#!/bin/sh\nexec "${process.execPath}" "${script}" "${credential}" "$@"\n`,
        {
          mode: 0o755,
        },
      )
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('../image/claude-login.mjs', import.meta.url))],
        {
          env: {
            PATH: process.env.PATH,
            HOME: home,
            CLAUDE_CODE_EXECUTABLE: executable,
            CLAUDE_CONFIG_DIR: configDir,
            CLAUDE_SECURESTORAGE_CONFIG_DIR: configDir,
            USER: 'nuphos-test-user',
          },
          stdio: ['pipe', 'pipe', 'inherit'],
        },
      )
      const frames = []

      for await (const line of createInterface({ input: child.stdout })) {
        const frame = JSON.parse(line)

        frames.push(frame.type)
        if (frame.type === 'authorize') child.stdin.write('good-code#state\n')
      }
      assert.deepEqual(frames, ['authorize', 'authenticated'])
      const stored = JSON.parse(await readFile(credential, 'utf8'))

      assert.equal(stored.home, home)
      assert.equal(stored.configDir, configDir)
      assert.ok(stored.env.includes('CLAUDE_SECURESTORAGE_CONFIG_DIR'))
      // The login is stored for the account the agent's own status check looks under.
      assert.equal(stored.user, 'nuphos-test-user')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)

// What a Windows npm or pnpm install before 2.1.113 hands over: a script, not a program.
test('the CLI entrypoint starts a Claude Code that is a .js script', spawnsCli, async () => {
  const { home, script } = await fixture()
  const configDir = join(home, 'claude-config')
  const executable = join(home, 'cli.js')
  const args = JSON.stringify(join(configDir, '.credentials.json'))

  try {
    await writeFile(
      executable,
      `process.argv.splice(2, 0, ${args});\nimport(${JSON.stringify(pathToFileURL(script).href)})\n`,
    )
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../image/claude-login.mjs', import.meta.url))],
      {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          CLAUDE_CODE_EXECUTABLE: executable,
          CLAUDE_CONFIG_DIR: configDir,
          USER: 'nuphos-test-user',
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      },
    )
    const frames = []

    for await (const line of createInterface({ input: child.stdout })) {
      const frame = JSON.parse(line)

      frames.push(frame.type)
      if (frame.type === 'authorize') child.stdin.write('good-code#state\n')
    }
    assert.deepEqual(frames, ['authorize', 'authenticated'])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

const API_KEY = 'sk-ant-api03-test-key-not-real-0123456789'

test('only an Anthropic API key or a sign-out replaces the account sign-in', () => {
  assert.deepEqual(loginChoice(` ${API_KEY} `), { apiKey: API_KEY })
  assert.deepEqual(loginChoice('sign-out'), { signOut: true })
  assert.equal(loginChoice('sk-proj-an-openai-key-0123456789'), null)
  assert.equal(loginChoice(`${API_KEY} extra`), null)
  assert.equal(loginChoice('good-code#state'), null)
})

test(
  'an API key sent while the sign-in waits lands in Claude settings, and a sign-out removes it',
  spawnsCli,
  async () => {
    const { home, script } = await fixture()
    const credential = join(home, '.claude', '.credentials.json')
    const settings = join(home, '.claude', 'settings.json')
    const sendWhenAsked = (input, line, frames) => (frame) => {
      frames.push(frame)
      if (frame.type === 'authorize') input.write(`${line}\n`)
    }

    try {
      await mkdir(join(home, '.claude'), { recursive: true })
      await writeFile(settings, '{"syncClaudeAiSkills":false}')
      let input = new PassThrough()
      let frames = []

      await login({ script, credential, home, input, emit: sendWhenAsked(input, API_KEY, frames) })
      assert.deepEqual(
        frames.map((frame) => frame.type),
        ['authorize', 'authenticated'],
      )
      assert.equal(JSON.stringify(frames).includes(API_KEY), false)
      assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), {
        syncClaudeAiSkills: false,
        env: { ANTHROPIC_API_KEY: API_KEY },
      })
      assert.equal((await stat(settings)).mode & 0o777, 0o600)

      input = new PassThrough()
      frames = []
      await login({
        script,
        credential,
        home,
        input,
        emit: sendWhenAsked(input, 'sign-out', frames),
      })
      assert.deepEqual(
        frames.map((frame) => frame.type),
        ['authorize', 'signedOut'],
      )
      assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), { syncClaudeAiSkills: false })

      // An account sign-in replaces a key, which would otherwise outrank it.
      await writeFile(settings, JSON.stringify({ env: { ANTHROPIC_API_KEY: API_KEY } }))
      input = new PassThrough()
      await login({ script, credential, home, input, emit: pasteWhenAsked(input) })
      assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), {})
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)

test('`--api-key` reads the key from stdin, `--sign-out` removes it, and a closed stdin is no failure', async () => {
  const home = await mkdtemp(join(tmpdir(), 'claude-login-direct-test-'))
  const settings = join(home, '.claude', 'settings.json')
  const run = (flag, input) =>
    new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('../image/claude-login.mjs', import.meta.url)), flag],
        { env: { PATH: process.env.PATH, HOME: home } },
      )
      let out = ''
      child.stdout.on('data', (chunk) => (out += chunk))
      child.on('close', () => resolve(JSON.parse(out.trim()).type))
      child.stdin.end(input)
    })

  try {
    assert.equal(await run('--api-key', `${API_KEY}\n`), 'authenticated')
    assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), {
      env: { ANTHROPIC_API_KEY: API_KEY },
    })
    assert.equal(await run('--sign-out', ''), 'signedOut')
    assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), {})
    assert.equal(await run('--api-key', 'not-a-key\n'), 'error')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a key sent as the last line still signs in after stdin closes', spawnsCli, async () => {
  const { home, script } = await fixture()
  const credential = join(home, '.claude', '.credentials.json')
  const input = new PassThrough()
  const frames = []

  try {
    await login({
      script,
      credential,
      home,
      input,
      emit: (frame) => {
        frames.push(frame)
        if (frame.type === 'authorize') input.end(`${API_KEY}\n`)
      },
    })
    assert.deepEqual(
      frames.map((frame) => frame.type),
      ['authorize', 'authenticated'],
    )
  } finally {
    await rm(home, { recursive: true, force: true })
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
  'a sign-in stopped the way OpenAB stops it leaves no CLI behind',
  { skip: spawnsCli.skip || (process.platform === 'win32' && 'no process groups on Windows') },
  async () => {
    const { home } = await fixture()
    const executable = join(home, 'claude')
    const pidFile = join(home, 'cli.pid')
    let cli

    try {
      await writeFile(
        executable,
        // Like the real CLI, which waits on its local callback port, it outlives its stdin.
        `#!/bin/sh\necho $$ > "${pidFile}"\necho 'visit: https://claude.com/cai/oauth/authorize?x=1'\nexec sleep 30\n`,
        { mode: 0o755 },
      )
      // OpenAB starts the command in a process group of its own and, on cancel, a
      // superseding sign-in or a lost connection, SIGKILLs that group, so no handler runs.
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('../image/claude-login.mjs', import.meta.url))],
        {
          env: { PATH: process.env.PATH, HOME: home, CLAUDE_CODE_EXECUTABLE: executable },
          stdio: ['pipe', 'pipe', 'inherit'],
          detached: true,
        },
      )
      for await (const line of createInterface({ input: child.stdout })) {
        if (JSON.parse(line).type === 'authorize') break
      }
      cli = Number(await readFile(pidFile, 'utf8'))
      assert.ok(alive(cli))
      process.kill(-child.pid, 'SIGKILL')
      for (let wait = 0; wait < 40 && alive(cli); wait++)
        await new Promise((resolve) => setTimeout(resolve, 50))
      assert.ok(!alive(cli), 'the CLI outlived its sign-in')
    } finally {
      if (cli && alive(cli)) process.kill(cli, 'SIGKILL')
      await rm(home, { recursive: true, force: true })
    }
  },
)

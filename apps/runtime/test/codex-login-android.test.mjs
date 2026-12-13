import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// This file imports nothing from codex-login.mjs but `runDeviceLogin`, so it also runs against
// a codex-login.mjs from before the Android environment was added, and fails there on the
// assertions below rather than on a missing export.
const loginModule = fileURLToPath(new URL('../image/codex-login.mjs', import.meta.url))

const onManagedRuntime =
  process.env.HOME?.startsWith('/home/node') === true &&
  Object.keys(process.env).some((name) => name.startsWith('NUPHOS_RUNTIME'))

// What an Android phone's runtime sets for the native Codex CLI to load and reach OpenAI.
const phoneNetwork = {
  LD_LIBRARY_PATH: '/data/app/lib',
  SSL_CERT_FILE: '/data/app/ca.pem',
  CODEX_CA_CERTIFICATE: '/data/app/ca.pem',
  HTTPS_PROXY: 'http://127.0.0.1:1',
  HTTP_PROXY: 'http://127.0.0.1:2',
  NO_PROXY: 'localhost',
}
// Names the sign-in must never inherit, on a phone or anywhere else.
const secrets = {
  OPENAI_API_KEY: 'sk-not-passed',
  NUPHOS_RUNTIME_TOKEN: 'not-passed',
  CODEX_HOME: '/data/app/codex',
}
const prompt =
  '1. Open this link\n   https://auth.openai.com/codex/device\n2. Enter this one-time code (expires in 15 minutes)\n   ABCD-EFGH\n'

/**
 * Runs the real `runDeviceLogin` in its own Node process, reporting `platform`, against a
 * fake Codex CLI that writes the environment it was started with into the credential, and
 * returns that environment.
 */
async function signInEnvironment(platform) {
  const directory = await mkdtemp(join(tmpdir(), 'codex-login-android-'))
  // The sign-in makes its temporary CODEX_HOME under TMPDIR, so this one has to exist.
  const phoneTmp = join(directory, 'tmp')

  try {
    await mkdir(phoneTmp)
    const cli = join(directory, 'cli.mjs')
    const driver = join(directory, 'driver.mjs')

    await writeFile(
      cli,
      `import { writeFileSync } from 'node:fs';
      process.stdout.write(${JSON.stringify(prompt)});
      writeFileSync(process.env.CODEX_HOME + '/auth.json', JSON.stringify(process.env));`,
    )
    await writeFile(
      driver,
      `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
      const { runDeviceLogin } = await import(${JSON.stringify(loginModule)});
      await runDeviceLogin({
        args: [${JSON.stringify(cli)}],
        home: ${JSON.stringify(directory)},
        emit: (frame) => process.stdout.write(JSON.stringify(frame) + '\\n'),
      });`,
    )
    const child = spawn(process.execPath, [driver], {
      env: { PATH: process.env.PATH, ...phoneNetwork, TMPDIR: phoneTmp, ...secrets },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let stdout = ''

    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    const code = await new Promise((resolve) => child.once('close', resolve))

    assert.equal(code, 0)
    const frames = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))

    assert.deepEqual(
      frames.map((frame) => frame.type),
      ['device', 'authenticated'],
    )
    const env = JSON.parse(frames[1].authJson)

    // Set by the platform itself, not by the sign-in.
    for (const name of ['__CF_USER_TEXT_ENCODING', 'UV_USE_IO_URING']) delete env[name]

    return { env, directory, phoneTmp }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test(
  'on Android the Codex CLI the sign-in starts gets the phone network settings and no secrets',
  { skip: (onManagedRuntime || process.platform === 'win32') && 'spawns a sign-in' },
  async () => {
    const { env, directory, phoneTmp } = await signInEnvironment('android')

    assert.deepEqual(
      Object.keys(env).sort(),
      [...Object.keys(phoneNetwork), 'TMPDIR', 'CODEX_HOME', 'HOME', 'PATH', 'TERM'].sort(),
    )
    for (const [name, value] of Object.entries(phoneNetwork)) assert.equal(env[name], value)
    assert.equal(env.TMPDIR, phoneTmp)
    assert.equal(env.HOME, directory)
    assert.notEqual(env.CODEX_HOME, secrets.CODEX_HOME)
  },
)

test(
  'elsewhere the Codex CLI the sign-in starts gets the proxy and CA settings, and nothing of the phone',
  { skip: (onManagedRuntime || process.platform === 'win32') && 'spawns a sign-in' },
  async () => {
    for (const platform of ['linux', 'darwin']) {
      const { env, directory } = await signInEnvironment(platform)

      assert.deepEqual(
        Object.keys(env).sort(),
        [
          'SSL_CERT_FILE',
          'HTTPS_PROXY',
          'HTTP_PROXY',
          'NO_PROXY',
          'CODEX_HOME',
          'HOME',
          'PATH',
          'TERM',
        ].sort(),
      )
      assert.equal(env.HOME, directory)
      assert.equal(env.PATH, process.env.PATH)
    }
  },
)

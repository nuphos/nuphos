import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { listsProvider, loginStep, runOmpLogin } from '../image/omp-login.mjs'

const LOGIN = fileURLToPath(new URL('../image/omp-login.mjs', import.meta.url))
const MODELS = (provider) => JSON.stringify({ models: [{ provider, id: 'm1' }] })

async function* answers(...values) {
  yield* values
}

/** A sign-in with `omp` stood in by `run`, recording each call and every frame. */
async function login(values, { listed = 'deepseek', accountLogin } = {}) {
  const frames = []
  const calls = []
  const run = async (args, home, input) => {
    calls.push({ args, home, input })
    return args[0] === 'models' ? MODELS(listed) : ''
  }
  const result = runOmpLogin({
    lines: answers(...values),
    emit: (frame) => frames.push(frame),
    home: '/agent-home',
    run,
    accountLogin,
  })

  return { result, frames, calls }
}

test('an API key reaches the credential store on stdin and the sign-in ends once omp lists the provider', async () => {
  const { result, frames, calls } = await login(['deepseek', 'sk-secret'])

  await result
  assert.equal(frames[0].type, 'choose')
  assert.ok(frames[0].options.some((option) => option.value === 'deepseek'))
  assert.deepEqual(frames[1], { type: 'input', message: 'DeepSeek API key', secret: true })
  assert.deepEqual(calls[0].args, ['auth', 'import', '-'])
  assert.deepEqual(JSON.parse(calls[0].input), {
    version: 1,
    credentials: [{ provider: 'deepseek', credential: { type: 'api_key', key: 'sk-secret' } }],
  })
  assert.ok(calls.every(({ args }) => !args.join(' ').includes('sk-secret')))
  assert.deepEqual(calls[1].args, ['models', '--json'])
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
})

test('a key omp does not take for that provider fails the sign-in', async () => {
  const { result, frames } = await login(['deepseek', 'sk-secret'], { listed: 'anthropic' })

  await assert.rejects(result)
  assert.ok(!frames.some((frame) => frame.type === 'authenticated'))
})

test('an unknown choice or an empty key stores nothing', async () => {
  for (const values of [['not-a-provider'], ['deepseek', '  ']]) {
    const { result, calls } = await login(values)

    await assert.rejects(result)
    assert.deepEqual(calls, [])
  }
})

test(
  'a Claude account signs in to the anthropic provider with `omp login`',
  { skip: process.platform === 'win32' },
  async () => {
    const seen = []
    const { result, frames, calls } = await login(['anthropic-account'], {
      listed: 'anthropic',
      accountLogin: async (provider, home) => seen.push({ provider, home }),
    })

    await result
    assert.deepEqual(seen, [{ provider: 'anthropic', home: '/agent-home' }])
    assert.deepEqual(
      calls.map(({ args }) => args),
      [['models', '--json']],
    )
    assert.deepEqual(frames.at(-1), { type: 'authenticated' })
  },
)

test("omp login's page becomes a browser step, with the code to paste or to enter", () => {
  const url = 'https://claude.ai/oauth/authorize?client_id=x&code_challenge=y'

  assert.equal(loginStep(`Open this URL in your browser:\n${url}\nWaiting…\n`), null)
  assert.deepEqual(
    loginStep(
      `\u001b[1mOpen this URL in your browser:\u001b[0m\r\n${url}\r\nWaiting for you to finish in the browser…\r\nPaste the address from your browser (or the code it shows): `,
    ),
    { type: 'browser', url, paste: 'code' },
  )
  assert.deepEqual(
    loginStep(
      'Open this URL in your browser:\nhttps://github.com/login/device\nEnter code: 5D34-8033\n',
    ),
    {
      type: 'browser',
      url: 'https://github.com/login/device',
      instructions: 'Enter the code 5D34-8033',
    },
  )
})

test('omp models lists a provider only with one of its models', () => {
  assert.equal(listsProvider(MODELS('openai'), 'openai'), true)
  assert.equal(listsProvider(MODELS('openai'), 'openai-codex'), false)
  assert.equal(listsProvider('not json', 'openai'), false)
})

test(
  'the wrapper runs the CLI the computer names, in its own agent directory',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omp-login-'))
    try {
      const record = join(dir, 'calls.jsonl')
      const fake = join(dir, 'omp')
      writeFileSync(
        fake,
        `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs')
const input = process.argv[2] === 'auth' ? readFileSync(0, 'utf8') : ''
appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args: process.argv.slice(2), input, dir: process.env.PI_CODING_AGENT_DIR }) + '\\n')
if (process.argv[2] === 'models') process.stdout.write(${JSON.stringify(MODELS('xai'))})
`,
      )
      chmodSync(fake, 0o755)
      const child = spawn(process.execPath, [LOGIN], {
        env: {
          PATH: process.env.PATH,
          NUPHOS_AGENT_EXECUTABLE: fake,
          NUPHOS_AGENT_HOME: dir,
          PI_CODING_AGENT_DIR: '/somewhere/pi',
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      })
      let output = ''
      child.stdout.on('data', (chunk) => (output += chunk))
      child.stdin.end('xai\nxai-key\n')
      const code = await new Promise((resolve) => child.once('close', resolve))

      assert.equal(code, 0)
      assert.deepEqual(JSON.parse(output.trim().split('\n').at(-1)), { type: 'authenticated' })
      assert.ok(!output.includes('xai-key'))
      const calls = readFileSync(record, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))

      assert.deepEqual(
        calls.map(({ args }) => args),
        [
          ['auth', 'import', '-'],
          ['models', '--json'],
        ],
      )
      assert.equal(JSON.parse(calls[0].input).credentials[0].credential.key, 'xai-key')
      for (const call of calls) assert.equal(call.dir, join(dir, '.omp', 'agent'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

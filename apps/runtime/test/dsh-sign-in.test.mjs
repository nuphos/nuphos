import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'

import { FRAME } from '../image/dsh-sign-in.mjs'

const plugin = new URL('../image/dsh-sign-in.mjs', import.meta.url).href

/** The frames the plugin writes on stdout for a `deepseekAccount` whose watch yields `wrap(state)`. */
async function signIn(wrap) {
  const script = `
    const { apply } = await import(${JSON.stringify(plugin)})
    const wrap = ${wrap}
    const attempt = (phase) => ({ attempt: { id: 'a', phase, authorizeUrl: 'https://example.test/authorize' } })
    apply({ deepseekAccount: {
      startSignIn: async () => attempt('initializing'),
      async *watch() {
        yield wrap(attempt('waiting-browser'))
        yield wrap(attempt('succeeded'))
      },
    } })
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, NUPHOS_DSH_SIGN_IN: 'account' },
    stdio: ['pipe', 'pipe', 'inherit'],
    timeout: 10_000,
  })
  let out = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  await once(child, 'close')
  return out
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line.slice(FRAME.length)))
}

for (const [shape, wrap] of [
  ['the bare state (DSH 0.2.2-rc.1)', '(state) => state'],
  ['a wrapped update (DSH 0.2.2-rc.2 and later)', "(state) => ({ type: 'snapshot', state })"],
]) {
  test(`the account sign-in reads ${shape}`, async () => {
    assert.deepEqual(await signIn(wrap), [
      { type: 'browser', url: 'https://example.test/authorize' },
      { type: 'done', phase: 'succeeded' },
    ])
  })
}

test('DSH exits once dsh-login.mjs closes its stdin', async () => {
  const script = `
    const { apply } = await import(${JSON.stringify(plugin)})
    // A sign-in still waiting for the browser, with its callback server listening.
    setInterval(() => {}, 1000)
    apply({ deepseekAccount: { startSignIn: () => new Promise(() => {}) } })
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, NUPHOS_DSH_SIGN_IN: 'account' },
    stdio: ['pipe', 'ignore', 'inherit'],
    timeout: 10_000,
  })
  child.stdin.end()
  const [code] = await once(child, 'close')
  assert.equal(code, 0)
})

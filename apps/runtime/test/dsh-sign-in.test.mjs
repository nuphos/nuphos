import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'

const plugin = new URL('../image/dsh-sign-in.mjs', import.meta.url).href

/** The frames the plugin writes on fd 3 for a `deepseekAccount` whose watch yields `wrap(state)`. */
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
    stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
    timeout: 10_000,
  })
  let out = ''
  child.stdio[3].on('data', (chunk) => (out += chunk))
  await once(child, 'close')
  return out
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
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

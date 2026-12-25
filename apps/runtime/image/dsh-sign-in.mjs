// A DeepSeek Harness plugin, loaded only by dsh-login.mjs through a `--patch` overlay
// on the `acp` profile. DSH's own services do the work: `credentials` stores an API key
// (DeepSeek's or OpenCode Go's) and `deepseekAccount` runs the browser sign-in (PKCE,
// code exchange, grant storage).
// Frames go to dsh-login.mjs on stdout, each on a line starting with FRAME, and never carry
// a credential; the API key arrives on stdin. Not on an fd of their own: npm's `dsh.cmd` on
// Windows runs DSH through cmd.exe, which hands it stdin, stdout and stderr only.
import { createInterface } from 'node:readline'

/** Marks a frame among whatever else DSH prints. */
export const FRAME = 'nuphos-sign-in-frame:'

export const name = 'nuphos-sign-in'
export const inject = ['credentials', 'deepseekAccount']

const TERMINAL = new Set(['succeeded', 'cancelled', 'expired', 'failed'])
// The credential each API-key sign-in stores; dsh-login.mjs's profile patch refers to it.
const KEYS = { 'api-key': 'DEEPSEEK_API_KEY', 'opencode-go': 'OPENCODE_API_KEY' }

export function apply(ctx) {
  const send = (frame) => process.stdout.write(`${FRAME}${JSON.stringify(frame)}\n`)
  const method = process.env.NUPHOS_DSH_SIGN_IN
  const run = method === 'account' ? () => account(ctx, send) : () => apiKey(ctx, KEYS[method])
  run().then(
    () => send({ type: 'done', phase: 'succeeded' }),
    (error) => send({ type: 'done', phase: error?.phase ?? 'failed' }),
  )
  // dsh-login.mjs gone, DSH goes too. On Windows its kill reaches only the cmd.exe around
  // DSH, so the closed stdin is what tells DSH.
  process.stdin.once('end', () => process.exit()).resume()
}

async function apiKey(ctx, name) {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const { value } = await lines.next()
  const key = value?.trim()
  if (!key) throw new Error('No API key')
  await ctx.credentials.set(name, key)
}

async function account(ctx, send) {
  const service = ctx.deepseekAccount
  const view = await service.startSignIn(
    {
      version: process.env.NUPHOS_DSH_VERSION ?? '0.0.0',
      locale: 'en',
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    },
    `http://127.0.0.1:${process.env.NUPHOS_DSH_SIGN_IN_PORT}`,
    'web',
  )
  const id = view.attempt?.id
  let shown = false
  const signal = new AbortController()
  try {
    for await (const update of service.watch(signal.signal)) {
      // DSH 0.2.2-rc.2 and later wrap the state as `{ type, state }`; earlier ones yield it bare.
      const { attempt } = update.state ?? update
      if (!attempt || attempt.id !== id) continue
      if (!shown && attempt.authorizeUrl) {
        shown = true
        send({ type: 'browser', url: attempt.authorizeUrl })
      }
      if (TERMINAL.has(attempt.phase)) {
        if (attempt.phase === 'succeeded') return
        throw Object.assign(new Error('Sign-in did not complete'), { phase: attempt.phase })
      }
    }
  } finally {
    signal.abort()
  }
}

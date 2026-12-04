// Runs one local_cua call on real Windows the way the device tunnel does: through the stream
// localToolStreams serves, on the Cua Driver prepare.mjs stages into the bundle (#5269).
// Usage: node windows-cua-call.ts <bundle dir> <tool> [JSON arguments]
import { localToolStreams } from '../electron/main/local-runtime/cua-stream.ts'

const [bundle, tool, input] = process.argv.slice(2)

if (!bundle || !tool) throw new Error('usage: windows-cua-call.ts <bundle dir> <tool> [arguments]')
const stream = localToolStreams(bundle, undefined, 'win32').connectCua?.()

if (!stream) throw new Error('Computer Use is not served on win32')
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const result = new Promise<{ isError?: boolean; content: { type: string; text?: string }[] }>(
  (resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${tool} did not answer in 120s`)), 120_000)

    stream.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        t: string
        id?: string
        result?: { isError?: boolean; content: { type: string; text?: string }[] }
      }

      // An approval the driver asks for: a turn the user drives answers it with a card.
      if (message.t === 'elicit' && message.id)
        stream.send(JSON.stringify({ t: 'elicit-reply', id: message.id, accept: true }))
      if (message.t !== 'result' || !message.result) return
      clearTimeout(timer)
      resolve(message.result)
    })
  },
)

await tick()
stream.send(
  JSON.stringify({
    t: 'call',
    session: 'windows-e2e',
    turn: '1',
    tool,
    arguments: input ? (JSON.parse(input) as Record<string, unknown>) : {},
  }),
)
const answer = await result
const text = answer.content
  .map((part) => (part.type === 'text' ? (part.text ?? '') : `[${part.type}]`))
  .join('\n')

console.log(`${tool}: ${text.slice(0, 2000)}`)
// The answer is the whole run: leave, rather than wait out the driver the host keeps warm for a
// next call that only Desktop makes.
process.exit(answer.isError ? 1 : 0)

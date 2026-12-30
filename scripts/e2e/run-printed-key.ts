// A key an agent's tool prints is redacted in the live stream, in the stored transcript (#4750)
// and in the state of a shell still running, on a real backend and OpenAB runtime. The keys and
// session token are fictional.
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { client, must } from './binding-access-scenarios.ts'
import {
  GLUED_ENVELOPE,
  PRINTED_COLOR_KEY,
  PRINTED_LINE_KEY,
  PRINTED_NAMED_KEY,
  PRINTED_PREFIXED_KEY,
  PRINTED_SECRET,
  PRINTED_SESSION,
  PRINTED_URL_KEY,
  STREAMED_KEY,
  STREAMED_SKILLS_TOKEN,
} from './fixture-commands.mjs'
import { SHELL_KEY } from './fixture-shell-key.mjs'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const { MongoClient } = (await import(
  resolve(import.meta.dirname, '../../apps/backend/node_modules/mongodb')
)) as typeof import('mongodb')
let failed = false

const check = (label: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failed = true
}
const PRINTED = [
  PRINTED_SECRET,
  PRINTED_SESSION,
  PRINTED_COLOR_KEY,
  PRINTED_NAMED_KEY,
  PRINTED_LINE_KEY,
  PRINTED_URL_KEY,
  PRINTED_PREFIXED_KEY,
]
const leaks = (text: string) => PRINTED.some((key) => text.includes(key))
// The three calls that hold nothing but one token right after an escape, as JSON carries them. Their
// commands carry the same text, since the transcript keeps no output.
const ESCAPED = [
  String.raw`key:\n[REDACTED:github-token]\nkey end`,
  'https://example.com/?next=a%3D[REDACTED:github-token]%26b',
  String.raw`token:\n[redacted]\ntoken end`,
]
const escapedRedacted = (text: string) => ESCAPED.every((output) => text.includes(output))
// What follows each sealed run the agent streamed a token glued to (#7150).
const afterGlued = (text: string) => text.split(GLUED_ENVELOPE).slice(1)
// The text a live chat stream carries, its deltas joined.
const streamedText = (stream: string, type = 'text-delta') =>
  stream
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice('data: '.length)) as { type?: string; delta?: unknown })
    .map((event) => (event.type === type && typeof event.delta === 'string' ? event.delta : ''))
    .join('')

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()
  const as = client(stack.apiUrl, stack.token)
  const mongo = await new MongoClient(stack.mongoUri).connect()
  const messages = mongo.db('nuphos_e2e').collection('agent_messages')
  const id = randomUUID()
  const stored = async () => JSON.stringify(await messages.find({ sessionId: id }).toArray())

  const live = await as('POST', '/agent/chat', {
    id,
    teamId: stack.teamId,
    messages: [
      {
        id: randomUUID(),
        role: 'user',
        parts: [{ type: 'text', text: 'Show the file E2E_PRINTED_KEY E2E_DELIVERY:printed-key' }],
      },
    ],
  })

  must(live.status === 200, `chat to start, got ${live.status}`)
  await until('the turn to be stored', async () =>
    (await stored()).includes('ACK E2E_DELIVERY:printed-key'),
  )
  const transcript = await stored()

  check('the live stream carried the tool call', live.text.includes('cat ~/.aws/credentials'))
  check('the live stream shows the keys redacted', live.text.includes('[REDACTED:aws-secret]'))
  check('the live stream never carries the keys', !leaks(live.text))
  check('the stored transcript holds the tool call', transcript.includes('cat ~/.aws/credentials'))
  check('the stored transcript never carries the keys', !leaks(transcript))
  for (const [name, text] of Object.entries({ 'live stream': live.text, transcript }))
    for (const [what, shown] of Object.entries({
      'a key with a longer prefix': 'prefixed key [REDACTED:openrouter] end',
      'a key in color': String.raw`color \u001b[32m[REDACTED:github-token]\u001b[0m end`,
      'a key with an underscore after it': 'name [REDACTED:github-token]_old end',
    }))
      check(`the ${name} redacts ${what}`, text.includes(shown))
  check('the live stream redacts a token right after an escape', escapedRedacted(live.text))
  check('the stored transcript redacts it too', escapedRedacted(transcript))
  const streamed = afterGlued(streamedText(live.text))
  const kept = afterGlued(transcript)

  check(
    'the live stream redacts a token glued to sealed text, wherever it was split',
    streamed.length === 3 && streamed.every((rest) => rest.startsWith('[redacted] glued')),
  )
  check(
    'the stored transcript redacts a glued token too',
    kept.length > 0 && kept.every((rest) => rest.startsWith('[redacted] glued')),
  )
  // Its signature, which a cut-off token would leave behind.
  const signature = STREAMED_SKILLS_TOKEN.slice(-20)

  // Every 16 characters in a row of the token, with the word before it.
  const sent = `skills ${STREAMED_SKILLS_TOKEN}`
  const runs = Array.from({ length: sent.length - 15 }, (_, at) => sent.slice(at, at + 16))

  for (const [name, text] of Object.entries({
    'live stream': streamedText(live.text),
    'stored transcript': transcript,
  })) {
    // An update between two pieces may give the token more than one marker.
    const redacted =
      text.match(/skills (?:\[redacted\])+, end/g)?.length === 2 &&
      !text.includes(signature) &&
      !runs.some((run) => text.includes(run))

    check(`the ${name} redacts a skills token sent in small pieces`, redacted)
    if (!redacted) {
      const from = text.lastIndexOf(' glued')

      // Only the made-up lines, up to the one after them.
      console.log(`received: ${JSON.stringify(text.slice(from, text.indexOf('said ', from)))}`)
    }
  }
  for (const [name, text] of Object.entries({
    reply: streamedText(live.text),
    thoughts: streamedText(live.text, 'reasoning-delta'),
  })) {
    const redacted =
      text.includes('said [REDACTED:github-token], end') && !text.includes(STREAMED_KEY.slice(-8))

    check(`a key the agent sends in small pieces is redacted in its live ${name}`, redacted)
    // Only the made-up line.
    if (!redacted)
      console.log(`received: ${JSON.stringify(text.slice(text.lastIndexOf('\nsaid')))}`)
  }
  const printed = streamedText(live.text, 'tool-output-delta')

  check(
    'live command output sent in small pieces is redacted in each form a runtime appends it',
    printed.split('live [redacted] and [REDACTED:github-token], end').length === 4 &&
      !printed.includes(signature) &&
      !printed.includes(STREAMED_KEY.slice(-8)),
  )
  check('the stored transcript never carries that key', !transcript.includes(STREAMED_KEY))

  // While a shell runs, the list and the open chat show its command.
  const shellId = randomUUID()
  const running = as('POST', '/agent/chat', {
    id: shellId,
    teamId: stack.teamId,
    messages: [
      {
        id: randomUUID(),
        role: 'user',
        parts: [{ type: 'text', text: 'Watch it E2E_SHELL_KEY E2E_HOLD E2E_DELIVERY:shell-key' }],
      },
    ],
  })

  type Shown = { sessionId?: string; runtimeState?: { tools?: unknown } }

  const shell = async (path: string) => {
    const body = (await as('GET', `${path}?teamId=${stack.teamId}`)).body as Shown & {
      conversations?: Shown[]
    }
    const shown = body.conversations?.find((row) => row.sessionId === shellId) ?? body

    return JSON.stringify(shown.runtimeState?.tools ?? [])
  }
  let list = ''

  await until('the running shell in the list', async () => {
    list = await shell('/agent/conversations')

    return list.includes('watch-deploy')
  })
  for (const [name, text] of Object.entries({
    list,
    'open chat': await shell(`/agent/conversations/${shellId}`),
  }))
    check(
      `the ${name} shows a running shell with its key redacted`,
      text.includes('watch-deploy --token [REDACTED:github-token]') && !text.includes(SHELL_KEY),
    )
  await as('POST', `/agent/conversations/${shellId}/cancel-runtime?teamId=${stack.teamId}`, {
    teamId: stack.teamId,
  })
  const shellLive = (await running).text

  check(
    'its live stream shows the running shell output with its key redacted',
    streamedText(shellLive, 'tool-output-delta').includes(
      'signed in with\n[REDACTED:github-token]\nwatching',
    ),
  )
  check('its live stream never carries the key', !shellLive.includes(SHELL_KEY))
  await mongo.close()
} catch (error) {
  console.error(error)
  failed = true
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)

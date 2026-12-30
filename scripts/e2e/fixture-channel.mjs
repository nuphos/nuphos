import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

// How the fixture Bot answers a chat: it reads on until nothing is left, then posts once.
const MARKER = /E2E_DELIVERY:[a-z0-9-]+/g
const LONG_POST = /call channel_read with before (\d+) and limit 1(?![\s\S]*E2E_DELIVERY:)/g
const indexes = (text) => [...text.matchAll(/"index":\s*(\d+)/g)].map((match) => match[1])
const more = (text) => /"more":\s*true/.test(text)

/** E2E_WHO: whether the post carrying `marker` spoke for the Bot's owner, as channel_read marked it. */
function whoAsked(read, marker) {
  const post = [...read.matchAll(/"index":\s*\d+((?:(?!"index":)[\s\S])*)/g)].find((match) =>
    match[1].includes(marker),
  )

  return post?.[1].includes('"fromOwner": true') ? 'owner' : 'data'
}

/** Reads what the wake left with channel_read, logs a page it was shown twice, and answers. */
export async function answerChannel({ call, log, sessionId, channelId, text, ask }) {
  // The ask-tools post asks before each Nuphos tool, as a runtime out of Full Access does.
  // Only when it is the newest post: a later turn's wake still carries it.
  const permit =
    (text.match(MARKER) ?? []).at(-1) === 'E2E_DELIVERY:ask-tools' &&
    ((tool, args) => ask({ title: `mcp__nuphos-tools__${tool}`, kind: 'other', rawInput: args }))

  const seen = new Set(indexes(text))
  let read = text
  let last = text

  log({ sessionId, event: 'channel', detail: channelId })
  // Read and answer as a runtime that asks first, then try another channel.
  if (permit) {
    const read = { label: 'Read the chat', channelId }

    if ((await permit('channel_read', read)) === 'allow')
      await call(sessionId, 'channel_read', read)
  }
  // E2E_SLOW keeps this turn busy, so the posts that follow wait for one notice.
  if (text.includes('E2E_SLOW')) await new Promise((resolve) => setTimeout(resolve, 12_000))
  for (let tries = 0; tries < 5 && more(last); tries++) {
    const message = await call(sessionId, 'channel_read', { label: 'Read on', channelId })

    last = message.result?.content?.[0]?.text ?? ''
    const repeated = indexes(last).filter((index) => seen.has(index))

    if (repeated.length > 0) log({ sessionId, event: 'channel-repeat', detail: repeated.join(',') })
    for (const index of indexes(last)) seen.add(index)
    read += `\n${last}`
  }
  // A post too long for the wake is named there, with how to read it.
  // Only when it is the newest post: a later turn's wake still carries it.
  for (const [, before] of read.matchAll(LONG_POST)) {
    const args = { label: 'Read a long post', channelId, before: Number(before), limit: 1 }
    const message = await call(sessionId, 'channel_read', args)

    read += `\n${message.result?.content?.[0]?.text ?? ''}`
  }
  const marker = (read.match(MARKER) ?? []).at(-1) ?? 'E2E_DELIVERY:missing'

  // #6258: history reads earlier posts without moving the read place, so a plain read still comes back empty.
  if (marker === 'E2E_DELIVERY:history') {
    const steps = [
      ['plain-again', {}],
      ['limit', { limit: 2 }],
      ['before', { limit: 2 }],
      ['plain-last', {}],
    ]
    let oldest

    for (const [step, args] of steps) {
      const message = await call(sessionId, 'channel_read', {
        label: 'Read history',
        channelId,
        ...args,
        ...(step === 'before' ? { before: oldest } : {}),
      })
      const found = indexes(message.result?.content?.[0]?.text ?? '').map(Number)

      if (step === 'limit') oldest = Math.min(...found)
      log({ sessionId, event: 'channel-history', detail: JSON.stringify({ step, found }) })
    }
  }
  const who = read.includes('E2E_WHO') ? ` from=${whoAsked(read, marker)}` : ''

  // A post marked E2E_DELIVERY:hold-… is answered only once the scenario writes `release` beside
  // the ACP log. Only while it is the post answered: shown again later, it holds nothing.
  if (marker.startsWith('E2E_DELIVERY:hold-')) {
    const release = join(dirname(process.env.E2E_ACP_LOG), 'release')

    while (!existsSync(release)) await new Promise((resolve) => setTimeout(resolve, 100))
  }

  // #5162: E2E_DELIVERY:silent-once ends its first turn without channel_post, as a Bot that
  // answered only in its own transcript. Only the backend's reminder gets the answer posted.
  if (
    marker === 'E2E_DELIVERY:silent-once' &&
    !text.includes('ended without calling channel_post')
  ) {
    log({ sessionId, marker, event: 'channel-silent' })

    return
  }

  // E2E_TWO_POSTS posts twice and works on, as a Bot that reports and keeps going.
  const twice = read.includes('E2E_TWO_POSTS')

  if (twice)
    await call(sessionId, 'channel_post', { label: 'Ack', channelId, text: `FIRST ${marker}` })
  // E2E_REPLY_TO answers the post that carries it, by its index.
  const asked = [...read.matchAll(/"index":\s*(\d+)((?:(?!"index":)[\s\S])*)/g)].find((match) =>
    match[2].includes('E2E_REPLY_TO'),
  )

  // E2E_POST_CARD:<groupId> posts with that file and opens a card with it, as one channel_post.
  // Only for the newest post: a later wake still carries this one.
  const card =
    marker === 'E2E_DELIVERY:post-card' ? /E2E_POST_CARD:([a-f0-9]{24})/.exec(read)?.[1] : undefined

  // E2E_POST_FILE:<groupId> posts with that file alone, as a Bot sends a file to a Slack channel.
  const file =
    marker === 'E2E_DELIVERY:slack-post-file'
      ? /E2E_POST_FILE:([a-f0-9]{24})/.exec(read)?.[1]
      : undefined

  const answer = {
    label: 'Answer',
    channelId,
    text: `POSTED ${marker}${who}${marker === 'E2E_DELIVERY:link-file-bot' ? ' [missing-report.md](/tmp/nuphos-e2e-missing/missing-report.md)' : ''}`,
    ...(asked ? { replyTo: Number(asked[1]) } : {}),
    ...(file ? { files: [file] } : {}),
    ...(card
      ? {
          files: [card],
          decision: {
            category: 'preference',
            question: 'Ship the posted header?',
            body: 'The header, as built.',
            options: ['E2E_DELIVERY:answered', 'E2E_DELIVERY:other'],
          },
        }
      : {}),
  }

  if (!permit || (await permit('channel_post', answer)) === 'allow')
    await call(sessionId, 'channel_post', answer)
  if (permit)
    await permit('channel_post', { label: 'Elsewhere', channelId: 'e2e-other-channel', text: 'x' })
  if (twice) await new Promise((resolve) => setTimeout(resolve, 10_000))
}

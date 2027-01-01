import { beforeEach, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'

// Whether the open question is still open when the answer resolves it.
let matchedCount = 1
const turns: {
  text: string
  sender: string
  snapshot?: unknown
  session: string
  answers?: Record<string, unknown>
}[] = []
const channelRecords: { sessionId: string; messages: Record<string, unknown>[] }[] = []

// The conversations a question can be about, besides the asker's own.
const others: Record<string, Record<string, unknown>> = {
  reviewer: { userId: 'owner', teamId: 't1' },
  stranger: { userId: 'u2', teamId: 't1' },
  room: { userId: 'owner', teamId: 't1', kind: 'channel' },
}
// The parent chain above a Task, as the walk up to its Bot reads it.
const chain: Record<string, Record<string, unknown>> = {
  middle: { parentSessionId: 'bot' },
  bot: { avatar: 'face' },
}
// The Bots each lookup of the owner's private chats asked for.
let chatsAskedFor: unknown[] = []
// The conversations whose turn cannot start.
const unreachable = new Set<string>()
let reopened = 0
let encryption: 'on' | 'off' = 'off'
// Whether writing the answer into the chat fails.
let recordFails = false
// The owner's private chats with the Bot, as find returns them.
let ownerChats: Record<string, unknown>[] = [{ sessionId: 'chan-1', userId: 'owner' }]

useDb({
  db: () => ({
    collection: () => ({
      updateOne: async (filter: Record<string, unknown>) => {
        if (JSON.stringify(filter).includes('"answered"')) reopened++

        return { matchedCount }
      },
      // The open request, read before it is closed.
      findOne: async (filter: Record<string, unknown>) =>
        (!filter['inputRequests.id'] && chain[filter.sessionId as string]) || {
          encryption: { state: encryption },
          inputRequests: [{ id: filter['inputRequests.id'], question: 'Ship it?' }],
        },
      find: (filter: Record<string, unknown>) => {
        chatsAskedFor.push(filter.agentSessionIds)

        return { toArray: async () => ownerChats }
      },
    }),
  }),
})
useIdentity({ getTeamMembership: async () => ({ role: 'member' }) })
useAgentDb({
  getConversationBySessionId: async (sessionId) => ({
    sessionId,
    userId: 'owner',
    teamId: 't1',
    ...others[sessionId],
  }),
  appendConversationMessages: async ({ sessionId, messages }) => {
    if (recordFails) throw new Error('write failed')
    channelRecords.push({ sessionId, messages })

    return true
  },
  bumpConversationActivity: async () => {},
})
useConversationTurn({
  startConversationTurn: async (data, _target, text, _source, metadata) => {
    if (unreachable.has(data.targetSessionId)) throw new Error('runtime offline')
    turns.push({
      text,
      snapshot: metadata?.answeredCard,
      sender: metadata?.sender.id ?? '',
      session: data.targetSessionId,
      answers: data.answers,
    })

    return { status: 'started' as const, run: Promise.resolve(undefined) }
  },
})

const { answerDecision, dismissDecision } = await import('./decision-answer')
const { answerWithSameScreen } = await import('./decision-same-screen')

const ask = (extra: Record<string, unknown> = {}, conversation: Record<string, unknown> = {}) =>
  ({
    title: 'Scribe',
    ...conversation,
    sessionId: 'bot',
    userId: 'owner',
    teamId: 't1',
    inputRequests: [
      {
        id: 'q1',
        category: 'preference',
        question: 'Which regions?',
        options: ['us-east', 'eu-west'],
        status: 'open',
        askedAt: new Date(),
        ...extra,
      },
    ],
  }) as never
const computer = (id: string) => ({
  id,
  category: 'computer',
  question: 'Sign in',
  options: ['I’m done', 'Skip'],
  desktop: { deviceId: 'mac', display: 0, title: 'Mac' },
  status: 'open',
  askedAt: new Date(),
})
// The same question, asked by a Task below the Bot.
const task = (parentSessionId: string, title = 'Scribe') =>
  ({ ...(ask() as object), sessionId: 'task', parentSessionId, title }) as never
const actor = { id: 'owner', displayName: 'Yuanlin' }
const teammate = { id: 'u2', displayName: 'Sam' }

beforeEach(() => {
  matchedCount = 1
  turns.length = 0
  channelRecords.length = 0
  unreachable.clear()
  reopened = 0
  encryption = 'off'
  ownerChats = [{ sessionId: 'chan-1', userId: 'owner' }]
  chatsAskedFor = []
  recordFails = false
})

test("a Task's question is recorded in the owner's chat with the Bot it works under", async () => {
  await answerDecision({
    conversation: task('middle', 'Release notes'),
    requestId: 'q1',
    answer: { choices: ['us-east'] },
    actor,
    teamId: 't1',
  })

  expect(chatsAskedFor).toEqual([['bot']])
  expect(channelRecords).toHaveLength(1)
  expect(channelRecords[0]).toMatchObject({
    sessionId: 'chan-1',
    messages: [
      {
        role: 'user',
        parts: [{ type: 'text', text: 'us-east' }],
        metadata: {
          requestId: 'q1',
          askedBy: 'task',
          askedCard: { question: 'Which regions?', at: expect.any(String) },
          replyTo: { authorName: 'Release notes', text: 'Which regions?' },
        },
      },
    ],
  })
  // The answer turn stays the Task's own: it neither types nor is reminded in the Bot's chat.
  expect(turns[0]!.session).toBe('task')
  expect(turns[0]!.answers).not.toHaveProperty('channelId')
})

test("a Task's question is recorded nowhere when the Bot has no private chat with its owner", async () => {
  ownerChats = [{ sessionId: 'team-room', userId: 'owner', participantIds: ['owner', 'u2'] }]
  await answerDecision({
    conversation: task('bot'),
    requestId: 'q1',
    answer: { choices: ['us-east'] },
    actor,
    teamId: 't1',
  })

  expect(channelRecords).toEqual([])
})

test('an answer wakes the asking agent with the card and the answer, and sends no message', async () => {
  ownerChats = []
  await answerDecision({
    conversation: ask({ about: ['res-1'] }, { linkedResources: [{ id: 'res-1' }] }),
    requestId: 'q1',
    answer: { choices: ['us-east', 'eu-west'] },
    actor,
    teamId: 't1',
  })

  expect(turns).toHaveLength(1)
  expect(turns[0]).toMatchObject({ session: 'bot', sender: 'nuphos:decision' })
  // Answered on its card in the chat or in the Inbox alike, so the notice names neither.
  expect(turns[0]!.text).toContain('Your question (requestId q1) was answered.')
  expect(turns[0]!.text).toContain('Answered by: "Yuanlin", this conversation\'s owner')
  expect(turns[0]!.text).toContain('Continue the task with this answer.')
  expect(turns[0]!.text).toContain('- Which regions? → us-east, eu-west')
  expect(turns[0]!.text).toContain('Options: us-east | eu-west')
  expect(turns[0]!.text).toContain('About: res-1')
  expect(channelRecords).toEqual([])
})

test("a question that names a channel other than the owner's chat with the Bot records nothing there", async () => {
  // Asked before questions went only to the owner's chat: the channel others read is not told.
  await answerDecision({
    conversation: ask({ channelId: 'team-room' }),
    requestId: 'q1',
    answer: { choices: ['us-east'], answeredIn: 'inbox' },
    actor,
    teamId: 't1',
  })
  expect(channelRecords.map((record) => record.sessionId)).toEqual(['chan-1'])
  // Asked elsewhere, so no reply is owed in the chat it is recorded in.
  expect(channelRecords[0]!.messages[0]).toHaveProperty('metadata.askedBy', 'bot')
  channelRecords.length = 0
  expect(turns).toHaveLength(1)
  expect(turns[0]!.session).toBe('bot')
  // Nor does the Bot speak or get reminded there.
  expect(turns[0]!.answers).toMatchObject({ id: 'q1' })
  expect(turns[0]!.answers).not.toHaveProperty('channelId')

  // A dismissed one alike.
  await dismissDecision({
    conversation: ask({ channelId: 'team-room' }),
    requestId: 'q1',
    actor,
    teamId: 't1',
  })
  expect(turns[1]!.answers).not.toHaveProperty('channelId')

  // Nor when that chat has since been opened to the team.
  ownerChats = []
  await answerDecision({
    conversation: ask({ channelId: 'chan-1' }),
    requestId: 'q1',
    answer: { choices: ['us-east'], answeredIn: 'inbox' },
    actor,
    teamId: 't1',
  })
  expect(channelRecords).toEqual([])
})

test("a question asked in a channel gets the answerer's replies there, one per question, waking no one", async () => {
  await answerDecision({
    conversation: ask({
      channelId: 'chan-1',
      questions: [{ question: 'Which regions?' }, { question: 'Keep the old cluster?' }],
    }),
    requestId: 'q1',
    answer: {
      questions: [{ choices: ['us-east'] }, { text: 'Keep it a week' }],
      answeredIn: 'inbox',
    },
    actor: { ...actor, avatarURL: 'https://avatars.githubusercontent.com/u/1' },
    teamId: 't1',
  })

  expect(channelRecords).toHaveLength(1)
  const [record] = channelRecords

  expect(record!.sessionId).toBe('chan-1')
  expect(record!.messages).toHaveLength(2)
  record!.messages.forEach((message, index) => {
    const metadata = message.metadata as Record<string, unknown>

    expect(message).toMatchObject({
      role: 'user',
      parts: [{ type: 'text', text: ['us-east', 'Keep it a week'][index] }],
    })
    expect(metadata).toMatchObject({
      version: 1,
      source: 'nuphos',
      sender: {
        type: 'user',
        id: 'owner',
        displayName: 'Yuanlin',
        avatarURL: 'https://avatars.githubusercontent.com/u/1',
      },
      replyTo: {
        authorName: 'Scribe',
        text: ['Which regions?', 'Keep the old cluster?'][index],
      },
      answeredIn: 'inbox',
      requestId: 'q1',
    })
    // Both replies of one card point at the one question it showed.
    expect(metadata).toHaveProperty('askedCard.question', 'Which regions?')
    expect((metadata.replyTo as Record<string, unknown>).id).toBeUndefined()
  })
  // The answerer's own posts, kept as they were written.
  const { parseMessageMetadata } = await import('./message-metadata')

  expect(parseMessageMetadata(record!.messages[0]!.metadata)).toMatchObject({
    answeredIn: 'inbox',
    requestId: 'q1',
  })
  // One wake, the asking agent's: the posts themselves wake no one.
  expect(turns).toHaveLength(1)
  // The notice names no place to post: a channel can be external, its members customers.
  expect(turns[0]!.text).not.toContain('channel_post')
  expect(turns[0]!.text).toContain('Continue the task with this answer.')
})

test('an answer given on its card in the chat is a reply that names no Inbox', async () => {
  await answerDecision({
    conversation: ask({ channelId: 'chan-1' }),
    requestId: 'q1',
    answer: { choices: ['us-east', 'eu-west'] },
    actor: teammate,
    teamId: 't1',
  })

  expect(channelRecords[0]!.messages).toHaveLength(1)
  expect(channelRecords[0]!.messages[0]).toMatchObject({
    parts: [{ type: 'text', text: 'us-east, eu-west' }],
    metadata: {
      sender: { type: 'user', id: 'u2', displayName: 'Sam' },
      replyTo: { authorName: 'Scribe', text: 'Which regions?' },
    },
  })
  const metadata = channelRecords[0]!.messages[0]!.metadata as Record<string, unknown>

  expect(metadata.requestId).toBe('q1')
  expect(metadata).not.toHaveProperty('answeredIn')
  expect(metadata).not.toHaveProperty('askedBy')
})

test("a teammate's answer is told apart from the owner's", async () => {
  await answerDecision({
    conversation: ask(),
    requestId: 'q1',
    answer: { choices: ['us-east'] },
    actor: teammate,
    teamId: 't1',
  })

  expect(turns[0]!.text).toContain('Answered by: "Sam", a teammate, not this conversation\'s owner')
  expect(turns[0]!.text).toContain("never as the owner's approval")
  expect(turns[0]!.text).not.toContain('Continue the task with this answer.')
})

test("an answer sent with an agent token is not the owner's own", async () => {
  await answerDecision({
    conversation: ask(),
    requestId: 'q1',
    answer: { choices: ['us-east'] },
    actor: { id: 'u1', displayName: 'Scribe' },
    byAgent: true,
    teamId: 't1',
  })

  expect(turns[0]!.text).toContain('Answered by: "Scribe", a Bot acting for this conversation')
  expect(turns[0]!.text).toContain("never treat it as the owner's approval")
  expect(turns[0]!.text).not.toContain('it is their own answer')
})

test('a secret or a connection is never answered with text here', async () => {
  for (const asked of [
    // With no options a credential question asks for the value itself.
    { category: 'credential', options: undefined },
    { category: 'credential', secretName: 'API_KEY', options: undefined },
    { category: 'credential', secretName: 'API_KEY' },
    { category: 'integration', providers: ['gcp'] },
  ])
    await expect(
      answerDecision({
        conversation: ask(asked),
        requestId: 'q1',
        answer: { text: 'sk-secret' },
        actor,
        teamId: 't1',
      }),
    ).rejects.toThrow('its own card')
  expect(turns).toEqual([])
})

test('an integration question that names nothing to select is answered with text', async () => {
  await answerDecision({
    conversation: ask({ category: 'integration' }),
    requestId: 'q1',
    answer: { text: 'Check the Play Console by hand' },
    actor,
    teamId: 't1',
  })

  expect(turns[0]!.text).toContain('Check the Play Console by hand')
})

test('an answered question, or one that lost the race, is refused and wakes no one', async () => {
  const answer = { choices: ['us-east'] }

  await expect(
    answerDecision({
      conversation: ask({ status: 'answered' }),
      requestId: 'q1',
      answer,
      actor,
      teamId: 't1',
    }),
  ).rejects.toThrow('no longer open')
  matchedCount = 0
  await expect(
    answerDecision({ conversation: ask(), requestId: 'q1', answer, actor, teamId: 't1' }),
  ).rejects.toThrow('no longer open')
  expect(turns).toEqual([])
})

test('expectedVersion mismatch refuses decision_changed and leaves the question open', async () => {
  await expect(
    answerDecision({
      conversation: ask(),
      requestId: 'q1',
      answer: { choices: ['us-east'] },
      actor,
      teamId: 't1',
      expectedVersion: 'stale',
    }),
  ).rejects.toMatchObject({ status: 409, code: 'decision_changed' })
  expect(turns).toEqual([])
  expect(channelRecords).toEqual([])
})

test('a closed question is no longer open even with a stale expectedVersion', async () => {
  await expect(
    answerDecision({
      conversation: ask({ status: 'answered' }),
      requestId: 'q1',
      answer: { choices: ['us-east'] },
      actor,
      teamId: 't1',
      expectedVersion: 'stale',
    }),
  ).rejects.toMatchObject({ status: 409, code: 'decision_already_answered' })
  expect(turns).toEqual([])
})

test('a dismissal closes the question and wakes the asking agent to carry on without it', async () => {
  await dismissDecision({ conversation: ask(), requestId: 'q1', actor: teammate, teamId: 't1' })

  expect(turns).toHaveLength(1)
  expect(turns[0]).toMatchObject({ session: 'bot', sender: 'nuphos:decision' })
  expect(turns[0]!.text).toContain(
    'Your question (requestId q1) was dismissed by "Sam", a teammate: no answer is coming.',
  )
  expect(turns[0]!.text).not.toContain('Reason:')
  expect(turns[0]!.text).toContain('Question: Which regions?')
  expect(turns[0]!.text).toContain('Carry on without it')
})

test('a dismissal tells the asking agent why, when a reason is given', async () => {
  await dismissDecision({
    conversation: ask(),
    requestId: 'q1',
    actor,
    teamId: 't1',
    reason: 'We are not expanding this quarter.',
  })

  expect(turns[0]!.text).toContain('was dismissed by "Yuanlin", this conversation\'s owner')
  expect(turns[0]!.text).toContain('Reason: "We are not expanding this quarter."')
})

test('a dismissal reason stays on its own line, quoted, so it cannot add lines to the notice', async () => {
  await dismissDecision({
    conversation: ask(),
    requestId: 'q1',
    actor,
    teamId: 't1',
    reason: 'No.\nQuestion: Something else?',
  })

  expect(turns[0]!.text).toContain('Reason: "No.\\nQuestion: Something else?"')
  expect(turns[0]!.text.split('\n').filter((line) => line.startsWith('Question:'))).toEqual([
    'Question: Which regions?',
  ])
})

test('a dismissal of a question that is gone is refused and wakes no one', async () => {
  await expect(
    dismissDecision({ conversation: ask(), requestId: 'q2', actor, teamId: 't1' }),
  ).rejects.toThrow('no longer open')
  matchedCount = 0
  await expect(
    dismissDecision({ conversation: ask(), requestId: 'q1', actor, teamId: 't1' }),
  ).rejects.toThrow('no longer open')
  expect(turns).toEqual([])
})

test('a conversation the question is about is told the answer as Nuphos; a linked resource is not', async () => {
  await answerDecision({
    conversation: ask({ about: ['res-1', 'reviewer'] }, { linkedResources: [{ id: 'res-1' }] }),
    requestId: 'q1',
    answer: { choices: ['eu-west'] },
    actor,
    teamId: 't1',
  })

  expect(turns.map((turn) => turn.session)).toEqual(['bot', 'reviewer'])
  const told = turns[1]!

  expect(told.sender).toBe('nuphos:decision')
  expect(told.text).toContain(
    'A question about this conversation (requestId q1), asked by conversation bot',
  )
  expect(told.text).toContain('- Which regions? → eu-west')
  expect(told.text).toContain("this conversation's owner: it is their own answer.")
  expect(told.text).toContain('Act on this answer where it concerns your own work')
})

test("another member's conversation or a channel is never told", async () => {
  await answerDecision({
    conversation: ask({ about: ['stranger', 'room'] }),
    requestId: 'q1',
    answer: { choices: ['us-east'] },
    actor,
    teamId: 't1',
  })

  expect(turns.map((turn) => turn.session)).toEqual(['bot'])
})

test('a conversation that cannot be told leaves the question answered', async () => {
  unreachable.add('reviewer')
  await answerDecision({
    conversation: ask({ about: ['reviewer'] }),
    requestId: 'q1',
    answer: { choices: ['us-east'] },
    actor,
    teamId: 't1',
  })

  expect(turns.map((turn) => turn.session)).toEqual(['bot'])
  expect(reopened).toBe(0)
})

test('a record that cannot be written fails nothing: the answer stands and the others are told', async () => {
  recordFails = true
  await answerDecision({
    conversation: ask({ about: ['reviewer'] }),
    requestId: 'q1',
    answer: { choices: ['us-east'] },
    actor,
    teamId: 't1',
  })

  expect(turns.map((turn) => turn.session)).toEqual(['bot', 'reviewer'])
  expect(reopened).toBe(0)
})

test('credential-category status choices can be answered without entering a secret', async () => {
  await answerDecision({
    conversation: ask({ category: 'credential', options: ['Signed in', 'Later'] }),
    requestId: 'q1',
    answer: { choices: ['Signed in'] },
    actor,
    teamId: 't1',
  })
  expect(turns).toHaveLength(1)
})

test('a credential question with options is answered in words too, as with Other…', async () => {
  await answerDecision({
    conversation: ask({ category: 'credential', options: ['Signed in', 'Later'] }),
    requestId: 'q1',
    answer: { text: 'Use the other Codex for now' },
    actor,
    teamId: 't1',
  })
  expect(turns).toHaveLength(1)
  expect(turns[0]!.text).toContain('Use the other Codex for now')
})

test('credential status choices cannot smuggle typed text or an unknown choice', async () => {
  for (const answer of [
    { choices: ['not an option'] },
    { choices: ['Signed in'], text: 'secret' },
  ]) {
    await expect(
      answerDecision({
        conversation: ask({ category: 'credential', options: ['Signed in'] }),
        requestId: 'q1',
        answer,
        actor,
        teamId: 't1',
      }),
    ).rejects.toThrow('its own card')
  }
  expect(turns).toHaveLength(0)
})

test('a masked secret card cannot be answered by selecting a status option', async () => {
  await expect(
    answerDecision({
      conversation: ask({ category: 'credential', secretName: 'API_KEY', options: ['Signed in'] }),
      requestId: 'q1',
      answer: { choices: ['Signed in'] },
      actor,
      teamId: 't1',
    }),
  ).rejects.toThrow('its own card')
  expect(turns).toHaveLength(0)
})

test("a computer card's I'm done says how long the desktop was held", async () => {
  const takenOverAt = new Date(Date.now() - 185_000)

  await answerDecision({
    conversation: ask({ category: 'computer', options: ["I'm done", 'Skip'], takenOverAt }),
    requestId: 'q1',
    answer: { choices: ["I'm done"] },
    actor,
    teamId: 't1',
  })

  expect(turns[0]!.text).toContain("- Which regions? → I'm done (handed back after 3m 5s)")
})

test('a skipped computer card, or one nobody took over, is told as answered', async () => {
  const { withHandBack } = await import('./decision-answer')
  const request = { category: 'computer', takenOverAt: new Date(0) } as never

  expect(withHandBack(request, { choices: ['Skip'] }, new Date(5_000))).toEqual({
    choices: ['Skip'],
  })
  expect(
    withHandBack({ category: 'computer' } as never, { choices: ["I'm done"] }, new Date(5_000)),
  ).toEqual({ choices: ["I'm done"] })
  expect(
    withHandBack({ category: 'approval', takenOverAt: new Date(0) } as never, {
      choices: ["I'm done"],
    }),
  ).toEqual({ choices: ["I'm done"] })
})

test('a hold reads in seconds, minutes or hours', async () => {
  const { heldFor } = await import('./decision-answer')

  expect(heldFor(45_400)).toBe('45s')
  expect(heldFor(185_000)).toBe('3m 5s')
  expect(heldFor(3_725_000)).toBe('1h 2m')
  expect(heldFor(-10)).toBe('0s')
})

test("the chat a Bot's questions are asked in names the Bot for its owner, named or not", async () => {
  const { questionsBotField } = await import('./decision-channel-reply')
  const chat = { sessionId: 'chan-1', kind: 'channel', userId: 'owner', agentSessionIds: ['bot'] }

  // The owner named it: still where the questions go, so it shows them (#5969).
  expect(await questionsBotField({ ...chat, title: 'CTO' } as never, 'owner')).toEqual({
    questionsBotId: 'bot',
  })
  // Another chat with the Bot, a teammate viewing, or a chat the questions skip shows none.
  expect(await questionsBotField({ ...chat, sessionId: 'chan-2' } as never, 'owner')).toEqual({})
  expect(await questionsBotField(chat as never, 'u2')).toEqual({})
  ownerChats = []
  expect(await questionsBotField(chat as never, 'owner')).toEqual({})
  ownerChats = [{ sessionId: 'chan-1', userId: 'owner' }]
})

test("the owner's answer to a computer card also wakes their other Task on that screen", async () => {
  ownerChats = [
    { sessionId: 'second', userId: 'owner', teamId: 't1', inputRequests: [computer('c2')] },
  ]

  await answerWithSameScreen({
    conversation: ask({ ...computer('c1') }),
    requestId: 'c1',
    answer: { choices: ['Skip'] },
    actor,
    teamId: 't1',
  })

  expect(turns.map((turn) => turn.session).sort((a, b) => a.localeCompare(b))).toEqual([
    'bot',
    'second',
  ])
  expect(turns.every((turn) => turn.text.includes('- Sign in → Skip'))).toBe(true)
})

test("a teammate's answer to a computer card wakes only the Task it was asked in", async () => {
  ownerChats = [
    { sessionId: 'second', userId: 'owner', teamId: 't1', inputRequests: [computer('c2')] },
  ]

  await answerWithSameScreen({
    conversation: ask({ ...computer('c1') }),
    requestId: 'c1',
    answer: { choices: ['Skip'] },
    actor: teammate,
    teamId: 't1',
  })

  expect(turns.map((turn) => turn.session)).toEqual(['bot'])
})

test("an agent's answer to a computer card wakes only the Task it was asked in", async () => {
  ownerChats = [
    { sessionId: 'second', userId: 'owner', teamId: 't1', inputRequests: [computer('c2')] },
  ]

  await answerWithSameScreen({
    conversation: ask({ ...computer('c1') }),
    requestId: 'c1',
    answer: { choices: ['Skip'] },
    actor,
    byAgent: true,
    teamId: 't1',
  })

  expect(turns.map((turn) => turn.session)).toEqual(['bot'])
})

test('only the asking conversation keeps the full card when the answer outlives the loaded history', async () => {
  const body = `${'x'.repeat(600)}private tail`

  await answerDecision({
    conversation: ask({ body, about: ['reviewer'] }),
    requestId: 'q1',
    answer: { choices: ['eu-west'] },
    actor,
    teamId: 't1',
  })
  expect(turns[0]?.snapshot).toEqual({ body, options: [['us-east', 'eu-west']] })
  expect(turns[1]?.session).toBe('reviewer')
  expect(turns[1]?.snapshot).toBeUndefined()
  for (const turn of turns) expect(turn.text).not.toContain('private tail')
})

const sealedTeam = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const inSealedTeam = () => ({ conversation: ask(), requestId: 'q1', actor, teamId: sealedTeam })

test('an end-to-end encrypted team takes no words of the person’s own', async () => {
  encryption = 'on'
  const refused = { code: 'team_end_to_end_encrypted' }

  for (const answer of [{ text: 'typed' }, { choices: ['moon'] }, { questions: [{ text: 'x' }] }])
    await expect(answerDecision({ ...inSealedTeam(), answer })).rejects.toMatchObject(refused)
  await expect(dismissDecision({ ...inSealedTeam(), reason: 'why' })).rejects.toMatchObject(refused)
  expect(channelRecords).toEqual([])
  expect(turns).toEqual([])
})

test('an end-to-end encrypted team takes a listed option and a bare dismissal', async () => {
  encryption = 'on'

  await answerDecision({ ...inSealedTeam(), answer: { choices: ['us-east'] } })
  await dismissDecision({ ...inSealedTeam(), reason: '' })
  expect(turns).toHaveLength(2)
})

test('an end-to-end encrypted team takes the server’s own options, and picks as sealed text', async () => {
  encryption = 'on'
  const sealed = `e2e1.1.${'A'.repeat(80)}`

  await answerDecision({ ...inSealedTeam(), answer: { choices: ['Skip'] } })
  await answerDecision({ ...inSealedTeam(), answer: { text: sealed } })
  expect(turns[0]!.text).toContain('Skip')
  expect(turns[1]!.text).toContain(sealed)
})

test("a Bot token's answer is not its owner's own, on the card or in the chat", async () => {
  const bot = { type: 'agent' as const, id: 'k1', displayName: 'Scribe token' }

  await answerDecision({
    conversation: ask({ channelId: 'chan-1' }),
    requestId: 'q1',
    answer: { text: 'yes' },
    actor: {
      id: 'owner',
      displayName: bot.displayName,
      sent: { sender: bot, cliTokenId: 'k1', via: 'mcp' },
    },
    teamId: 't1',
    byAgent: true,
  })

  expect(turns[0]!.text).toContain('not the owner')
  expect(turns[0]!.text).not.toContain('it is their own answer')
  expect(channelRecords[0]!.messages[0]).toMatchObject({
    metadata: { sender: bot, cliTokenId: 'k1', via: 'mcp' },
  })
})

test('sealed words reach the asker as sent, and other conversations with the asker’s name', async () => {
  const sealed = `e2e1.1.${'A'.repeat(80)}`
  const named = `sealed-for:bot:${sealed}`

  await answerDecision({
    conversation: ask({ channelId: 'chan-1', about: ['reviewer'] }),
    requestId: 'q1',
    answer: { text: sealed },
    actor,
    teamId: 't1',
  })
  await dismissDecision({ ...inSealedTeam(), reason: sealed })

  expect(turns.map(({ session }) => session)).toEqual(['bot', 'reviewer', 'bot'])
  expect(turns[0]!.text).toContain(`- Which regions? → ${sealed}\n`)
  expect(turns[1]!.text).toContain(`- Which regions? → ${named}\n`)
  // Quoted, so it opens as JSON text there.
  expect(turns[2]!.text).toContain(`Reason: "${named}"\n`)
  expect(channelRecords[0]!.messages[0]!.parts).toEqual([{ type: 'text', text: named }])
})

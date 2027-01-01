import assert from 'node:assert/strict'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, mock, test } from 'node:test'

import * as scan from '../../../backend/src/lib/secrets/scan-sync.ts'
import { buildAtlasError } from '../atlas/error.ts'
import { DESKTOP_CONFIG_PATH } from '../cli-config-path.ts'

import { UNREADABLE, openField, sealField, sealName } from './envelope.ts'

import type { Place } from './envelope.ts'

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const PLAIN_TEAM = '64b5f1c2e4b0a1d2c3e4f502'
const SESSION = 'session-1'

// The backend's team states and this device's team keys, for the signed-in account.
const held = new Map<number, Buffer>([[1, Buffer.alloc(32, 0x11)]])
let holdsKey = true
let approved = true
let keyFetches = 0
let teamFetches = 0
let state = 'on'
let account = new AbortController()

// Every text the scan for keys reads.
const scanned: string[] = []

mock.module('../../../backend/src/lib/secrets/scan-sync.ts', {
  namedExports: {
    ...scan,
    redactTokenShapesSync: (text: string) => {
      scanned.push(text)

      return scan.redactTokenShapesSync(text)
    },
  },
})
mock.module('../account-request.ts', {
  namedExports: { signedIn: async () => ({ signal: account.signal }) },
})
mock.module('../atlas/client.ts', {
  namedExports: {
    call: async (_method: string, url: string) => {
      teamFetches += 1

      return { encryption: { state: url.includes(TEAM) ? state : 'off' } }
    },
  },
})
mock.module('./team.ts', {
  namedExports: {
    teamKeys: async () => {
      keyFetches += 1
      if (!approved)
        throw buildAtlasError(
          'Approve this device from a device already in your vault first.',
          'vault_desktop',
        )
      if (!holdsKey) throw new Error('This device does not hold the team key yet.')

      return new Map(held)
    },
  },
})

const app = await import('./conversation.ts')
const {
  inOrder,
  openConversation,
  openNames,
  sealMessages,
  sealSettings,
  sealText,
  sealTitle,
  sealTranscript,
} = app

/** The module as the app loads it at its next start. */
let starts = 0
const restarted = () => {
  starts += 1

  return import(`./conversation.ts?start=${String(starts)}`) as Promise<typeof app>
}
const kept = path.join(path.dirname(DESKTOP_CONFIG_PATH), 'encrypted-teams')

const message = { kind: 'message', recordId: SESSION, field: 'text' } as const
const sealed = (text: string, at: Partial<Place> = {}, version = 1) =>
  sealField(held.get(version) as Buffer, version, { teamId: TEAM, ...message, ...at }, text)
const turn = [
  {
    id: 'm1',
    role: 'user',
    parts: [
      { type: 'text', text: 'deploy the api' },
      { type: 'reasoning', text: 'thinking out loud' },
      { type: 'file', url: 'https://files/a.png', mediaType: 'image/png' },
    ],
  },
  {
    id: 'm2',
    role: 'assistant',
    parts: [{ type: 'data-steering', data: { id: 's1', text: 'rotate the db password' } }],
  },
]

beforeEach(() => {
  holdsKey = true
  approved = true
  keyFetches = 0
  teamFetches = 0
  account.abort()
  account = new AbortController()
  held.delete(2)
})

test("a plaintext team's turn leaves as it is", async () => {
  assert.equal(await sealMessages(PLAIN_TEAM, SESSION, turn), turn)
  assert.equal(await sealMessages(undefined, SESSION, turn), turn)
  assert.equal(keyFetches, 0)
  assert.ok(!existsSync(kept))
})

test("an encrypted team's turn leaves only as ciphertext, and opens back in its conversation", async () => {
  const sent = await sealMessages(TEAM, SESSION, turn)
  const wire = JSON.stringify(sent)

  assert.doesNotMatch(wire, /deploy the api|thinking out loud|rotate the db password/)
  // The server refuses a file by its type alone.
  const [first, second] = turn
  const leaves = { ...first, parts: [...(first?.parts.slice(0, 2) ?? []), { type: 'file' }] }

  assert.deepEqual(await openConversation(TEAM, SESSION, sent), [leaves, second])
  // Another conversation or team cannot read it.
  const [moved] = (await openConversation(TEAM, 'session-2', sent)) as typeof turn

  const [elsewhere] = (await openConversation(PLAIN_TEAM, SESSION, sent)) as typeof turn

  for (const part of [moved.parts[0], elsewhere.parts[1]])
    assert.equal(
      (part as { text?: string }).text,
      `${UNREADABLE} It was not sealed for this conversation.`,
    )
  // A chat's post in an agent's own transcript names the chat it opens for.
  const post = await sealText(TEAM, 'chat-1', 'from the chat')

  assert.equal(
    await openConversation(TEAM, SESSION, `<channel-message>\nsealed-for:chat-1:${post}`),
    '<channel-message>\nfrom the chat',
  )
  // One that is the whole text, as a typed answer's record in a chat, reads as it was typed.
  const typed = 'Call it "bridge"\nnot <tunnel>'

  assert.equal(
    await openConversation(
      TEAM,
      SESSION,
      `sealed-for:asker:${await sealText(TEAM, 'asker', typed)}`,
    ),
    typed,
  )
})

test('what a tool was given and answered is sealed again when its message is sent back or uploaded', async () => {
  const answers = [
    {
      id: 'm3',
      role: 'assistant',
      parts: [
        {
          type: 'tool-channel_read',
          toolCallId: 't1',
          state: 'output-available',
          input: { channelId: 'chat-1', query: 'words from Ann' },
          output: {
            content: [{ type: 'text', text: 'from the chat' }],
            structuredContent: { title: 'the chat', posts: [{ text: 'from Ann' }], count: 1 },
          },
        },
        {
          type: 'tool',
          toolName: 'Bash',
          toolCallId: 't2',
          input: { command: 'cat no such file' },
          output: 'printed by a command',
        },
        {
          type: 'dynamic-tool',
          toolCallId: 't3',
          state: 'output-error',
          errorText: 'no such file',
        },
      ],
    },
  ]
  const words = /the chat|from Ann|printed by|no such file/
  const uploaded = await sealTranscript(TEAM, SESSION, { title: 'the chat', messages: answers })

  for (const sent of [await sealMessages(TEAM, SESSION, answers), uploaded.messages]) {
    const wire = JSON.stringify(sent)

    assert.doesNotMatch(wire, words)
    // Its shape stays readable, as when the tool's own turn sealed it.
    assert.match(wire, /"content":\[\{"type":"text"/)
    assert.match(wire, /"count":1/)
    assert.match(wire, /"channelId":"chat-1"/)
    assert.deepEqual(await openConversation(TEAM, SESSION, sent), answers)
  }
  assert.equal(await sealMessages(PLAIN_TEAM, SESSION, answers), answers)
})

test('of a message sent back or uploaded only what the server reads leaves', async () => {
  const words = 'words from Ann'
  const call = {
    toolCallId: 't1',
    state: 'approval-responded',
    startedAt: 1,
    input: { threadId: 'task-1', [words]: 'asked' },
  }
  const approval = { id: 'a1', signature: 's', approved: true, source: 'openab' }
  const said = [
    {
      id: 'm1',
      role: 'user',
      metadata: {
        source: 'nuphos',
        sender: { displayName: words },
        replyTo: { messageId: 'm0', text: words },
        mentions: [{ id: 'u1', displayName: words }],
        turnKind: 'plan-approval',
      },
      reactions: [{ emoji: words }],
      parts: [
        {
          ...call,
          type: 'dynamic-tool',
          toolName: 'Read',
          title: words,
          callProviderMetadata: { cli: { title: words } },
          authorization: { basis: words },
          approval: { ...approval, reason: words },
        },
        { type: 'text', text: 'hi', state: 'done', providerMetadata: { cli: { note: words } } },
        { type: 'data-steering', data: { id: 's1', text: 'go on', metadata: { from: words } } },
      ],
    },
  ]
  const uploaded = await sealTranscript(TEAM, SESSION, { title: '', messages: said })

  for (const sent of [await sealMessages(TEAM, SESSION, said), uploaded.messages]) {
    assert.doesNotMatch(JSON.stringify(sent), /words from Ann/)
    assert.deepEqual(await openConversation(TEAM, SESSION, sent), [
      {
        id: 'm1',
        role: 'user',
        metadata: { mentions: [{ id: 'u1' }], turnKind: 'plan-approval' },
        parts: [
          {
            ...call,
            type: 'dynamic-tool',
            toolName: 'Read',
            input: JSON.stringify(call.input),
            approval,
          },
          { type: 'text', text: 'hi' },
          { type: 'data-steering', data: { id: 's1', text: 'go on' } },
        ],
      },
    ])
  }
})

test('a screenshot a tool answered with is uploaded without its picture', async () => {
  const image = { type: 'image', mimeType: 'image/png' }
  const part = (output: object[]) => ({ type: 'tool-browser', toolCallId: 't1', output })
  const data = 'iVBORw0KGgo'
  const words = { type: 'text', text: 'Tab 1' }
  const answer = [{ role: 'assistant', parts: [part([words, { ...image, data }])] }]

  const sent = await sealMessages(TEAM, SESSION, answer)

  // To scan a picture takes seconds.
  assert.ok(scanned.join().includes(words.text))
  assert.ok(!scanned.join().includes(data))
  assert.deepEqual(await openConversation(TEAM, SESSION, sent), [
    { role: 'assistant', parts: [part([words, image])] },
  ])
})

test('a provider key an agent printed is redacted before it is sealed; what a person wrote is not', async () => {
  // Both made up.
  const text = `use ghp_${'x9Y2'.repeat(9)}`
  const secret = 'wJ4l'.repeat(10)
  const said = ['user', 'assistant'].map((role) => ({
    role,
    parts: [
      { type: 'text', text },
      { type: 'tool', toolCallId: 't', output: text },
      {
        type: 'tool',
        toolCallId: 'u',
        toolName: text,
        output: { SecretAccessKey: secret, id: secret },
      },
    ],
  }))
  const shown = 'use [REDACTED:github-token]'
  const { messages } = await sealTranscript(TEAM, SESSION, { title: '', messages: said })

  assert.deepEqual(await openConversation(TEAM, SESSION, messages), [
    said[0],
    {
      role: 'assistant',
      parts: [
        { type: 'text', text: shown },
        { type: 'tool', toolCallId: 't', output: shown },
        {
          type: 'tool',
          toolCallId: 'u',
          toolName: shown,
          output: { SecretAccessKey: '[REDACTED:aws-secret]', id: secret },
        },
      ],
    },
  ])
})

test('notices, file paths and memory notes are uploaded sealed, and what a memory says is not', async () => {
  const at = '2026-01-01T00:00:00.000Z'
  const interrupted = { type: 'turn-interrupted', id: 'i', reason: 'error', createdAt: at }
  const note = { type: 'memory-ingest', id: 'n', sessionId: SESSION, kind: 'ok', createdAt: at }
  const recalled = { type: 'memory-provenance', id: 'p', personalIds: ['a'], teamIds: [] }
  const parts = [
    { type: 'local-file', path: '/home/ann/plan.md' },
    { ...interrupted, message: 'The deploy script stopped' },
    { ...note, text: 'Saved a note' },
  ]
  const history = [
    {
      id: 'm4',
      role: 'assistant',
      parts: [
        parts[0],
        parts[1],
        { ...parts[2], memories: [{ title: 'Ann likes tea' }] },
        { ...recalled, labels: { a: 'Ann likes tea' } },
      ],
    },
  ]
  const { messages } = await sealTranscript(TEAM, SESSION, { title: 'plan', messages: history })

  assert.doesNotMatch(JSON.stringify(messages), /plan\.md|deploy script|Saved a note|likes tea/)
  assert.deepEqual(await openConversation(TEAM, SESSION, messages), [{ ...history[0], parts }])
  const plain = await sealTranscript(PLAIN_TEAM, SESSION, { title: 'plan', messages: history })

  assert.equal(plain.messages, history)
})

test('a team that turned encryption on stays on; one that is off is asked again', async () => {
  await sealMessages(TEAM, SESSION, turn)
  assert.notEqual(await sealText(TEAM, SESSION, 'steer'), 'steer')
  assert.equal(teamFetches, 0)
  await sealText(PLAIN_TEAM, SESSION, 'steer')
  assert.equal(await sealText(PLAIN_TEAM, SESSION, 'steer'), 'steer')
  assert.equal(teamFetches, 2)
})

test('a team known to encrypt is still known after a restart, and after a full disk until then', async (t) => {
  t.after(() => {
    state = 'on'
  })
  for (const learn of [
    (one: typeof app) => one.sealText(TEAM, SESSION, 'steer'),
    async (one: typeof app) => {
      one.learn({ id: PLAIN_TEAM })
      one.learn({ id: PLAIN_TEAM, encryption: { state: 'off' } })
      one.learn({ id: TEAM, encryption: { state: 'on' } })
    },
  ]) {
    rmSync(kept, { recursive: true, force: true })
    state = 'on'
    const first = await restarted()

    assert.deepEqual([first.encrypts(TEAM), first.encrypts()], [false, false])
    await learn(first)
    assert.equal(readdirSync(kept).length, 1)
    state = 'off'
    const next = await restarted()

    for (const one of [first, next]) {
      assert.deepEqual(
        [one.encrypts(TEAM), one.encrypts(), one.encrypts(PLAIN_TEAM)],
        [true, true, false],
      )
      assert.doesNotMatch(await one.sealText(TEAM, SESSION, 'steer'), /steer/)
      // Without its team, what is sent could belong to the one that encrypts.
      await assert.rejects(one.sealText(undefined, SESSION, 'steer'), /which team/)
      await assert.rejects(one.sealTitle(undefined, 'Release notes'), /which team/)
      assert.equal(await one.sealText(PLAIN_TEAM, SESSION, 'steer'), 'steer')
    }
  }
  rmSync(kept, { recursive: true })
  writeFileSync(kept, '')
  state = 'on'
  const unkept = await restarted()
  const warn = t.mock.method(console, 'warn', () => undefined)

  assert.equal(await unkept.sealText(undefined, SESSION, 'steer'), 'steer')
  assert.doesNotMatch(await unkept.sealText(TEAM, SESSION, 'steer'), /steer/)
  assert.equal(unkept.encrypts(TEAM), true)
  unkept.learn({ id: TEAM, encryption: { state: 'on' } })
  assert.deepEqual(
    warn.mock.calls.map(({ arguments: [, code] }) => code as string),
    ['EEXIST'],
  )
  rmSync(kept)
  unkept.learn({ id: TEAM, encryption: { state: 'on' } })
  assert.ok(existsSync(kept), 'kept once the folder can be written')
  rmSync(kept, { recursive: true })
})

test('streamed envelopes open as one text, and a title opens as a title', async () => {
  const detail = {
    title: sealed('Release notes', { kind: 'title', field: 'title' }),
    lastMessage: { text: `${sealed('Hello, ')}${sealed('world')}` },
    note: 'plain words',
  }

  assert.deepEqual(await openConversation(TEAM, SESSION, detail), {
    title: 'Release notes',
    lastMessage: { text: 'Hello, world' },
    note: 'plain words',
  })
})

test('a name is sealed the same way everywhere, and opens wherever it is quoted', async () => {
  const name = await sealTitle(TEAM, 'Release "notes"')

  assert.match(name, /^sealed-for:name:e2e1\.1\.[\w-]+$/)
  assert.equal(await sealTitle(PLAIN_TEAM, 'Release notes'), 'Release notes')
  assert.equal(await sealTitle(TEAM, ''), '')
  assert.deepEqual(
    await openConversation(TEAM, SESSION, { title: name, sender: { displayName: name } }),
    { title: 'Release "notes"', sender: { displayName: 'Release "notes"' } },
  )
})

test('a name in a sentence reads as it was typed, and one in JSON stays inside its quotes', async () => {
  const name = sealName(held.get(1) as Buffer, 1, TEAM, 'The "blue" \\ <team>')

  assert.deepEqual(
    await openNames(TEAM, { line: `${name} (a Task) changed effort`, json: `{"title":"${name}"}` }),
    {
      line: 'The "blue" \\ <team> (a Task) changed effort',
      json: String.raw`{"title":"The \"blue\" \\ &lt;team>"}`,
    },
  )
})

test('a list opens its names and leaves the text of its conversations sealed', async () => {
  const name = sealName(held.get(1) as Buffer, 1, TEAM, 'Release notes')
  const text = sealed('hello')
  const post = `sealed-for:chat-1:${text}`

  assert.deepEqual(await openNames(TEAM, [{ title: name, text, post, plain: 'New chat' }]), [
    { title: 'Release notes', text, post, plain: 'New chat' },
  ])
  holdsKey = false
  account.abort()
  account = new AbortController()
  assert.deepEqual(await openNames(TEAM, { title: name }), {
    title: `${UNREADABLE} This device does not hold the team key yet.`,
  })
})

test('an upload carries its title sealed, cut as the backend cuts one in words', async () => {
  const title = async (words: string, team = TEAM) =>
    (await sealTranscript(team, SESSION, { title: words, messages: turn })).title
  const opened = async (words: string) =>
    ((await openNames(TEAM, { title: await title(words) })) as { title: string }).title

  assert.equal(await opened('Release notes'), 'Release notes')
  assert.equal(await opened('字'.repeat(130)), '字'.repeat(120))
  assert.equal(await title('Release notes', PLAIN_TEAM), 'Release notes')
  assert.equal(await title(`${UNREADABLE} This device does not hold the team key yet.`), '')
})

test('a steer with files opens its envelope and keeps their names', async () => {
  const receipt = { text: `${sealed('check the build')}\n\nAttached: build.log` }

  assert.deepEqual(await openConversation(TEAM, SESSION, receipt), {
    text: 'check the build\n\nAttached: build.log',
  })
})

test('without the team key nothing is sent, and what arrives reads as why', async () => {
  holdsKey = false
  await assert.rejects(sealMessages(TEAM, SESSION, turn), /does not hold the team key/)
  assert.deepEqual(await openConversation(TEAM, SESSION, { text: sealed('secret') }), {
    text: `${UNREADABLE} This device does not hold the team key yet.`,
  })
  approved = false
  assert.deepEqual(await openConversation(TEAM, SESSION, { text: sealed('secret') }), {
    text: `${UNREADABLE} Approve this device from a device already in your vault first.`,
  })
})

test('a newer key version is fetched once; one this device lacks reads as why', async () => {
  await openConversation(TEAM, SESSION, { text: sealed('one') })
  held.set(2, Buffer.alloc(32, 0x22))
  assert.deepEqual(await openConversation(TEAM, SESSION, { text: sealed('two', {}, 2) }), {
    text: 'two',
  })
  assert.equal(keyFetches, 2)
  const three = sealField(Buffer.alloc(32, 0x33), 3, { teamId: TEAM, ...message }, 'three')

  assert.deepEqual(await openConversation(TEAM, SESSION, { text: three }), {
    text: `${UNREADABLE} This device does not hold that version of the team key.`,
  })
})

test('a message near the longest the queue takes opens, and so do the others in its list', async () => {
  // 8.9 million characters seal to 11.9 million; the queue takes 12 million.
  const long = 'word '.repeat(1_780_000)
  const list = [{ text: sealed(long) }, { text: sealed('short') }]
  const opened = await openConversation(TEAM, SESSION, list)

  assert.deepEqual(
    opened.map(({ text }) => text.length),
    [long.length, 5],
  )
  assert.ok(opened[0].text === long && opened[1].text === 'short')
})

test('a sign-out drops the keys', async () => {
  await openConversation(TEAM, SESSION, { text: sealed('a') })
  await openConversation(TEAM, SESSION, { text: sealed('b') })
  assert.equal(keyFetches, 1)
  account.abort()
  account = new AbortController()
  await openConversation(TEAM, SESSION, { text: sealed('c') })
  assert.equal(keyFetches, 2)
})

test('frames reach the renderer opened and in order', async () => {
  const seen: unknown[] = []
  const see = (frame: unknown) => seen.push(frame)
  const deliver = inOrder(TEAM, SESSION)

  deliver({ type: 'start' }, see)
  assert.deepEqual(seen, [{ type: 'start' }])
  deliver({ type: 'text-delta', delta: sealed('Hi') }, see)
  deliver({ type: 'finish' }, see)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(seen, [
    { type: 'start' },
    { type: 'text-delta', delta: 'Hi' },
    { type: 'finish' },
  ])
})

test('settings for a computer leave sealed for it, its agent and the request, unless the team does not encrypt', async () => {
  const value = { baseUrl: 'https://gw.example.com', apiKey: 'sk-fake' }
  const settings = (teamId: string) =>
    sealSettings(teamId, 'mac', 'setCustomProvider', 'codex', value)

  assert.equal(await settings(PLAIN_TEAM), value)
  const sent = (await settings(TEAM)) as { sealed: string }

  assert.deepEqual(Object.keys(sent), ['sealed'])
  const at: Place = { teamId: TEAM, kind: 'message', recordId: 'mac', field: 'call' }
  const call = JSON.parse(openField((version) => held.get(version)!, at, sent.sealed))

  assert.deepEqual(
    { device: call.device, tool: call.tool, args: call.args },
    { device: 'mac', tool: 'setCustomProvider', args: { agent: 'codex', value } },
  )
})

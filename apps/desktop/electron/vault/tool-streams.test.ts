import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'

import { openField, sealField } from './envelope.ts'
import { sealedTool } from './tool-streams.ts'
import { at } from './turn-seal.ts'

import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { StreamPurpose } from '../main/local-runtime/tunnel-protocol.ts'

const KEY = randomBytes(32)
const NEWER = randomBytes(32)
const held = new Map<number, Buffer>([
  [1, KEY],
  [2, NEWER],
])
const BOUND = { teamId: 'team-1', conversationId: 'chat-1' }
const seal = (text: string, conversationId = BOUND.conversationId) =>
  sealField(KEY, 1, at({ ...BOUND, conversationId }), text)
const open = (value: string, field?: string) =>
  openField((version) => held.get(version)!, at(BOUND, field), value)

/** A tool's stream sealed for the conversation: what the tool got, and what left the computer. */
function computer(purpose: StreamPurpose, keys = async () => held) {
  const got: string[] = []
  const left: any[] = []
  const heard: ((event: SocketEvent) => void)[] = []
  let closed = false
  const stream = sealedTool(
    {
      readyState: 1,
      send: (data) => got.push(String(data)),
      close: () => {
        closed = true
      },
      addEventListener: (type, listener) => {
        if (type === 'message') heard.push(listener)
      },
    } as SocketLike,
    purpose,
    BOUND,
    keys,
  )

  stream.addEventListener('message', ({ data }) => left.push(JSON.parse(String(data))))

  return {
    got,
    left,
    closed: () => closed,
    ask: async (data: string) => {
      stream.send(data)
      await new Promise((resolve) => setImmediate(resolve))
    },
    answer: (value: object) => {
      for (const listener of heard) listener({ data: JSON.stringify(value) })
    },
  }
}

test('a command runs as the agent wrote it, and its output leaves sealed', async () => {
  const { got, left, ask, answer } = computer('exec')

  await ask(seal('echo "hi"\n# done'))
  assert.deepEqual(got, ['echo "hi"\n# done'])
  answer({ stdout: 'hi\n', stderr: '', exitCode: 0 })
  assert.equal(open(left[0].stdout), 'hi\n')
  assert.deepEqual({ ...left[0], stdout: '' }, { stdout: '', stderr: '', exitCode: 0 })
})

test('a terminal gets the keys the agent pressed, with the Enter the backend adds', async () => {
  const { got, ask } = computer('terminal')

  await ask(
    JSON.stringify({
      action: 'write',
      terminalId: 't-1',
      data: `${seal('say "hi"')}\r`,
      cwd: seal('/srv/my app'),
    }),
  )
  assert.deepEqual(JSON.parse(got[0]!), {
    action: 'write',
    terminalId: 't-1',
    data: 'say "hi"\r',
    cwd: '/srv/my app',
  })
})

test('what names a call and its place is passed on as it is, and Enter too', async () => {
  const { got, ask } = computer('browser')
  const place = { teamId: 't', sessionId: 's', terminalId: 't-1' }
  const enter = { ...place, action: 'write', data: '\r' }
  const named = {
    t: 'call',
    session: 's',
    turn: 'n',
    action: 'read',
    team: 't',
    tab: 'b',
    dock: 'c',
  }

  await ask(JSON.stringify(named))
  await ask(JSON.stringify(enter))
  assert.deepEqual(
    got.map((raw) => JSON.parse(raw)),
    [named, enter],
  )
})

test('what a tool asks and shows is sealed, and what the backend reads of it is not', async () => {
  const { got, left, ask, answer } = computer('cua')

  await ask(JSON.stringify({ t: 'call', tool: 'js', args: { code: seal('open("Notes")') } }))
  assert.deepEqual(JSON.parse(got[0]!), { t: 'call', tool: 'js', args: { code: 'open("Notes")' } })
  answer({ t: 'elicit', id: 'e-1', message: 'Use Notes?', meta: { app: 'Notes', count: 2 } })
  answer({
    t: 'result',
    result: {
      content: [
        { type: 'text', text: 'typed it' },
        { type: 'image', mimeType: 'image/png', data: 'aGk=' },
      ],
      isError: false,
    },
  })
  const [asked, { t, result }] = left

  assert.deepEqual([asked.t, asked.id, asked.meta.count], ['elicit', 'e-1', 2])
  assert.equal(open(asked.message, 'title'), 'Use Notes?', 'the card shows it as its title')
  assert.equal(open(asked.meta.app), 'Notes')
  assert.deepEqual([t, result.isError], ['result', false])
  assert.deepEqual(
    result.content.map(({ type, mimeType }: any) => [type, mimeType]),
    [
      ['text', undefined],
      ['image', 'image/png'],
    ],
  )
  assert.equal(open(result.content[0].text), 'typed it')
  assert.equal(open(result.content[1].data), 'aGk=')
})

test('calls run in the order they came while the keys are fetched once', async () => {
  let fetched = 0
  const { got, ask } = computer('terminal', async () => {
    fetched += 1
    await new Promise((resolve) => setTimeout(resolve, 5))

    return held
  })

  await Promise.all(['a', 'b', 'c'].map((data) => ask(JSON.stringify({ data: seal(data) }))))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(
    got.map((raw) => JSON.parse(raw).data),
    ['a', 'b', 'c'],
  )
  assert.equal(fetched, 1)
})

test('a call this computer cannot open never runs, and its agent is told why', async () => {
  const none = async () => new Map<number, Buffer>()
  const cases = [
    ['exec', 'rm -r notes', undefined, /not sealed/],
    ['exec', `${seal('ls')}; rm -r notes`, undefined, /./],
    ['terminal', JSON.stringify({ action: 'write', data: 'ls\r' }), undefined, /not sealed/],
    ['terminal', JSON.stringify({ action: 'open', cwd: '/srv' }), undefined, /not sealed/],
    ['browser', JSON.stringify({ action: 'open', url: 'https://a.b' }), undefined, /not sealed/],
    ['cua', JSON.stringify({ t: 'call', code: 'open("Notes")' }), undefined, /not sealed/],
    ['cua', JSON.stringify({ tool: 'click', arguments: { tool: 'x' } }), undefined, /not sealed/],
    ['exec', seal('ls', 'chat-2'), undefined, /./],
    ['exec', seal('ls'), none, /does not hold that version/],
    ['terminal', JSON.stringify({ data: seal('ls', 'chat-2') }), undefined, /./],
    ['browser', JSON.stringify({ args: { url: seal('https://a.b') } }), none, /not hold/],
  ] as const

  for (const [purpose, data, keys, reason] of cases) {
    const { got, left, ask, closed } = computer(purpose, keys)

    await ask(data)
    assert.deepEqual([got, closed()], [[], true], purpose)
    const said = left[0].stderr ?? left[0].result.content[0].text

    assert.match(said, /^End-to-end encrypted call refused: /)
    assert.match(said, reason)
    assert.equal(left[0].exitCode ?? left[0].result.isError, left[0].stderr ? 1 : true)
  }
})

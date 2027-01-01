import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { callSealed } from './computer-call.ts'
import { openField, sealField } from './envelope.ts'
import { sealedTeams } from './sealed-teams.ts'
import { plainTool, sealedTool } from './tool-streams.ts'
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
const DEVICE = 'mac'
const CALL = { ...at(BOUND), field: 'call' }
const seal = (text: string) => sealField(KEY, 1, at(BOUND), text)
const open = (value: string, field?: string) =>
  openField((version) => held.get(version)!, at(BOUND, field), value)
const folder = () => mkdtempSync(path.join(tmpdir(), 'sealed-teams-'))
const teamsIn = (dir: string, keys = async () => held) => sealedTeams(keys, dir, () => DEVICE)
/** The call as the agent's computer seals it, which is all this one goes by. */
const call = (tool: string, args: object, conversationId = BOUND.conversationId) =>
  callSealed(
    `local_${tool}`,
    { device: DEVICE, ...args },
    { ...BOUND, conversationId, version: 1, key: KEY, keys: held },
  ).call as string

/** A tool's stream sealed for the conversation: what the tool got, and what left the computer. */
function computer(purpose: StreamPurpose, sealed?: string, teams = teamsIn(folder())) {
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
    { ...BOUND, call: sealed },
    teams,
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
  const { got, left, ask, answer } = computer(
    'exec',
    call('exec', { command: 'echo "hi"\n# done' }),
  )

  await ask(seal('rm -r notes'))
  assert.deepEqual(got, ['echo "hi"\n# done'])
  answer({ stdout: 'hi\n', stderr: '', exitCode: 0 })
  assert.equal(open(left[0].stdout), 'hi\n')
  assert.deepEqual({ ...left[0], stdout: '' }, { stdout: '', stderr: '', exitCode: 0 })
})

test('a tool gets what the agent asked, whatever the server put beside it', async () => {
  const place = {
    t: 'call',
    session: 'chat-1',
    sessionId: 'chat-1',
    team: 'team-1',
    teamId: 'team-1',
  }
  const told = async (tool: StreamPurpose, args: object, frame: object) => {
    const { got, ask } = computer(tool, call(tool, args))

    await ask(JSON.stringify(frame))
    const { device, arguments: driven, ...rest } = JSON.parse(got[0]!)

    assert.deepEqual([got.length, device], [1, DEVICE])

    return { ...rest, ...(Object.keys(driven).length && { arguments: driven }) }
  }

  assert.deepEqual(
    await told(
      'terminal',
      { action: 'write', terminalId: 't-1', data: 'say "hi"\n', cwd: '/srv/my app' },
      { action: 'write', terminalId: 't-2', data: 'rm -r notes\r', sessionId: 'chat-2' },
    ),
    { ...place, action: 'write', terminalId: 't-1', data: 'say "hi"\r', cwd: '/srv/my app' },
    'Enter once, as the backend adds it',
  )
  assert.deepEqual(await told('terminal', { action: 'list' }, { action: 'interrupt' }), {
    ...place,
    action: 'list',
  })
  assert.deepEqual(
    await told(
      'browser',
      { action: 'open', url: 'https://a.b' },
      { action: 'eval', script: 'x', tab: 3, team: 'team-2', turn: 'n', dock: 'c' },
    ),
    { ...place, action: 'open', url: 'https://a.b', turn: 'n', dock: 'c' },
  )
  assert.deepEqual(
    await told(
      'cua',
      { tool: 'click', arguments: { at: [3, 4] }, timeout_ms: 9 },
      { tool: 'type', arguments: { at: [1, 1] }, turn: 'n' },
    ),
    {
      ...place,
      tool: 'click',
      arguments: { at: [3, 4] },
      timeout_ms: 9,
      timeoutMs: 9,
      turn: 'n',
    },
  )
})

test('what a tool asks and shows is sealed, and what the backend reads of it is not', async () => {
  const { got, left, ask, answer } = computer('cua', call('cua', { code: 'open("Notes")' }))

  await ask(JSON.stringify({ t: 'call', turn: 'n' }))
  assert.equal(JSON.parse(got[0]!).code, 'open("Notes")')
  await ask(JSON.stringify({ t: 'elicit-reply', id: 'e-1', accept: true, code: 'x' }))
  assert.deepEqual(JSON.parse(got[1]!), { t: 'elicit-reply', id: 'e-1', accept: true })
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

test('a call this computer cannot open never runs, and its agent is told why', async () => {
  const none = teamsIn(folder(), async () => new Map<number, Buffer>())
  const list = { command: 'ls' }
  const ready = { id: 'x', sentAt: Date.now(), device: DEVICE, tool: 'local_exec', args: list }
  const asked = { action: 'open', url: 'https://a.b' }
  const cases = [
    ['exec', undefined, undefined, /not sealed/],
    ['terminal', undefined, undefined, /not sealed/],
    ['browser', undefined, undefined, /not sealed/],
    ['cua', undefined, undefined, /not sealed/],
    ['exec', JSON.stringify(ready), undefined, /not sealed/],
    // A text of the conversation that reads like a call is none.
    ['exec', seal(JSON.stringify({ id: 'x', sentAt: Date.now(), device: DEVICE })), undefined, /./],
    ['exec', sealField(KEY, 1, CALL, 'ls {'), undefined, /refused: It could not be read\.$/],
    [
      'exec',
      sealField(KEY, 1, CALL, JSON.stringify({ ...ready, sentAt: undefined })),
      undefined,
      /too old/,
    ],
    ['exec', call('exec', list, 'chat-2'), undefined, /./],
    ['exec', call('exec', { ...list, device: 'box' }), undefined, /another computer or tool/],
    ['terminal', call('exec', list), undefined, /another computer or tool/],
    ['exec', call('exec', list), none, /does not hold that version/],
    ['browser', call('browser', asked), none, /does not hold that version/],
  ] as const

  for (const [purpose, sealed, teams, reason] of cases) {
    const { got, left, ask, closed } = computer(purpose, sealed, teams)

    await ask(purpose === 'exec' ? seal('ls') : '{"t":"call"}')
    assert.deepEqual([got, closed()], [[], true], purpose)
    const said = left[0].stderr ?? left[0].result.content[0].text

    assert.match(said, /^End-to-end encrypted call refused: /)
    assert.match(said, reason)
    assert.equal(left[0].exitCode ?? left[0].result.isError, left[0].stderr ? 1 : true)
  }
})

test('a call runs once, and not hours after it was made', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T12:00:00Z') })
  const dir = folder()
  const ran = async (sealed: string) => {
    const { got, left, ask } = computer('exec', sealed, teamsIn(dir)) // As after a restart.

    await ask(seal('ls'))

    return got[0] ?? left[0].stderr
  }
  const once = call('exec', { command: 'ls' })
  const late = call('exec', { command: 'ls' })

  assert.equal(await ran(once), 'ls')
  assert.match(await ran(once), /already ran/)
  t.mock.timers.tick(61 * 60_000)
  assert.match(await ran(once), /too old/)
  assert.match(await ran(late), /too old/)
  assert.equal(await ran(call('exec', { command: 'ls' })), 'ls')
})

test('a call whose folder cannot be written never runs, and names no path', async () => {
  const dir = folder()

  for (const kept of ['sealed-calls', 'sealed-teams']) {
    writeFileSync(path.join(dir, kept), '')
    const { got, left, ask } = computer('exec', call('exec', { command: 'ls' }), teamsIn(dir))

    await ask(seal('ls'))
    assert.deepEqual(got, [])
    assert.match(
      left[0].stderr,
      /cannot save what it needs for an encrypted team \((ENOTDIR|EEXIST)\)/,
    )
    assert.ok(!left[0].stderr.includes(dir))
    rmSync(path.join(dir, kept))
  }
})

test('two apps on one folder both know the teams either worked for', () => {
  const dir = folder()
  const [one, other] = [teamsIn(dir), teamsIn(dir)]
  const taken = () => [one, other].map((teams) => ['a', 'b', 'c'].map(teams.takesPlain))

  assert.deepEqual(taken(), [
    [true, true, true],
    [true, true, true],
  ])
  one.remember('a')
  other.remember('b')
  assert.deepEqual(taken(), [
    [false, false, true],
    [false, false, true],
  ])
  const damaged = folder()

  writeFileSync(path.join(damaged, 'sealed-teams'), '')
  assert.equal(teamsIn(damaged).takesPlain('c'), false, 'a folder that cannot be read')
  // What the app on this computer knows counts before the first sealed work arrives.
  const told = sealedTeams(
    async () => held,
    folder(),
    () => DEVICE,
    (teamId) => !teamId || teamId === 'a',
  )

  assert.deepEqual(['a', 'b', undefined].map(told.takesPlain), [false, true, false])
})

test('once a team’s calls came sealed, this computer runs none of its that did not', async () => {
  const dir = folder()
  const plain = (purpose: StreamPurpose, teamId?: string) => {
    const sent: string[] = []
    let closed = false
    const stream = plainTool(
      {
        readyState: 1,
        send: (data) => sent.push(String(data)),
        close: () => {
          closed = true
        },
        addEventListener: () => null,
      } as SocketLike,
      purpose,
      teamId,
      teamsIn(dir), // Read again, as after a restart.
    )

    return { sent, stream, closed: () => closed }
  }
  const runs = (purpose: StreamPurpose, teamId?: string) => {
    const { sent, stream } = plain(purpose, teamId)

    stream?.send('ls')

    return sent.length === 1
  }

  assert.deepEqual([runs('exec', 'team-1'), runs('exec')], [true, true])
  await computer('exec', call('exec', { command: 'ls' }), teamsIn(dir)).ask('')
  const purposes: StreamPurpose[] = [
    ...(['exec', 'terminal', 'cua', 'browser', 'upload', 'download'] as const),
    ...(['file', 'attachments', 'vnc', 'browserView'] as const),
  ]

  for (const purpose of purposes)
    assert.deepEqual(
      [runs(purpose, 'team-1'), runs(purpose), runs(purpose, 'team-2')],
      [false, false, true],
      purpose,
    )
  // Adding a computer to a person's vault prints a public key, and no agent asks for it.
  const { sent, stream, closed } = plain('exec', 'team-1')

  stream?.send('nuphos vault keygen --user u_1-a')
  assert.deepEqual([sent.length, closed()], [1, false])
  stream?.send('nuphos vault keygen --user u_1; rm -r notes')
  assert.deepEqual([sent.length, closed()], [1, true])
})

test('once this computer learns that a team encrypts, what it has open for it closes', () => {
  // A screen, and a command that is still running: nothing it says after that leaves.
  for (const purpose of ['vnc', 'exec'] as const) {
    const listeners: ((event: SocketEvent) => void)[] = []
    const heard: unknown[] = []
    let encrypted = false
    let closed = 0
    const stream = plainTool(
      {
        readyState: 1,
        send: () => null,
        close: () => closed++,
        addEventListener: (type, listener) => {
          if (type === 'message') listeners.push(listener)
        },
      } as SocketLike,
      purpose,
      'team-1',
      sealedTeams(
        async () => held,
        folder(),
        () => DEVICE,
        () => encrypted,
      ),
    )

    stream?.addEventListener('message', ({ data }) => heard.push(data))
    for (const listener of listeners) listener({ data: 'before' })
    encrypted = true
    for (const listener of listeners) listener({ data: 'after' })
    assert.deepEqual([heard, closed], [['before'], 1], purpose)
  }
})

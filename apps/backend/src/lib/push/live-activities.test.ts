import { beforeEach, describe, expect, test } from 'bun:test'

import {
  LIVE_ACTIVITY_RETRY_MS,
  liveActivityPhase,
  recordLiveActivityState,
  registerLiveActivityToken,
} from './live-activities'
import { isActive } from './live-activity-card'
import {
  forgetLiveActivityToken,
  LIVE_ACTIVITY_IDLE_S,
  LIVE_ACTIVITY_OFFLINE_S,
  sweepIdleLiveActivities,
} from './live-activity-idle'
import { devicesShowingSession } from './live-activity-quiet'

import type { ApnsRequest, ApnsResponse } from './apns'
import type { PendingLiveActivityRow, PushDevice } from './devices'
import type {
  LiveActivityDeps,
  LiveActivityPhase,
  LiveActivitySession,
  LiveActivityStore,
  LiveActivityToken,
} from './live-activities'
import type { PushConversation } from './notification-identity'
import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'

let sessions: Map<string, LiveActivitySession>
let sent: ApnsRequest[]
let responses: Record<string, ApnsResponse | Error>
let scheduled: { work: () => void; delayMs: number }[]
let clock: number
let conversations: Record<string, PushConversation>
let devices: Record<string, PushDevice[]>
let starts: Map<string, { pending: PendingLiveActivityRow[] }>

const token = (name: string): LiveActivityToken => ({
  token: name,
  userId: 'viewer',
  environment: 'production',
})
const row = (title: string) => ({ teamId: 'team-1', title })
const tokensOf = (sessionId: string) => sessions.get(sessionId)?.tokens.map((t) => t.token) ?? []
const copy = (s: LiveActivitySession) => ({ ...s, tokens: [...s.tokens] })
const card = (rows: [string, string, LiveActivityPhase][], active: number, more = 0) => ({
  sessions: rows.map(([id, title, phase]) => ({ id, teamId: 'team-1', title, phase })),
  more,
  active,
})
const runtime = (
  state: SessionExecutionState['state'],
  extra: Partial<SessionExecutionState> = {},
) => ({ schemaVersion: 2, state, ...extra }) as SessionExecutionState
const RUNNING = runtime('active', { phase: 'running_tools' })
const APPROVAL = runtime('active', {
  phase: 'waiting_for_input',
  requests: [{ waitId: 'w', kind: 'agent-permission', createdAt: 1 }],
})
const IDLE = runtime('idle', { phase: 'idle' })
const record = (sessionId: string, state: SessionExecutionState) =>
  recordLiveActivityState(deps, sessionId, state)
const contentOf = (deviceToken: string) =>
  (sent.findLast((r) => r.deviceToken === deviceToken)?.payload as { aps: Record<string, unknown> })
    .aps

// Mirrors the Mongo store: a session changes only when its phase does, and
// newer writes sort first.
const store: LiveActivityStore = {
  async setPhase(sessionId, phase) {
    const current = sessions.get(sessionId) ?? { sessionId, tokens: [], updatedAt: new Date(0) }

    if (current.phase === phase) return null
    const next = { ...current, phase, updatedAt: new Date(++clock) }

    sessions.set(sessionId, next)

    return copy(next)
  },
  async addToken(sessionId, added, cardRow) {
    const current = sessions.get(sessionId) ?? { sessionId, tokens: [], updatedAt: new Date(0) }
    const next = {
      ...current,
      ...cardRow,
      tokens: [
        ...current.tokens.filter((t) => t.token !== added.token),
        { ...added, registeredAt: added.registeredAt ?? new Date(100_000) },
      ],
      updatedAt: new Date(++clock),
    }

    sessions.set(sessionId, next)

    return copy(next)
  },
  async removeToken(removed) {
    for (const s of sessions.values()) s.tokens = s.tokens.filter((t) => t.token !== removed)
  },
  async get(sessionId) {
    const current = sessions.get(sessionId)

    return current ? copy(current) : null
  },
  async forToken(listed) {
    return [...sessions.values()]
      .filter((s) => s.tokens.some((t) => t.token === listed))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map(copy)
  },
  async idleTokens(before) {
    const tokens = [...sessions.values()]
      .filter((s) => s.phase && !isActive(s.phase) && s.updatedAt < before)
      .flatMap((s) => s.tokens)

    return [...new Map(tokens.map((t) => [t.token, t])).values()]
  },
  async tokensForUser(userId) {
    const tokens = [...sessions.values()]
      .flatMap((s) => s.tokens)
      .filter((t) => t.userId === userId)

    return [...new Map(tokens.map((t) => [t.token, t])).values()]
  },
}

const deps: LiveActivityDeps = {
  credentials: () => ({
    keyId: 'K',
    teamId: 'T',
    bundleId: 'ai.nuphos.ios',
    privateKey: 'unused',
    environment: 'production',
  }),
  liveActivities: store,
  send: async (_credentials, request) => {
    sent.push(request)
    const response = responses[request.deviceToken]

    if (response instanceof Error) throw response

    return response ?? { status: 200 }
  },
  conversation: async (sessionId) => conversations[sessionId] ?? null,
  canRead: async (_conversation, userId) => userId !== 'outsider',
  devices: async (userId) => devices[userId] ?? [],
  startCard: async (userId, deviceId, pending) => {
    const key = `${userId}/${deviceId}`
    const current = starts.get(key)

    if (!current) {
      starts.set(key, { pending: [pending] })

      return true
    }
    if (!current.pending.some((p) => p.sessionId === pending.sessionId))
      current.pending.push(pending)

    return false
  },
  pendingRows: async (userId, deviceId) => {
    const key = `${userId}/${deviceId}`
    const pending = starts.get(key)?.pending ?? []

    starts.delete(key)

    return pending
  },
  now: () => 100_000,
  schedule: (work, delayMs) => {
    scheduled.push({ work, delayMs })
  },
}

async function runScheduled() {
  const pending = scheduled

  scheduled = []
  for (const { work } of pending) work()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(async () => {
  sessions = new Map()
  sent = []
  responses = {}
  scheduled = []
  clock = 0
  conversations = {}
  devices = {}
  starts = new Map()
  await store.addToken('session-1', token('la-1'), row('One'))
  await store.addToken('session-1', token('la-2'), row('One'))
  await store.addToken('session-2', token('la-other'), row('Two'))
})

describe('liveActivityPhase', () => {
  test('is the status the app shows for the runtime state', () => {
    expect(liveActivityPhase(RUNNING)).toBe('running')
    expect(liveActivityPhase(runtime('active', { phase: 'resume_pending' }))).toBe('running')
    expect(liveActivityPhase(runtime('idle', { phase: 'background_tools' }))).toBe('running')
    expect(liveActivityPhase(APPROVAL)).toBe('approval')
    expect(liveActivityPhase(runtime('active', { phase: 'resume_disconnected' }))).toBe('stopped')
    for (const phase of ['idle', 'failed', 'cancelled']) {
      expect(liveActivityPhase(runtime('idle', { phase }))).toBe('done')
    }
    expect(liveActivityPhase(runtime('dormant'))).toBe('done')
  })

  test('an unreachable or unreadable runtime is unavailable', () => {
    expect(liveActivityPhase(runtime('disconnected'))).toBe('unavailable')
    expect(liveActivityPhase(runtime('unsupported'))).toBe('unavailable')
    expect(liveActivityPhase({ state: 'idle' })).toBe('unavailable')
  })
})

describe('Live Activity pushes', () => {
  test('an idle card stays up for the next turn and ends after its idle window', async () => {
    await record('session-1', IDLE)

    expect(sent.map((r) => r.deviceToken)).toEqual(['la-1', 'la-2'])
    expect(sent[0]).toEqual({
      deviceToken: 'la-1',
      environment: 'production',
      pushType: 'liveactivity',
      priority: 5,
      payload: {
        aps: {
          timestamp: 100,
          event: 'update',
          'content-state': card([['session-1', 'One', 'done']], 0),
          'stale-date': 100 + LIVE_ACTIVITY_IDLE_S,
        },
      },
    })
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
    expect(scheduled.map((s) => s.delayMs)).toEqual([
      LIVE_ACTIVITY_IDLE_S * 1000,
      LIVE_ACTIVITY_IDLE_S * 1000,
    ])

    sent = []
    await runScheduled()
    expect(contentOf('la-1')).toEqual({
      timestamp: 100,
      event: 'end',
      'content-state': card([['session-1', 'One', 'done']], 0),
      'dismissal-date': 40,
    })
    expect(tokensOf('session-1')).toEqual([])
    expect(tokensOf('session-2')).toEqual(['la-other'])
  })

  test('a restart that lost the end timer still ends the idle card', async () => {
    await record('session-1', IDLE)
    scheduled = [] // the timers died with the process
    sent = []

    await sweepIdleLiveActivities({ ...deps, now: () => 100_000 })
    expect(sent).toEqual([])

    await sweepIdleLiveActivities({ ...deps, now: () => (LIVE_ACTIVITY_IDLE_S + 10) * 1000 })
    expect(sent.map((r) => r.deviceToken).sort((a, b) => a.localeCompare(b))).toEqual([
      'la-1',
      'la-2',
    ])
    expect(contentOf('la-1')).toMatchObject({
      event: 'end',
      'dismissal-date': LIVE_ACTIVITY_IDLE_S + 10 - 60,
    })
    expect(tokensOf('session-1')).toEqual([])
    expect(tokensOf('session-2')).toEqual(['la-other'])
  })

  test('the sweep leaves a card with a running conversation alone', async () => {
    await record('session-1', IDLE)
    await store.addToken('session-3', token('la-1'), row('Three'))
    await record('session-3', RUNNING)
    sent = []

    await sweepIdleLiveActivities({ ...deps, now: () => (LIVE_ACTIVITY_IDLE_S + 10) * 1000 })
    expect(sent.map((r) => r.deviceToken)).not.toContain('la-1')
  })

  test('a turn starting within the idle window keeps the card', async () => {
    await record('session-1', IDLE)
    await record('session-1', RUNNING)
    sent = []
    await runScheduled()

    expect(sent).toEqual([])
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
  })

  test('an idle end APNs rejects keeps the token; its stale date still applies', async () => {
    await record('session-1', IDLE)
    responses = { 'la-1': { status: 429 }, 'la-2': { status: 410, reason: 'Unregistered' } }
    await runScheduled()

    expect(tokensOf('session-1')).toEqual(['la-1'])
    expect(scheduled).toEqual([])
  })

  test('a lost runtime connection shows Unavailable without ending the card', async () => {
    await record('session-1', RUNNING)
    sent = []
    await record('session-1', { state: 'disconnected' })

    expect(contentOf('la-1')).toEqual({
      timestamp: 100,
      event: 'update',
      'content-state': card([['session-1', 'One', 'unavailable']], 0),
      'stale-date': 100 + LIVE_ACTIVITY_OFFLINE_S,
    })
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
    expect(scheduled[0]?.delayMs).toBe(LIVE_ACTIVITY_OFFLINE_S * 1000)

    await record('session-1', RUNNING)
    expect(contentOf('la-1')).toEqual({
      timestamp: 100,
      event: 'update',
      'content-state': card([['session-1', 'One', 'running']], 1),
    })
  })

  test('only a phase change is pushed', async () => {
    await record('session-1', RUNNING)
    await record('session-1', runtime('active', { phase: 'thinking' }))

    expect(sent.map((r) => r.deviceToken)).toEqual(['la-1', 'la-2'])
  })

  test('one card lists all its conversations and goes idle only with the last', async () => {
    await store.addToken('session-2', token('la-1'), row('Two'))
    await record('session-1', IDLE)

    expect(contentOf('la-1')).toEqual({
      timestamp: 100,
      event: 'update',
      'content-state': card(
        [
          ['session-1', 'One', 'done'],
          ['session-2', 'Two', 'running'],
        ],
        1,
      ),
    })
    expect(contentOf('la-2')).toMatchObject({ 'stale-date': 100 + LIVE_ACTIVITY_IDLE_S })
    expect(tokensOf('session-2')).toEqual(['la-other', 'la-1'])

    await record('session-2', runtime('active', { phase: 'resume_disconnected' }))

    expect(contentOf('la-1')).toEqual({
      timestamp: 100,
      event: 'update',
      'content-state': card(
        [
          ['session-2', 'Two', 'stopped'],
          ['session-1', 'One', 'done'],
        ],
        0,
      ),
      'stale-date': 100 + LIVE_ACTIVITY_IDLE_S,
    })
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
  })

  test('shows the three newest conversations and counts the rest', async () => {
    for (const id of ['a', 'b', 'c', 'd']) await store.addToken(id, token('la-1'), row(id))
    await record('c', APPROVAL)

    expect(contentOf('la-1')).toMatchObject({
      event: 'update',
      'content-state': card(
        [
          ['c', 'c', 'approval'],
          ['d', 'd', 'running'],
          ['b', 'b', 'running'],
        ],
        5,
        2,
      ),
    })
  })

  test('an approval updates the card and keeps its token', async () => {
    await record('session-1', APPROVAL)

    expect(sent[0]?.payload).toEqual({
      aps: {
        timestamp: 100,
        event: 'update',
        'content-state': card([['session-1', 'One', 'approval']], 1),
      },
    })
    expect(sent[0]?.priority).toBe(10)
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
  })

  test('a running update goes at priority 5 and never alerts', async () => {
    await record('session-1', RUNNING)

    expect(sent.length).toBeGreaterThan(0)
    for (const request of sent) {
      expect(request.priority).toBe(5)
      expect((request.payload as { aps: Record<string, unknown> }).aps.alert).toBeUndefined()
    }
  })

  test('a throttled or failed update keeps the token and is retried until it lands', async () => {
    responses = { 'la-1': { status: 429, reason: 'TooManyRequests' }, 'la-2': new Error('reset') }
    await record('session-1', IDLE)

    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
    expect(scheduled.map((s) => s.delayMs)).toEqual([LIVE_ACTIVITY_RETRY_MS[0]!])

    responses = { 'la-2': { status: 503 } }
    sent = []
    await runScheduled()
    expect(sent.map((r) => r.deviceToken)).toEqual(['la-1', 'la-2'])
    expect(contentOf('la-1')).toMatchObject({
      event: 'update',
      'content-state': card([['session-1', 'One', 'done']], 0),
    })
    // la-1 landed and waits out its idle window; la-2 is retried.
    expect(scheduled.map((s) => s.delayMs).sort((a, b) => a - b)).toEqual([
      LIVE_ACTIVITY_RETRY_MS[1]!,
      LIVE_ACTIVITY_IDLE_S * 1000,
    ])
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
  })

  test('gives up after the last retry without dropping the token', async () => {
    responses = { 'la-1': { status: 500 }, 'la-2': { status: 500 } }
    await record('session-1', IDLE)
    for (const _ of LIVE_ACTIVITY_RETRY_MS) await runScheduled()

    expect(scheduled).toEqual([])
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])
  })

  test('a retry never overwrites a newer phase', async () => {
    responses = { 'la-1': { status: 503 } }
    await record('session-1', IDLE)

    responses = {}
    await record('session-1', RUNNING)
    sent = []
    await runScheduled()

    expect(sent).toEqual([])
    expect(sessions.get('session-1')?.phase).toBe('running')
  })

  test('a retry skips a token that was removed meanwhile', async () => {
    responses = { 'la-1': { status: 429 }, 'la-2': { status: 429 } }
    await record('session-1', APPROVAL)
    await store.removeToken('la-2')
    responses = {}
    sent = []
    await runScheduled()

    expect(sent.map((r) => r.deviceToken)).toEqual(['la-1'])
  })

  test('drops a token APNs says is dead from every conversation', async () => {
    await store.addToken('session-2', token('la-1'), row('Two'))
    responses = { 'la-1': { status: 410, reason: 'Unregistered' } }
    await record('session-1', APPROVAL)

    expect(tokensOf('session-1')).toEqual(['la-2'])
    expect(tokensOf('session-2')).toEqual(['la-other'])
    expect(scheduled).toEqual([])
  })

  test('is a no-op without APNs credentials', async () => {
    await recordLiveActivityState({ ...deps, credentials: () => null }, 'session-1', IDLE)

    expect(sent).toEqual([])
  })

  test('forgets a dismissed card only for the user who owns it', async () => {
    await forgetLiveActivityToken(deps, 'someone-else', 'la-1')
    expect(tokensOf('session-1')).toEqual(['la-1', 'la-2'])

    await forgetLiveActivityToken(deps, 'viewer', 'la-1')
    expect(tokensOf('session-1')).toEqual(['la-2'])
  })

  test('a conversation without activities only keeps its phase', async () => {
    await record('session-9', IDLE)

    expect(sessions.get('session-9')?.phase).toBe('done')
    expect(sent).toEqual([])
  })
})

describe('Live Activities for watched conversations', () => {
  const phone = (userId: string, deviceId: string, start: string): PushDevice => ({
    userId,
    token: `device-${deviceId}`,
    deviceId,
    platform: 'ios',
    environment: 'production',
    liveActivityStartToken: start,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  })

  beforeEach(() => {
    conversations['session-5'] = {
      userId: 'viewer',
      teamId: 'team-1',
      title: 'Five',
      watcherIds: ['viewer', 'teammate', 'outsider'],
    }
  })

  test("a watched conversation that starts running joins the watcher's card", async () => {
    await record('session-5', RUNNING)

    expect(tokensOf('session-5')).toEqual(['la-1', 'la-2', 'la-other'])
    expect(contentOf('la-1')).toMatchObject({
      event: 'update',
      'content-state': card(
        [
          ['session-5', 'Five', 'running'],
          ['session-1', 'One', 'running'],
        ],
        2,
      ),
    })
  })

  test('a phone without a card gets one started over APNs', async () => {
    devices.teammate = [phone('teammate', 'phone-t', 'start-t')]
    devices.outsider = [phone('outsider', 'phone-o', 'start-o')]
    await record('session-5', RUNNING)

    expect(sent.map((r) => r.deviceToken)).not.toContain('start-o')
    expect(sent.find((r) => r.deviceToken === 'start-t')).toEqual({
      deviceToken: 'start-t',
      environment: 'production',
      pushType: 'liveactivity',
      priority: 5,
      payload: {
        aps: {
          timestamp: 100,
          event: 'start',
          'attributes-type': 'TurnActivityAttributes',
          attributes: {},
          'content-state': card([['session-5', 'Five', 'running']], 1),
          // iOS drops a start without one; see `join` in live-activities.ts.
          alert: { title: 'Five', body: 'Running' },
        },
      },
    })
  })

  test("an end-to-end encrypted team's card names no conversation", async () => {
    devices.teammate = [phone('teammate', 'phone-t', 'start-t')]
    await recordLiveActivityState({ ...deps, previews: async () => false }, 'session-5', RUNNING)

    expect(contentOf('start-t')).toMatchObject({
      'content-state': card([['session-5', 'Nuphos', 'running']], 1),
      alert: { title: 'Nuphos', body: 'Running' },
    })
  })

  test("a started card shows the phone's app icon", async () => {
    devices.teammate = [{ ...phone('teammate', 'phone-t', 'start-t'), appIcon: 'C2' }]
    await record('session-5', RUNNING)

    expect(contentOf('start-t')['content-state']).toEqual({
      ...card([['session-5', 'Five', 'running']], 1),
      icon: 'C2',
    })
  })

  test('an update shows the app icon of the phone it goes to', async () => {
    devices.viewer = [{ ...phone('viewer', 'phone-v', 'start-v'), appIcon: 'A' }]
    await registerLiveActivityToken(
      deps,
      'session-5',
      { ...token('la-v'), deviceId: 'phone-v' },
      row('Five'),
      APPROVAL,
    )

    expect(contentOf('la-v')['content-state']).toMatchObject({ icon: 'A' })
  })

  test('a phone whose card is listed, or still running, is not started again', async () => {
    devices.viewer = [phone('viewer', 'phone-v', 'start-v')]
    await store.addToken('session-1', { ...token('la-v'), deviceId: 'phone-v' }, row('One'))
    await record('session-5', RUNNING)
    await record('session-5', runtime('active', { phase: 'thinking' }))

    expect(sent.map((r) => r.deviceToken)).not.toContain('start-v')
    expect(tokensOf('session-5')).toContain('la-v')
  })

  test('the next turn reuses an idle card instead of starting one', async () => {
    devices.viewer = [phone('viewer', 'phone-v', 'start-v')]
    await store.addToken('session-1', { ...token('la-v'), deviceId: 'phone-v' }, row('One'))
    await record('session-1', IDLE)
    await record('session-5', RUNNING)
    sent = []
    await runScheduled()

    expect(sent).toEqual([])
    expect(tokensOf('session-5')).toContain('la-v')
    expect(tokensOf('session-1')).toContain('la-v')
  })

  test('a card swiped away while the app was closed gets a new one for the next turn', async () => {
    devices.viewer = [phone('viewer', 'phone-v', 'start-v')]
    await store.addToken('session-1', { ...token('la-v'), deviceId: 'phone-v' }, row('One'))
    await record('session-1', IDLE)
    responses = { 'la-v': { status: 410, reason: 'Unregistered' } }
    await record('session-5', RUNNING)

    expect(tokensOf('session-5')).not.toContain('la-v')
    expect(sent.find((r) => r.deviceToken === 'start-v')?.payload).toMatchObject({
      aps: { event: 'start', 'content-state': card([['session-5', 'Five', 'running']], 1) },
    })
  })

  test('a card older than its iOS lifetime gets a new one instead', async () => {
    devices.viewer = [phone('viewer', 'phone-v', 'start-v')]
    await store.addToken(
      'session-1',
      { ...token('la-old'), deviceId: 'phone-v', registeredAt: new Date(100_000 - 9 * 3600_000) },
      row('One'),
    )
    await record('session-5', RUNNING)

    expect(tokensOf('session-5')).not.toContain('la-old')
    expect(sent.map((r) => r.deviceToken)).toContain('start-v')
  })

  test('a phone waiting for its started card gets no second one; the card picks up what ran meanwhile', async () => {
    devices.teammate = [phone('teammate', 'phone-t', 'start-t')]
    conversations['session-6'] = { ...conversations['session-5']!, title: 'Six' }
    await record('session-5', RUNNING)
    await record('session-5', APPROVAL)
    await record('session-5', RUNNING)
    await record('session-6', RUNNING)

    expect(sent.filter((r) => r.deviceToken === 'start-t')).toHaveLength(1)

    sent = []
    await registerLiveActivityToken(
      deps,
      'session-5',
      { token: 'la-t', userId: 'teammate', environment: 'production', deviceId: 'phone-t' },
      row('Five'),
      RUNNING,
    )

    expect(tokensOf('session-6')).toEqual(['la-1', 'la-2', 'la-other', 'la-t'])
    expect(contentOf('la-t')).toMatchObject({
      event: 'update',
      'content-state': { more: 0, active: 2 },
    })
  })

  test('a watched Bot that runs joins no card and starts none; its pushes still alert', async () => {
    devices.viewer = [phone('viewer', 'phone-v', 'start-v')]
    devices.teammate = [phone('teammate', 'phone-t', 'start-t')]
    await store.addToken('session-1', { ...token('la-v'), deviceId: 'phone-v' }, row('One'))
    conversations['bot-1'] = {
      ...conversations['session-5']!,
      title: 'Triage',
      avatar: '02-leonardo',
    }
    await record('bot-1', RUNNING)
    await record('bot-1', APPROVAL)
    await record('bot-1', IDLE)

    expect(sent).toEqual([])
    expect(tokensOf('bot-1')).toEqual([])
    // Off every card, the Bot's chat push is never made quiet (#5467).
    const shown = { liveActivities: store, now: deps.now }

    expect(await devicesShowingSession(shown, 'viewer', 'bot-1')).toEqual(new Set())
    await record('session-5', RUNNING)
    expect(await devicesShowingSession(shown, 'viewer', 'session-5')).toEqual(new Set(['phone-v']))
  })

  test('a watched Bot sub-task (direct or nested) joins no card and starts none (#7276)', async () => {
    devices.viewer = [phone('viewer', 'phone-v', 'start-v')]
    await store.addToken('session-1', { ...token('la-v'), deviceId: 'phone-v' }, row('One'))
    conversations['bot-1'] = {
      ...conversations['session-5']!,
      title: 'Ops Bot',
      avatar: '02-leonardo',
    }
    conversations['sub-1'] = {
      ...conversations['session-5']!,
      title: 'Child task',
      parentSessionId: 'bot-1',
    }
    conversations['sub-2'] = {
      ...conversations['session-5']!,
      title: 'Grandchild task',
      parentSessionId: 'sub-1',
    }

    for (const id of ['sub-1', 'sub-2']) {
      await record(id, RUNNING)
      await record(id, APPROVAL)
      await record(id, IDLE)
    }

    expect(sent).toEqual([])
    expect(tokensOf('sub-1')).toEqual([])
    expect(tokensOf('sub-2')).toEqual([])
  })

  test('a conversation that stops running joins no card', async () => {
    devices.teammate = [phone('teammate', 'phone-t', 'start-t')]
    await record('session-5', IDLE)

    expect(sent).toEqual([])
    expect(tokensOf('session-5')).toEqual([])
  })
})

describe('Live Activity registration', () => {
  test('a runtime that went idle before the token arrived shows done and starts the idle window', async () => {
    await registerLiveActivityToken(deps, 'session-3', token('late'), row('Three'), IDLE)

    expect(sent.map((r) => r.deviceToken)).toEqual(['late'])
    expect(contentOf('late')).toMatchObject({
      event: 'update',
      'content-state': card([['session-3', 'Three', 'done']], 0),
      'stale-date': 100 + LIVE_ACTIVITY_IDLE_S,
    })
    expect(scheduled.map((s) => s.delayMs)).toEqual([LIVE_ACTIVITY_IDLE_S * 1000])
  })

  test('a running runtime keeps the card running; an unknown one pushes nothing', async () => {
    await registerLiveActivityToken(deps, 'session-3', token('new'), row('Three'), RUNNING)
    expect(contentOf('new')).toMatchObject({
      event: 'update',
      'content-state': card([['session-3', 'Three', 'running']], 1),
    })

    sent = []
    await registerLiveActivityToken(deps, 'session-4', token('new'), row('Four'), null)
    expect(sent).toEqual([])
    expect(tokensOf('session-3')).toEqual(['new'])
  })

  test("an end-to-end encrypted team's registered row names no conversation, then or later", async () => {
    const hidden = { ...deps, previews: () => Promise.resolve(false) }

    await registerLiveActivityToken(hidden, 'session-3', token('new'), row('Three'), RUNNING)
    expect(contentOf('new')).toMatchObject({
      'content-state': card([['session-3', 'Nuphos', 'running']], 1),
    })

    await recordLiveActivityState(hidden, 'session-3', IDLE)
    expect(contentOf('new')).toMatchObject({
      'content-state': card([['session-3', 'Nuphos', 'done']], 0),
    })
  })

  test('a second phone joins a conversation already waiting for approval', async () => {
    await record('session-1', APPROVAL)
    sent = []
    await registerLiveActivityToken(deps, 'session-1', token('la-3'), row('One'), APPROVAL)

    expect(sent.map((r) => r.deviceToken)).toEqual(['la-3'])
    expect(contentOf('la-3')).toMatchObject({ event: 'update' })
  })
})

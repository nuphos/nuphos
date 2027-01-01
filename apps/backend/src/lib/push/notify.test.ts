import { generateKeyPairSync } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { isHumanWake } from '@/lib/agent/turn-runner'

import { SESSION_COALESCE_MS, USER_PUSHES_PER_MINUTE } from './admit'
import { sendApns, setApnsTransportForTests } from './apns'
import { BADGE_DEBOUNCE_MS, createTurnNotifier } from './notify'

import type { ApnsCredentials, ApnsRequest, ApnsResponse } from './apns'
import type { PushDevice, PushDeviceStore } from './devices'
import type { FcmRequest } from './fcm'
import type { PushConversation } from './notification-identity'
import type { NotifiableRun, TurnNotifierDeps } from './notify'

const credentials: ApnsCredentials = {
  keyId: 'K',
  teamId: 'T',
  bundleId: 'ai.nuphos.ios',
  privateKey: 'unused',
  environment: 'production',
}
const frame = (payload: Record<string, unknown>) => `data: ${JSON.stringify(payload)}\n\n`
// The turn-end path is exercised through the real sender, so its key must sign.
const signingKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const signingCredentials: ApnsCredentials = {
  ...credentials,
  privateKey: signingKey.privateKey.export({ type: 'pkcs8', format: 'pem' }),
}
const finishedFrames = [
  frame({ type: 'text-delta', id: 't', delta: 'All done.' }),
  frame({ type: 'atlas-turn-complete', finishReason: 'stop' }),
  frame({ type: 'atlas-stream-done' }),
]

function device(token: string, userId = 'user-1'): PushDevice {
  return {
    userId,
    token,
    deviceId: `device-${token}`,
    platform: 'ios',
    environment: 'sandbox',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }
}

function run(overrides: Partial<NotifiableRun> = {}): NotifiableRun {
  return {
    userId: 'owner-1',
    sessionId: 'session-1',
    createdAt: 1_000,
    frames: finishedFrames,
    abortController: { signal: { aborted: false } },
    trace: { userId: 'user-1', teamId: 'team-1' },
    ...overrides,
  }
}

let devices: PushDevice[]
let removed: string[]
let sent: ApnsRequest[]
let responses: Record<string, ApnsResponse>
let now: number
let configured: boolean
let planNumber: number | null
let unread: number
let scheduled: { work: () => void; delayMs: number }[]
let watchers: Record<string, string[]>
let lostAccess: string[]

function notifier(overrides: Partial<TurnNotifierDeps> = {}) {
  const store: PushDeviceStore = {
    register: async () => {},
    unregister: async () => {},
    listForUser: async (userId) => devices.filter((d) => d.userId === userId),
    removeToken: async (token) => {
      removed.push(token)
    },
  }

  return createTurnNotifier({
    credentials: () => (configured ? credentials : null),
    devices: store,
    send: async (_credentials, request) => {
      sent.push(request)

      return responses[request.deviceToken] ?? { status: 200 }
    },
    conversation: async (sessionId) => ({
      userId: 'owner-1',
      title: 'Clear the cache',
      teamId: 'team-from-doc',
      watcherIds: watchers[sessionId] ?? ['user-1'],
    }),
    proposedPlanNumber: async () => planNumber,
    unreadCount: async () => unread,
    canRead: async (_conversation, userId) => !lostAccess.includes(userId),
    schedule: (work, delayMs) => {
      scheduled.push({ work, delayMs })
    },
    now: () => now,
    ...overrides,
  })
}

beforeEach(() => {
  devices = [device('aa'), device('bb')]
  removed = []
  sent = []
  responses = {}
  now = 100_000
  configured = true
  planNumber = null
  unread = 3
  scheduled = []
  watchers = {}
  lostAccess = []
})

afterEach(() => {
  setApnsTransportForTests(null)
})

describe('turn notifier', () => {
  test("a Bot's push opens the Bot chat; its sub-tasks never push; other Tasks open themselves", async () => {
    const bot = {
      userId: 'owner-1',
      title: 'Bot',
      teamId: 'team-1',
      watcherIds: ['user-1'],
      avatar: '07-ada',
    }
    const task = { userId: 'owner-1', title: 'Task', teamId: 'team-1', watcherIds: ['user-1'] }
    const docs: Record<string, PushConversation> = {
      'bot-1': bot,
      'task-1': { ...task, parentSessionId: 'bot-1' },
      'task-2': { ...task, parentSessionId: 'task-1' },
      'task-3': task,
      'chat-1': { ...task, kind: 'channel', parentSessionId: 'bot-1' },
    }
    const lookup = async (id: string) => docs[id] ?? null
    const ended = async (id: string) => {
      sent = []
      await notifier({ conversation: lookup }).runEnded({ ...run(), sessionId: id })

      return sent[0]?.payload
    }

    expect(await ended('bot-1')).toMatchObject({ sessionId: 'bot-1', botId: 'bot-1' })
    expect(await ended('task-1')).toBeUndefined()
    expect(await ended('task-2')).toBeUndefined()
    expect(await ended('task-3')).not.toHaveProperty('botId')
    expect(await ended('chat-1')).not.toHaveProperty('botId')
  })

  test('APNs receives the original Bot face/runtime, while Tasks and denied nudges do not', async () => {
    const conversation = {
      userId: 'owner-1',
      title: 'Bot',
      teamId: 'team-1',
      watcherIds: ['user-1'],
      avatar: '07-ada',
      agentRuntime: 'grok',
    }

    await notifier({ conversation: async () => conversation }).runEnded(run())
    expect(sent[0]?.payload.agentIdentity).toEqual({
      isBot: true,
      avatar: '07-ada',
      provider: 'grok',
    })
    expect(sent[0]?.payload.sessionId).toBe('session-1')
    sent = []
    await notifier().runEnded(run())
    expect(sent[0]?.payload.agentIdentity).toEqual({ isBot: false })
    sent = []
    await notifier({ conversation: async () => conversation }).nudge('user-1', {
      sessionId: 'session-1',
      title: 'Read this',
      body: 'Hello',
    })
    expect(sent[0]?.payload.agentIdentity).toEqual({
      isBot: true,
      avatar: '07-ada',
      provider: 'grok',
    })
    sent = []
    await notifier({ conversation: async () => conversation, canRead: async () => false }).nudge(
      'user-1',
      { sessionId: 'session-1', title: 'Read this', body: 'Hello' },
    )
    expect(sent[0]?.payload).not.toHaveProperty('agentIdentity')
    expect(sent[0]?.payload).not.toHaveProperty('sessionId')
  })

  test('sends the finished answer to every device of each user watching the session', async () => {
    await notifier().runEnded(run())

    expect(sent.map((r) => r.deviceToken)).toEqual(['aa', 'bb'])
    expect(sent[0]).toMatchObject({
      environment: 'sandbox',
      collapseId: 'session-1',
      payload: {
        accountId: 'user-1',
        aps: {
          alert: { title: 'Clear the cache', body: 'All done.' },
          badge: 3,
          sound: 'default',
          'thread-id': 'session-1',
          category: 'REPLY',
          'mutable-content': 1,
        },
        sessionId: 'session-1',
        teamId: 'team-1',
      },
    })
  })

  test('reaches a teammate watching the session, not an initiator who is not', async () => {
    devices = [device('mine'), device('theirs', 'user-2')]
    watchers['session-1'] = ['user-2']
    await notifier().runEnded(run())

    expect(sent.map((r) => r.deviceToken)).toEqual(['theirs'])
  })

  test('skips a watcher who can no longer read the session', async () => {
    devices = [device('mine'), device('theirs', 'user-2')]
    watchers['session-1'] = ['user-1', 'user-2']
    lostAccess = ['user-2']
    await notifier().runEnded(run())

    expect(sent.map((r) => r.deviceToken)).toEqual(['mine'])
  })

  test('is a no-op without APNs credentials', async () => {
    configured = false
    await notifier().runEnded(run())

    expect(sent).toEqual([])
  })

  test('skips unwatched sessions, silent pauses and user stops', async () => {
    const n = notifier()

    watchers['s-unwatched'] = []
    await n.runEnded(run({ sessionId: 's-unwatched' }))
    await n.runEnded(
      run({
        sessionId: 's-pause',
        frames: [frame({ type: 'atlas-turn-paused', reason: 'model-silence' })],
      }),
    )
    await n.runEnded(
      run({
        sessionId: 's-stop',
        abortController: { signal: { aborted: true } },
        frames: [frame({ type: 'atlas-turn-paused', reason: 'stream-ended-without-result' })],
      }),
    )

    expect(sent).toEqual([])
  })

  test('skips a finished turn that only channel posts started, but not its failure', async () => {
    const n = notifier()

    await n.runEnded(run({ channelWoken: true }))
    expect(sent).toEqual([])

    await n.runEnded(
      run({
        channelWoken: true,
        frames: [frame({ type: 'error', errorText: 'Provider failed' })],
      }),
    )
    expect(sent[0]?.payload).toMatchObject({ aps: { alert: { body: 'Provider failed' } } })
  })

  test('announces a plan proposed during the turn', async () => {
    planNumber = 7
    await notifier().runEnded(run())

    expect(sent[0]?.payload).toMatchObject({
      aps: { alert: { body: 'Plan #7 is waiting for approval' } },
    })
  })

  test('skips a finished turn that only Trigger fires started, but not its failure', async () => {
    const n = notifier()

    await n.runEnded(run({ triggerWoken: true }))
    expect(sent).toEqual([])

    await n.runEnded(
      run({
        triggerWoken: true,
        frames: [frame({ type: 'error', errorText: 'Provider failed' })],
      }),
    )
    expect(sent[0]?.payload).toMatchObject({ aps: { alert: { body: 'Provider failed' } } })
  })

  test('a Trigger turn that opened a decision card still pushes its end', async () => {
    devices = [device('aa')]
    let inputRequests = [
      { status: 'open', askedAt: new Date(500) },
      { status: 'answered', askedAt: new Date(2_000) },
    ]
    const n = notifier({
      conversation: async () => ({ userId: 'owner-1', watcherIds: ['user-1'], inputRequests }),
    })

    // Only a card asked before the turn began, or one already answered: still quiet.
    await n.runEnded(run({ triggerWoken: true }))
    expect(sent).toEqual([])

    inputRequests = [...inputRequests, { status: 'open', askedAt: new Date(1_500) }]
    await n.runEnded(run({ triggerWoken: true }))
    expect(sent[0]?.payload).toMatchObject({ aps: { alert: { body: 'All done.' } } })
  })

  test('a card opened before an approval handoff still makes the resumed end push', async () => {
    devices = [device('aa')]
    const n = notifier({
      conversation: async () => ({
        userId: 'owner-1',
        watcherIds: ['user-1'],
        inputRequests: [{ status: 'open', askedAt: new Date(1_500) }],
      }),
    })

    // The run that took over after the approval began at 3000; the turn began at 1000.
    await n.runEnded(run({ triggerWoken: true, createdAt: 3_000, turnStartedAt: 1_000 }))
    expect(sent[0]?.payload).toMatchObject({ aps: { alert: { body: 'All done.' } } })
  })

  test('a Trigger turn still pushes its approval and plan', async () => {
    devices = [device('aa')]
    const n = notifier()

    await n.runEnded(run({ triggerWoken: true, awaitingAuthorization: true }))
    expect(sent).toHaveLength(1)

    planNumber = 7
    await n.runEnded(run({ sessionId: 's-plan', triggerWoken: true }))
    expect(sent[1]?.payload).toMatchObject({
      aps: { alert: { body: 'Plan #7 is waiting for approval' } },
    })
  })

  test('a Trigger turn carried on by a later run still finds the plan it proposed', async () => {
    devices = [device('aa')]
    const n = notifier({
      proposedPlanNumber: async (_sessionId, _owner, since) => (since.getTime() <= 500 ? 7 : null),
    })

    // Resumed after an approval or a handoff: the run began after the plan, the turn before it.
    await n.runEnded(run({ triggerWoken: true, createdAt: 1_000, turnStartedAt: 500 }))
    expect(sent[0]?.payload).toMatchObject({
      aps: { alert: { body: 'Plan #7 is waiting for approval' } },
    })
  })

  test('pushes a live approval once, not again when the turn parks on it', async () => {
    const n = notifier()
    const gated = run({
      awaitingAuthorization: true,
      frames: [
        frame({ type: 'tool-input-start', toolCallId: 'c1', toolName: 'kubectl delete pod' }),
        frame({ type: 'tool-approval-request', toolCallId: 'c1' }),
      ],
    })

    await n.approvalRequested(gated)
    now += SESSION_COALESCE_MS * 2
    gated.frames = [...gated.frames, frame({ type: 'atlas-turn-complete' })]
    await n.runEnded(gated)

    expect(sent).toHaveLength(2)
    expect(sent[0]?.payload).toMatchObject({
      aps: { alert: { body: 'Waiting for your approval: kubectl delete pod' } },
    })
  })

  test('coalesces a burst on one conversation and caps a user across conversations', async () => {
    const n = notifier()

    await n.runEnded(run())
    await n.runEnded(run())
    expect(sent).toHaveLength(2)

    for (let i = 0; i < USER_PUSHES_PER_MINUTE + 3; i += 1) {
      now += 1
      await n.runEnded(run({ sessionId: `other-${String(i)}` }))
    }
    expect(sent).toHaveLength(2 * USER_PUSHES_PER_MINUTE)
  })

  test('prunes tokens APNs says are dead and keeps the rest', async () => {
    responses = { aa: { status: 410, reason: 'Unregistered' }, bb: { status: 429 } }
    await notifier().runEnded(run())

    expect(removed).toEqual(['aa'])
  })

  test('falls back to the conversation team and first message', async () => {
    await notifier({
      conversation: async () => ({
        userId: 'owner-1',
        title: '',
        firstMessage: 'why is prod slow',
        teamId: 'team-2',
        watcherIds: ['user-1'],
      }),
    }).runEnded(run({ trace: { userId: 'user-1' } }))

    expect(sent[0]?.payload).toMatchObject({
      aps: { alert: { title: 'why is prod slow' } },
      teamId: 'team-2',
    })
  })

  test('a send failure does not stop delivery to the other devices', async () => {
    await notifier({
      send: async (_c, request) => {
        if (request.deviceToken === 'aa') throw new Error('socket hang up')
        sent.push(request)

        return { status: 200 }
      },
    }).runEnded(run())

    expect(sent.map((r) => r.deviceToken)).toEqual(['bb'])
  })

  test('counts the badge only after the turn activity is recorded', async () => {
    let recorded = false

    await notifier({
      unreadCount: () => Promise.resolve(recorded ? 4 : 3),
    }).runEnded(
      run({
        activityRecorded: Promise.resolve().then(() => {
          recorded = true
        }),
      }),
    )

    expect(sent[0]?.payload).toMatchObject({ aps: { badge: 4 } })
  })

  test('a read sends one debounced badge-only update to every device', async () => {
    const n = notifier()

    n.badgeChanged('user-1')
    n.badgeChanged('user-1')
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0]?.delayMs).toBe(BADGE_DEBOUNCE_MS)
    unread = 0
    scheduled[0]?.work()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sent.map((r) => r.payload)).toEqual([
      { accountId: 'user-1', aps: { badge: 0 } },
      { accountId: 'user-1', aps: { badge: 0 } },
    ])
    expect(sent[0]?.collapseId).toBe('badge')
    n.badgeChanged('user-1')
    expect(scheduled).toHaveLength(2)
  })

  test('a badge update is skipped without credentials or devices', async () => {
    configured = false
    notifier().badgeChanged('user-1')
    expect(scheduled).toEqual([])

    configured = true
    devices = []
    const n = notifier()

    n.badgeChanged('user-1')
    scheduled[0]?.work()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sent).toEqual([])
  })

  test('forgets conversations and users once their windows pass', async () => {
    const n = notifier()

    for (let i = 0; i < 5; i += 1) {
      devices.push(device(`u${String(i)}`, `user-${String(i + 10)}`))
      watchers[`s-${String(i)}`] = [`user-${String(i + 10)}`]
      await n.runEnded(run({ sessionId: `s-${String(i)}` }))
    }
    expect(n.trackedKeys()).toBe(10)

    now += 2 * 60_000
    await n.runEnded(run({ sessionId: 'later' }))

    expect(n.trackedKeys()).toBe(2)
  })
})

describe('FCM dispatch', () => {
  test('delivers Android independently when APNs is not configured', async () => {
    configured = false
    devices = [
      {
        ...device('FCM:MixedCase'),
        platform: 'android',
        environment: 'production',
        projectId: 'nuphos-android',
      },
    ]
    const delivered: string[] = []
    const n = notifier({
      fcmProject: () => 'nuphos-android',
      sendFcm: async (_project, request) => {
        delivered.push(request.token)
        expect(request.userId).toBe('user-1')
        expect(request.teamId).toBe('team-1')

        return { status: 200, deadToken: false }
      },
    })

    await n.runEnded(run())
    expect(delivered).toEqual(['FCM:MixedCase'])
    expect(sent).toEqual([])
  })
  test('Android receives the same Bot identity as APNs, and Tasks carry none', async () => {
    const bot = {
      userId: 'owner-1',
      title: 'Bot',
      teamId: 'team-1',
      watcherIds: ['user-1'],
      avatar: '07-ada',
      agentRuntime: 'grok',
    }

    devices = [
      device('ios'),
      { ...device('fcm'), platform: 'android', projectId: 'nuphos-android' },
    ]
    const requests: FcmRequest[] = []
    const n = (conversation?: typeof bot) =>
      notifier({
        ...(conversation ? { conversation: async () => conversation } : {}),
        fcmProject: () => 'nuphos-android',
        sendFcm: async (_project, request) => {
          requests.push(request)

          return { status: 200, deadToken: false }
        },
      })

    await n(bot).runEnded(run())
    expect(requests[0]?.agentIdentity).toEqual({ isBot: true, avatar: '07-ada', provider: 'grok' })
    expect(sent[0]?.payload.agentIdentity).toEqual(requests[0]?.agentIdentity)
    requests.length = 0
    await n().runEnded(run())
    expect(requests[0]?.agentIdentity).toEqual({ isBot: false })
  })
  test('does not send a token belonging to another Firebase project', async () => {
    devices = [{ ...device('wrong'), platform: 'android', projectId: 'another-project' }]
    let calls = 0

    await notifier({
      fcmProject: () => 'nuphos-android',
      sendFcm: async () => {
        calls++

        return { status: 200, deadToken: false }
      },
    }).runEnded(run())
    expect(calls).toBe(0)
  })
  test('removes only a provider-confirmed dead Android token', async () => {
    devices = [{ ...device('dead'), platform: 'android', projectId: 'nuphos-android' }]
    await notifier({
      fcmProject: () => 'nuphos-android',
      sendFcm: async () => ({ status: 404, deadToken: true }),
    }).runEnded(run())
    expect(removed).toEqual(['dead'])
  })
})

test('Android-only badge changes are debounced and isolated to the configured project', async () => {
  configured = false
  devices = [
    { ...device('android'), platform: 'android', projectId: 'project' },
    { ...device('other'), platform: 'android', projectId: 'other' },
  ]
  const badges: number[] = []
  const n = notifier({
    fcmProject: () => 'project',
    sendFcmBadge: async (_project, token, user, badge) => {
      expect(token).toBe('android')
      expect(user).toBe('user-1')
      badges.push(badge)

      return { status: 200, deadToken: false }
    },
  })

  n.badgeChanged('user-1')
  n.badgeChanged('user-1')
  expect(scheduled).toHaveLength(1)
  unread = 0
  scheduled[0]!.work()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(badges).toEqual([0])
  expect(sent).toHaveLength(0)
})

describe('empty completed turns', () => {
  test.each(['_(no response)_', '(no response)', '  ', ''])(
    'does not send APNs or FCM for empty completion: %s',
    async (text) => {
      devices.push({ ...device('android'), platform: 'android', projectId: 'project' })
      const fcm: unknown[] = []
      const n = notifier({
        fcmProject: () => 'project',
        sendFcm: async (_project, request) => {
          fcm.push(request)

          return { status: 200, deadToken: false }
        },
      })

      await n.runEnded(
        run({
          frames: [
            frame({ type: 'text-delta', delta: text }),
            frame({ type: 'atlas-turn-complete' }),
          ],
        }),
      )
      expect(sent).toEqual([])
      expect(fcm).toEqual([])
      await n.runEnded(run())
      expect(sent).toHaveLength(2)
      expect(fcm).toHaveLength(1)
    },
  )
  test('still announces a proposed plan when the final answer is a placeholder', async () => {
    planNumber = 17
    await notifier().runEnded(
      run({
        frames: [
          frame({ type: 'text-delta', delta: '_(no response)_' }),
          frame({ type: 'atlas-turn-complete' }),
        ],
      }),
    )
    expect(sent[0]?.payload).toMatchObject({
      aps: { alert: { body: 'Plan #17 is waiting for approval' } },
    })
  })
  test('still announces a real error after placeholder text', async () => {
    await notifier().runEnded(
      run({
        frames: [
          frame({ type: 'text-delta', delta: '_(no response)_' }),
          frame({ type: 'error', errorText: 'Provider failed' }),
          frame({ type: 'atlas-turn-complete' }),
        ],
      }),
    )
    expect(sent[0]?.payload).toMatchObject({ aps: { alert: { body: 'Provider failed' } } })
  })

  test('an error-ending turn is retried past a refused stream and still arrives', async () => {
    const bodies: string[] = []
    let attempts = 0

    devices = [device('aa')]
    setApnsTransportForTests(async (_host, _headers, body) => {
      attempts += 1
      bodies.push(body)
      if (attempts === 1)
        throw Object.assign(new Error('Stream closed with error code NGHTTP2_REFUSED_STREAM'), {
          code: 'ERR_HTTP2_STREAM_ERROR',
        })

      return { status: 200 }
    })

    await notifier({ credentials: () => signingCredentials, send: sendApns }).runEnded(
      run({
        frames: [
          frame({ type: 'error', errorText: '-32000 Authentication required' }),
          frame({ type: 'atlas-turn-complete' }),
        ],
      }),
    )

    expect(attempts).toBe(2)
    expect(JSON.parse(bodies[1] ?? '{}')).toMatchObject({
      aps: { alert: { body: '-32000 Authentication required' } },
    })
  })
})

test('placeholder text never suppresses a real permission approval', async () => {
  await notifier().runEnded(
    run({
      awaitingAuthorization: true,
      frames: [
        frame({ type: 'tool-input-start', toolCallId: 'permission', toolName: 'Terminal' }),
        frame({ type: 'tool-approval-request', toolCallId: 'permission' }),
        frame({ type: 'text-delta', delta: '_(no response)_' }),
        frame({ type: 'atlas-turn-complete' }),
      ],
    }),
  )
  expect(sent[0]?.payload).toMatchObject({
    aps: { alert: { body: 'Waiting for your approval: Terminal' } },
  })
})

describe('nudge', () => {
  const push = {
    sessionId: 'session-9',
    teamId: 'team-1',
    title: 'Sign-in requested',
    body: 'Shant asked you',
  }

  test("a Bot's channel post carries its own face, not the channel's, and wakes the extension", async () => {
    await notifier({ conversation: async () => ({ userId: 'owner-1', kind: 'channel' }) }).nudge(
      'user-1',
      {
        sessionId: 'chan-1',
        teamId: 'team-1',
        title: 'Ada',
        subtitle: 'Release',
        body: 'The build is green.',
        speaker: { isBot: true, avatar: '07-ada' },
        aps: { 'mutable-content': 1 },
      },
    )

    expect(sent[0]?.payload).toMatchObject({
      aps: {
        alert: { title: 'Ada', subtitle: 'Release', body: 'The build is green.' },
        'mutable-content': 1,
      },
      agentIdentity: { isBot: true, avatar: '07-ada' },
      sessionId: 'chan-1',
    })
    expect(sent[0]?.payload.aps).not.toHaveProperty('category')
  })

  test('someone who can read the conversation gets a push that opens it', async () => {
    await notifier().nudge('user-1', push)

    expect(sent).toHaveLength(2)
    expect(sent[0]?.payload).toMatchObject({
      sessionId: 'session-9',
      teamId: 'team-1',
      aps: { alert: { title: 'Sign-in requested', body: 'Shant asked you' }, badge: 3 },
    })
  })

  test("an end-to-end encrypted team's push says only that something happened", async () => {
    devices = [
      device('aa'),
      { ...device('fcm'), platform: 'android', environment: 'production', projectId: 'p' },
    ]
    const android: FcmRequest[] = []
    const asked: string[] = []
    const n = notifier({
      fcmProject: () => 'p',
      sendFcm: async (_project, request) => {
        android.push(request)

        return { status: 200, deadToken: false }
      },
      previews: async (teamId) => {
        asked.push(teamId)

        return false
      },
    })

    await n.nudge('user-1', { ...push, subtitle: 'Release' })
    await n.runEnded(run())

    expect(asked).toEqual(['team-1', 'team-1'])
    for (const request of sent)
      expect(request.payload.aps).toMatchObject({
        alert: { title: 'Nuphos', body: 'New activity' },
      })
    expect(sent.map((r) => r.payload.aps)).not.toContainEqual(
      expect.objectContaining({ alert: expect.objectContaining({ subtitle: 'Release' }) }),
    )
    expect(android.map(({ title, body, subtitle }) => ({ title, body, subtitle }))).toEqual([
      { title: 'Nuphos', body: 'New activity', subtitle: undefined },
      { title: 'Nuphos', body: 'New activity', subtitle: undefined },
    ])
  })

  test('someone who cannot read it is still asked, without a link into it', async () => {
    lostAccess = ['user-1']
    await notifier().nudge('user-1', push)

    expect(sent).toHaveLength(2)
    expect(sent[0]?.payload).not.toHaveProperty('sessionId')
    expect(sent[0]?.payload).toMatchObject({ teamId: 'team-1' })
    expect(sent[0]?.collapseId).toBe('nudge:user-1')
  })

  test('a repeat inside the coalescing window sends nothing', async () => {
    const n = notifier()

    await n.nudge('user-1', push)
    await n.nudge('user-1', push)

    expect(sent).toHaveLength(2)
  })

  describe('a mention', () => {
    const mention = { ...push, title: 'Mei mentioned you in Release', mention: true }
    const titles = () =>
      sent.map((r) => (r.payload.aps as { alert: { title: string } }).alert.title)

    beforeEach(() => {
      devices = [device('aa')]
    })

    test('still arrives right after another push from the same conversation', async () => {
      const n = notifier()

      await n.nudge('user-1', push)
      await n.nudge('user-1', mention)

      expect(titles()).toEqual(['Sign-in requested', 'Mei mentioned you in Release'])
    })

    test("still arrives once other pushes used up the minute's allowance", async () => {
      const n = notifier()

      for (let i = 0; i <= USER_PUSHES_PER_MINUTE; i += 1)
        await n.nudge('user-1', { ...push, sessionId: `busy-${i}` })
      expect(sent).toHaveLength(USER_PUSHES_PER_MINUTE)
      await n.nudge('user-1', mention)

      expect(titles().at(-1)).toBe('Mei mentioned you in Release')
    })

    test('has the same limits of its own', async () => {
      const n = notifier()

      await n.nudge('user-1', mention)
      await n.nudge('user-1', mention)
      expect(sent).toHaveLength(1)

      for (let i = 0; i <= USER_PUSHES_PER_MINUTE; i += 1)
        await n.nudge('user-1', { ...mention, sessionId: `busy-${i}` })
      expect(sent).toHaveLength(USER_PUSHES_PER_MINUTE)
    })

    test("is not replaced by the conversation's next push, and stays in its thread", async () => {
      const n = notifier()

      await n.nudge('user-1', mention)
      now += SESSION_COALESCE_MS
      await n.nudge('user-1', push)

      expect(sent.map((r) => r.collapseId)).toEqual(['mention:session-9', 'session-9'])
      expect(sent[0]?.payload).toMatchObject({
        sessionId: 'session-9',
        aps: { 'thread-id': 'session-9' },
      })
    })

    test('names its own alert to Android; other pushes name none', async () => {
      devices = [
        { ...device('fcm'), platform: 'android', environment: 'production', projectId: 'p' },
      ]
      const android: FcmRequest[] = []
      const n = notifier({
        fcmProject: () => 'p',
        sendFcm: async (_project, request) => {
          android.push(request)

          return { status: 200, deadToken: false }
        },
      })

      await n.nudge('user-1', mention)
      now += SESSION_COALESCE_MS
      await n.nudge('user-1', push)

      expect(android.map((request) => request.collapseId)).toEqual(['mention:session-9', undefined])
    })
  })

  describe('an invite', () => {
    const invite = { ...push, title: 'Release', body: 'Mei invited you to Release', invite: true }

    beforeEach(() => {
      devices = [device('aa')]
    })

    test('does not hold back the post right after it, and is sent once', async () => {
      const n = notifier()

      await n.nudge('user-1', invite)
      await n.nudge('user-1', invite)
      await n.nudge('user-1', push)

      expect(sent.map((r) => (r.payload.aps as { alert: unknown }).alert)).toEqual([
        { title: 'Release', body: 'Mei invited you to Release' },
        { title: push.title, body: push.body },
      ])
    })

    test("counts toward the minute's allowance", async () => {
      const n = notifier()

      for (let i = 0; i <= USER_PUSHES_PER_MINUTE; i += 1)
        await n.nudge('user-1', { ...invite, sessionId: `chat-${i}` })
      expect(sent).toHaveLength(USER_PUSHES_PER_MINUTE)
    })
  })
})

const onCard = () => Promise.resolve(new Set(['device-aa']))
const aps = (token: string) =>
  sent.find((r) => r.deviceToken === token)?.payload.aps as Record<string, unknown>

describe('replies a Live Activity already shows', () => {
  test('a finished reply reaches the card phone quietly and the other as before', async () => {
    await notifier({ onCard }).runEnded(run())

    expect(sent).toHaveLength(2)
    expect(aps('aa')).toMatchObject({
      alert: { body: 'All done.' },
      'interruption-level': 'passive',
      'thread-id': 'session-1',
      badge: 3,
    })
    expect(aps('aa').sound).toBeUndefined()
    expect(aps('bb')).toMatchObject({ alert: { body: 'All done.' }, sound: 'default' })
    expect(aps('bb')['interruption-level']).toBeUndefined()
  })

  test('approvals, plans and failures still alert the card phone', async () => {
    const gated = run({
      frames: [
        frame({ type: 'tool-input-start', toolCallId: 'c1', toolName: 'kubectl delete pod' }),
        frame({ type: 'tool-approval-request', toolCallId: 'c1' }),
      ],
    })

    await notifier({ onCard }).approvalRequested(gated)
    expect(aps('aa')).toMatchObject({ sound: 'default' })

    for (const turn of [
      () => {
        planNumber = 7

        return run({ sessionId: 's-plan' })
      },
      () => run({ sessionId: 's-fail', frames: [frame({ type: 'error', errorText: 'Boom' })] }),
    ]) {
      sent = []
      await notifier({ onCard }).runEnded(turn())
      expect(aps('aa')).toMatchObject({ sound: 'default' })
      expect(aps('aa')['interruption-level']).toBeUndefined()
    }
  })

  test('Android is never quieted, even under a matching device id', async () => {
    const fcm: FcmRequest[] = []

    devices = [{ ...device('aa'), platform: 'android', projectId: 'p' }]
    await notifier({
      onCard,
      fcmProject: () => 'p',
      sendFcm: async (_project, request) => {
        fcm.push(request)

        return { status: 200, deadToken: false }
      },
    }).runEnded(run())

    expect(fcm).toHaveLength(1)
  })

  test('a failed card lookup falls back to the alert', async () => {
    await notifier({ onCard: () => Promise.reject(new Error('mongo down')) }).runEnded(run())

    expect(sent).toHaveLength(2)
    expect(aps('aa')).toMatchObject({ alert: { body: 'All done.' }, sound: 'default' })
    expect(aps('aa')['interruption-level']).toBeUndefined()
  })
})

describe('Bot internal turns and Bot sub-tasks (#7276)', () => {
  const bot: PushConversation = {
    userId: 'owner-1',
    title: 'Ops Bot',
    teamId: 'team-1',
    watcherIds: ['user-1'],
    avatar: '07-ada',
    agentRuntime: 'grok',
  }
  const childTask: PushConversation = {
    userId: 'owner-1',
    title: 'Sub-task',
    teamId: 'team-1',
    watcherIds: ['user-1'],
    parentSessionId: 'bot-1',
  }
  const grandChildTask: PushConversation = {
    userId: 'owner-1',
    title: 'Nested sub-task',
    teamId: 'team-1',
    watcherIds: ['user-1'],
    parentSessionId: 'task-1',
  }
  const nestedBot: PushConversation = {
    ...bot,
    title: 'Child Bot',
    parentSessionId: 'bot-1',
  }
  const internalRun = (overrides: Partial<NotifiableRun> = {}) =>
    run({
      sessionId: 'bot-1',
      internalWoken: true,
      trace: { userId: 'user-1', teamId: 'team-1', method: 'TRIGGER' },
      ...overrides,
    })

  test('classifies owner-initiated continuations as human wakes and background events as internal', () => {
    const humanMessages = [
      // decision-answer.ts (Inbox answer to a Bot's question)
      {
        answers: { id: 'req-1' },
        metadata: { sender: { type: 'system', id: 'nuphos:decision' } },
      },
      // decision-answer.ts tellAbout (no answers field, still nuphos:decision)
      { metadata: { sender: { type: 'system', id: 'nuphos:decision' } } },
      // failed-turn-retry.ts retrying the owner's own prompt
      { metadata: { sender: { type: 'user', id: 'owner-1' } } },
      // browser-hand-back.ts, credential-asks.ts & runtime-fallback.ts continueOn
      { metadata: { sender: { type: 'system', id: 'nuphos:browser' } } },
      { metadata: { sender: { type: 'system', id: 'nuphos:credentials' } } },
      { metadata: { sender: { type: 'system', id: 'nuphos:fallback' } } },
    ]
    const internalMessages = [
      // thread-bridge.ts / task-report-delivery.ts / failed-turn-retry.ts of an agent prompt
      { metadata: { sender: { type: 'agent', id: 'task-1' } } },
      // trigger-executor.ts
      { metadata: { sender: { type: 'system', id: 'trigger:507f1f77bcf86cd799439011' } } },
      // reminder-task.ts (scheduled-work)
      { metadata: { sender: { type: 'system', id: 'scheduled-work:507f1f77bcf86cd799439011' } } },
      // resource-turn.ts (GitHub webhook)
      { metadata: { sender: { type: 'system', id: 'github' } } },
      // reportUndelivered
      { metadata: { sender: { type: 'system', id: 'nuphos' } } },
    ]

    for (const msg of humanMessages) expect(isHumanWake(msg as never)).toBe(true)
    for (const msg of internalMessages) expect(isHumanWake(msg as never)).toBe(false)
    // Mixed batches: any human message keeps the turn user-facing; internal-only stays internal.
    expect([...internalMessages, humanMessages[0]!].some((m) => isHumanWake(m as never))).toBe(true)
    expect(internalMessages.some((m) => isHumanWake(m as never))).toBe(false)
  })

  test('silences internal Bot completions while keeping owner chat, Inbox answer, and failed-retry replies', async () => {
    devices = [device('aa')]
    let currentBot: PushConversation = bot
    const n = notifier({ conversation: async () => currentBot })

    // Internal/headless wakes (agent.thread, Trigger, scheduled-work, resource, autonomous RUNTIME) stay silent.
    await n.runEnded(internalRun())
    await n.runEnded(
      run({ sessionId: 'bot-1', trace: { userId: 'user-1', teamId: 'team-1', method: 'RUNTIME' } }),
    )
    expect(sent).toEqual([])

    // A decision card already pushed to the 1:1 chat (channelId set) does not double-push on runEnded.
    currentBot = {
      ...bot,
      inputRequests: [{ status: 'open', askedAt: new Date(1_500), channelId: 'chan-1' }],
    }
    await n.runEnded(internalRun({ createdAt: 1_000 }))
    expect(sent).toEqual([])

    // An older or resolved card does not trigger a completion push either.
    currentBot = {
      ...bot,
      inputRequests: [
        { status: 'open', askedAt: new Date(500) },
        { status: 'resolved', askedAt: new Date(1_500) },
      ],
    }
    await n.runEnded(internalRun({ createdAt: 1_000 }))
    expect(sent).toEqual([])

    // An unnotified open card opened during this internal turn (no channelId) still pushes.
    currentBot = {
      ...bot,
      inputRequests: [{ status: 'open', askedAt: new Date(1_500) }],
    }
    await n.runEnded(internalRun({ createdAt: 1_000 }))
    expect(sent).toHaveLength(1)
    expect(sent[0]?.payload).toMatchObject({ sessionId: 'bot-1', botId: 'bot-1' })

    // Direct owner messages (POST/QUEUED) and owner continuations on TRIGGER (decision-answer,
    // failed-turn-retry, browser-hand-back, credential-asks — where internalWoken is unset) still push.
    currentBot = bot
    for (const method of ['POST', 'QUEUED', 'TRIGGER']) {
      sent = []
      now += SESSION_COALESCE_MS * 2
      await n.runEnded(
        run({
          sessionId: 'bot-1',
          trace: { userId: 'user-1', teamId: 'team-1', method },
        }),
      )
      expect(sent).toHaveLength(1)
      expect(sent[0]?.payload).toMatchObject({
        aps: { alert: { body: 'All done.' } },
        sessionId: 'bot-1',
        botId: 'bot-1',
      })
    }

    // Failure, approval and proposed plan still push on internal Bot turns.
    sent = []
    now += SESSION_COALESCE_MS * 2
    await n.runEnded(
      internalRun({
        frames: [frame({ type: 'error', errorText: 'Provider failed' })],
      }),
    )
    expect(sent).toHaveLength(1)
    expect(sent[0]?.payload).toMatchObject({
      aps: { alert: { body: 'Provider failed' } },
      sessionId: 'bot-1',
      botId: 'bot-1',
    })

    sent = []
    now += SESSION_COALESCE_MS * 2
    await n.runEnded(internalRun({ awaitingAuthorization: true }))
    expect(sent).toHaveLength(1)

    sent = []
    now += SESSION_COALESCE_MS * 2
    planNumber = 4
    await n.runEnded(internalRun())
    expect(sent[0]?.payload).toMatchObject({
      aps: { alert: { body: 'Plan #4 is waiting for approval' } },
    })
  })

  test('blocks deliver and nudge from direct and nested Bot sub-tasks without suppressing nested Bots or channels', async () => {
    devices = [device('aa')]
    const docs: Record<string, PushConversation> = {
      'bot-1': bot,
      'task-1': childTask,
      'task-2': grandChildTask,
      'bot-2': nestedBot,
      'chan-1': { userId: 'owner-1', teamId: 'team-1', kind: 'channel', parentSessionId: 'bot-1' },
    }
    const n = notifier({ conversation: async (id) => docs[id] ?? null })
    const nudgePaths = [
      { title: 'Teammate mentioned you', body: '@user check this' }, // mentions.ts noteMentions
      { title: 'GitHub updates stopped', body: 'PR link removed' }, // resource-turn.ts unlinkGone
      { title: 'Trigger missed a run', body: 'Nightly check did not run' }, // trigger-missed-runs.ts
      { title: 'Sign-in requested', body: 'Sign in agent' }, // sign-in-request.ts
    ]

    for (const id of ['task-1', 'task-2']) {
      await n.runEnded(run({ sessionId: id }))
      await n.runEnded(
        run({ sessionId: id, frames: [frame({ type: 'error', errorText: 'Task crashed' })] }),
      )
      await n.approvalRequested(run({ sessionId: id }))
      for (const nudge of nudgePaths) {
        await n.nudge('user-1', { sessionId: id, teamId: 'team-1', ...nudge })
      }
    }
    expect(sent).toEqual([])

    // Blocked sub-task nudges did not consume rate-limit budget: a nested Bot and channel still push.
    await n.nudge('user-1', {
      sessionId: 'bot-2',
      teamId: 'team-1',
      title: 'Bot signed out',
      body: 'Sign in again',
    })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.payload).toMatchObject({ sessionId: 'bot-2', botId: 'bot-2' })

    sent = []
    await n.nudge('user-1', {
      sessionId: 'chan-1',
      teamId: 'team-1',
      title: 'Ops Bot',
      body: 'Posted in chat',
    })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.payload).toMatchObject({ sessionId: 'chan-1' })
  })
})

import { describe, expect, test } from 'bun:test'

import { fcmComputerAlertMessage, fcmMessage, isDeadFcmToken } from './fcm'

import type { FcmRequest } from './fcm'

test('FCM data payload preserves guarded routing and lets the app control display', () => {
  const payload = fcmMessage({
    token: 'opaque',
    userId: 'account',
    teamId: 'team',
    sessionId: 'session',
    title: 'Chat',
    body: 'Done',
    badge: 3,
  })

  expect(payload.message.data).toEqual({
    accountId: 'account',
    teamId: 'team',
    sessionId: 'session',
    title: 'Chat',
    body: 'Done',
    badge: '3',
  })
  expect(payload.message).not.toHaveProperty('notification')
  expect(payload.message.android.ttl).toBe('3600s')
})

test('an alert with its own collapse ID carries it in the data too', () => {
  const base = {
    token: 'opaque',
    userId: 'account',
    teamId: 'team',
    sessionId: 'session',
    title: 'Mei mentioned you',
    body: 'Ready?',
  }
  const mention = fcmMessage({ ...base, collapseId: 'mention:session' }).message
  const other = fcmMessage(base).message

  expect(mention.data).toMatchObject({ sessionId: 'session', collapseId: 'mention:session' })
  expect(mention.android.collapse_key).toBe('mention:session')
  expect(other.data).not.toHaveProperty('collapseId')
  expect(other.android.collapse_key).toBe('session')
})

test('a subtitle follows the title, since Android shows one title line', () => {
  const payload = fcmMessage({
    token: 'opaque',
    userId: 'account',
    teamId: 'team',
    sessionId: 'channel',
    title: 'Ada',
    subtitle: 'Release',
    body: 'Done',
  })

  expect(payload.message.data).toMatchObject({ title: 'Ada · Release', body: 'Done' })
  expect(payload.message.data).not.toHaveProperty('subtitle')
})

test('a Bot push names its face and runtime; other identities add nothing', () => {
  const base = {
    token: 'opaque',
    userId: 'account',
    teamId: 'team',
    sessionId: 'session',
    title: 'Ada',
    body: 'Done',
  }

  expect(
    fcmMessage({ ...base, agentIdentity: { isBot: true, avatar: '07-ada', provider: 'grok' } })
      .message.data,
  ).toMatchObject({ botAvatar: '07-ada', botProvider: 'grok' })
  expect(
    fcmMessage({ ...base, agentIdentity: { isBot: true, avatar: '07-ada' } }).message.data,
  ).not.toHaveProperty('botProvider')
  for (const agentIdentity of [{ isBot: false }, { isBot: true }, undefined]) {
    const data = fcmMessage({ ...base, agentIdentity }).message.data

    expect(data).not.toHaveProperty('botAvatar')
    expect(data).not.toHaveProperty('botProvider')
  }
})

const pushData = (agentIdentity: FcmRequest['agentIdentity']): Record<string, string> =>
  fcmMessage({
    token: 'opaque',
    userId: 'account',
    teamId: 'team',
    sessionId: 'session',
    title: 'Ada',
    body: 'Done',
    agentIdentity,
  }).message.data

// #4969: Android draws a Bot's tinted face and a Task's runtime, as iOS does.
describe('the identity Android draws', () => {
  test('a Bot push adds its background, unless it has none', () => {
    expect(
      pushData({ isBot: true, avatar: '07-ada', background: 'sand', provider: 'grok' }),
    ).toEqual({
      ...pushData(undefined),
      botAvatar: '07-ada',
      botBackground: 'sand',
      botProvider: 'grok',
    })
    expect(pushData({ isBot: true, avatar: '07-ada', background: 'none' })).not.toHaveProperty(
      'botBackground',
    )
    expect(pushData({ isBot: true, avatar: '07-ada' })).not.toHaveProperty('botBackground')
  })

  test('a Task push adds its runtime, and a Bot push does not', () => {
    expect(pushData({ isBot: false, provider: 'grok' })).toEqual({
      ...pushData(undefined),
      taskProvider: 'grok',
    })
    expect(pushData({ isBot: false })).toEqual(pushData(undefined))
    expect(pushData({ isBot: true, avatar: '07-ada', provider: 'grok' })).not.toHaveProperty(
      'taskProvider',
    )
  })
})

// #5529: an alert Android has already posted is replaced only by the same collapse ID, as on iOS.
test('a computer alert carries its collapse ID in data, not only in collapse_key', () => {
  const change = { deviceId: 'mac-1', title: 'Codex signed out', body: 'Sign in again' }
  const signedOut = fcmComputerAlertMessage(
    'opaque',
    'account',
    change,
    'computer:mac-1:signed_out:codex',
  )

  expect(signedOut.message.data).toEqual({
    accountId: 'account',
    kind: 'computer',
    computerId: 'mac-1',
    collapseId: 'computer:mac-1:signed_out:codex',
    title: 'Codex signed out',
    body: 'Sign in again',
  })
  expect(signedOut.message.android.collapse_key).toBe('computer:mac-1:signed_out:codex')
  expect(
    fcmComputerAlertMessage('opaque', 'account', change, 'computer:mac-1').message.data,
  ).toMatchObject({ collapseId: 'computer:mac-1' })
})

test('only the FCM UNREGISTERED error invalidates the registration', () => {
  const error = (errorCode: string) => ({
    error: {
      details: [
        {
          '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
          errorCode,
        },
      ],
    },
  })

  expect(isDeadFcmToken(error('UNREGISTERED'))).toBe(true)
  expect(isDeadFcmToken(error('INVALID_ARGUMENT'))).toBe(false)
  expect(isDeadFcmToken(error('SENDER_ID_MISMATCH'))).toBe(false)
  expect(isDeadFcmToken(null)).toBe(false)
})

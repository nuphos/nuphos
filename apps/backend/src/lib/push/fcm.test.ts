import { describe, expect, spyOn, test } from 'bun:test'
import { GoogleAuth } from 'google-auth-library'

import { fcmMessage, isDeadFcmToken, sendFcmComputerAlert } from './fcm'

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

test('a computer alert tells the app which shown alert it replaces (#5529)', async () => {
  const auth = spyOn(GoogleAuth.prototype, 'getAccessToken').mockResolvedValue('access')
  const send = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}))

  try {
    await sendFcmComputerAlert(
      'project',
      'opaque',
      'account',
      { deviceId: 'mac-1', title: 'Codex is signed out on Mac', body: 'Sign it in again.' },
      'computer:mac-1:signed_out:codex',
    )
    const { message } = JSON.parse(send.mock.calls[0]?.[1]?.body as string)

    expect(message.data).toEqual({
      accountId: 'account',
      kind: 'computer',
      computerId: 'mac-1',
      collapseId: 'computer:mac-1:signed_out:codex',
      title: 'Codex is signed out on Mac',
      body: 'Sign it in again.',
    })
    expect(message.android.collapse_key).toBe('computer:mac-1:signed_out:codex')
  } finally {
    send.mockRestore()
    auth.mockRestore()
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

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as triggerCreate from '@/lib/agent/trigger-service/create'
import * as triggerDelete from '@/lib/agent/trigger-service/delete'
import * as triggerUpdate from '@/lib/agent/trigger-service/update'
import * as identity from '@/lib/identity'
import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import {
  GOOGLE_MEET_AUTO_JOIN_MESSAGE_TEMPLATE,
  getGoogleMeetAutoJoinState,
  googleMeetAutoJoinDedupeKey,
  updateGoogleMeetAutoJoin,
} from './auto-join'

import type * as dbActual from '@/lib/db'

const realMeetings = { ...config.meetings }
const realComposio = { ...config.byos.composio }
let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })

const createSpy = spyOn(triggerCreate, 'createTrigger')
const deleteSpy = spyOn(triggerDelete, 'deleteTrigger')
const updateSpy = spyOn(triggerUpdate, 'updateTrigger')
const memberSpy = spyOn(identity, 'getTeamMembership')

const TEAM_ID = new ObjectId().toHexString()
const USER_ID = 'user-1'

beforeEach(() => {
  memory = portabilityDb()
  for (const spy of [createSpy, deleteSpy, updateSpy, memberSpy]) spy.mockReset()
  config.meetings.recall = {
    apiKey: 'recall-key',
    region: 'us-west-2',
    webhookSecret: 'whsec_test',
    botsPerTeamPerDay: 20,
    defaultMonthlyIncludedMinutes: 0,
  }
  config.byos.composio.apiKey = 'composio-key'
  config.byos.composio.webhookSecret = 'whsec_composio'
  memberSpy.mockResolvedValue({ role: 'EDITOR' } as never)

  createSpy.mockImplementation((input, ctx) => {
    const _id = new ObjectId()
    const composio = input.composio as { event: string; credentialId?: string; config?: object }

    memory.rows('agent_triggers').push({
      _id,
      userId: ctx.userId,
      teamId: ctx.teamId,
      name: input.name,
      triggerType: 'composio',
      targetSessionId: input.targetSessionId,
      messageTemplate: input.messageTemplate,
      dedupeKey: input.dedupeKey,
      enabled: input.enabled ?? true,
      composio: {
        event: composio.event,
        credentialId: composio.credentialId,
        connectedAccountId: 'ca-1',
        config: composio.config ?? {},
        triggerInstanceId: 'ti-1',
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    return Promise.resolve({ id: _id.toHexString() } as never)
  })
  deleteSpy.mockImplementation((triggerId) => {
    const rows = memory.rows('agent_triggers')
    const idx = rows.findIndex((row) => String(row._id) === triggerId)

    if (idx >= 0) rows.splice(idx, 1)

    return Promise.resolve()
  })
  updateSpy.mockImplementation((triggerId, _actor, patch) => {
    const row = memory.rows('agent_triggers').find((item) => String(item._id) === triggerId)

    if (row && patch.enabled !== undefined) row.enabled = patch.enabled

    return Promise.resolve({ id: triggerId } as never)
  })
})

afterEach(() => {
  config.meetings.recall = realMeetings.recall
  config.byos.composio.apiKey = realComposio.apiKey
  config.byos.composio.webhookSecret = realComposio.webhookSecret
})

afterAll(() => {
  for (const spy of [createSpy, deleteSpy, updateSpy, memberSpy]) spy.mockRestore()
})

function seedCalendarAndBots() {
  const credId = new ObjectId()

  memory.rows('personal_credentials').push({
    _id: credId,
    userId: USER_ID,
    teamId: TEAM_ID,
    provider: 'google-calendar',
    login: 'alex@acme.dev',
    composioAccountId: 'ca-1',
    createdAt: new Date('2026-12-01T00:00:00Z'),
  })
  memory.rows('agent_conversations').push(
    {
      _id: 'bot-a',
      sessionId: 'bot-a',
      userId: USER_ID,
      teamId: TEAM_ID,
      title: 'NoteTaker',
      avatar: '07-ada',
      avatarBackground: 'sky',
      updatedAt: new Date('2026-12-10T00:00:00Z'),
    },
    {
      _id: 'bot-b',
      sessionId: 'bot-b',
      userId: USER_ID,
      teamId: TEAM_ID,
      title: 'OpsBot',
      avatar: '03-ops',
      updatedAt: new Date('2026-12-11T00:00:00Z'),
    },
    // Regular Task (no avatar): must not appear as a Bot option.
    {
      _id: 'task-1',
      sessionId: 'task-1',
      userId: USER_ID,
      teamId: TEAM_ID,
      title: 'Regular task',
      updatedAt: new Date('2026-12-12T00:00:00Z'),
    },
  )

  return credId.toHexString()
}

describe('Google Meet calendar auto-join', () => {
  test('enables, switches Bot, and disables while leaving manual calendar Triggers untouched', async () => {
    const credId = seedCalendarAndBots()
    const manualId = new ObjectId()

    memory.rows('agent_triggers').push({
      _id: manualId,
      userId: USER_ID,
      teamId: TEAM_ID,
      name: 'My manual calendar trigger',
      triggerType: 'composio',
      targetSessionId: 'bot-a',
      enabled: true,
      composio: {
        event: 'google-calendar.event_starting_soon',
        credentialId: credId,
        connectedAccountId: 'ca-1',
        config: { minutesBeforeStart: 5 },
      },
    })

    const initial = await getGoogleMeetAutoJoinState(TEAM_ID, USER_ID, 'EDITOR')

    expect(initial.enabled).toBe(false)
    expect(initial.bots.map((bot) => bot.sessionId).sort((a, b) => a.localeCompare(b))).toEqual([
      'bot-a',
      'bot-b',
    ])
    expect(initial.bots.find((bot) => bot.sessionId === 'bot-a')).toEqual({
      sessionId: 'bot-a',
      title: 'NoteTaker',
      avatar: '07-ada',
      avatarBackground: 'sky',
    })
    expect(initial.calendarAccounts).toEqual([
      { id: credId, login: 'alex@acme.dev', supportsAutoJoin: true, reconnectRequired: false },
    ])

    // Enable for bot-a.
    const enabled = await updateGoogleMeetAutoJoin(
      { userId: USER_ID, teamId: TEAM_ID, teamRole: 'EDITOR' },
      { enabled: true, botSessionId: 'bot-a' },
    )

    expect(enabled.enabled).toBe(true)
    expect(enabled.botSessionId).toBe('bot-a')
    expect(enabled.credentialId).toBe(credId)
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(createSpy.mock.calls[0]?.[0]).toMatchObject({
      triggerType: 'composio',
      targetSessionId: 'bot-a',
      dedupeKey: googleMeetAutoJoinDedupeKey(TEAM_ID, USER_ID),
      minIntervalSeconds: 0,
      messageTemplate: GOOGLE_MEET_AUTO_JOIN_MESSAGE_TEMPLATE,
      composio: {
        event: 'google-calendar.event_starting_soon',
        credentialId: credId,
        config: { minutesBeforeStart: 2 },
      },
    })
    expect(GOOGLE_MEET_AUTO_JOIN_MESSAGE_TEMPLATE).toContain('responseStatus "accepted"')
    expect(GOOGLE_MEET_AUTO_JOIN_MESSAGE_TEMPLATE).toContain('https://meet.google.com/')

    // Switch to bot-b: deletes old managed trigger and creates new one, leaving manual trigger intact.
    const switched = await updateGoogleMeetAutoJoin(
      { userId: USER_ID, teamId: TEAM_ID, teamRole: 'EDITOR' },
      { enabled: true, botSessionId: 'bot-b' },
    )

    expect(switched.enabled).toBe(true)
    expect(switched.botSessionId).toBe('bot-b')
    expect(deleteSpy).toHaveBeenCalledTimes(1)
    expect(createSpy).toHaveBeenCalledTimes(2)
    expect(memory.rows('agent_triggers').some((row) => String(row._id) === String(manualId))).toBe(
      true,
    )

    // Disable: deletes managed trigger cleanly, manual trigger still intact.
    const disabled = await updateGoogleMeetAutoJoin(
      { userId: USER_ID, teamId: TEAM_ID, teamRole: 'EDITOR' },
      { enabled: false },
    )

    expect(disabled.enabled).toBe(false)
    expect(disabled.botSessionId).toBeNull()
    expect(disabled.triggerId).toBeNull()
    expect(deleteSpy).toHaveBeenCalledTimes(2)
    expect(memory.rows('agent_triggers').map((row) => String(row._id))).toEqual([String(manualId)])
  })

  test('re-enables a paused trigger for the same bot and calendar', async () => {
    const credId = seedCalendarAndBots()
    const triggerId = new ObjectId()

    memory.rows('agent_triggers').push({
      _id: triggerId,
      userId: USER_ID,
      teamId: TEAM_ID,
      name: 'Google Meet auto-join',
      triggerType: 'composio',
      targetSessionId: 'bot-a',
      dedupeKey: googleMeetAutoJoinDedupeKey(TEAM_ID, USER_ID),
      enabled: false,
      composio: {
        event: 'google-calendar.event_starting_soon',
        credentialId: credId,
        connectedAccountId: 'ca-1',
        config: { minutesBeforeStart: 2 },
      },
    })

    const reenabled = await updateGoogleMeetAutoJoin(
      { userId: USER_ID, teamId: TEAM_ID, teamRole: 'EDITOR' },
      { enabled: true, botSessionId: 'bot-a', credentialId: credId },
    )

    expect(reenabled.enabled).toBe(true)
    expect(reenabled.triggerId).toBe(triggerId.toHexString())
    expect(createSpy).not.toHaveBeenCalled()
    expect(deleteSpy).not.toHaveBeenCalled()
    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy.mock.calls[0]?.[0]).toBe(triggerId.toHexString())
    expect(updateSpy.mock.calls[0]?.[1]).toMatchObject({ userId: USER_ID, teamId: TEAM_ID })
    expect(updateSpy.mock.calls[0]?.[2]).toEqual({ enabled: true })
  })

  test('rejects Viewer role and rejects enabling without a Composio Google Calendar connection', async () => {
    memberSpy.mockResolvedValue({ role: 'VIEWER' } as never)

    await expect(
      updateGoogleMeetAutoJoin(
        { userId: USER_ID, teamId: TEAM_ID, teamRole: 'VIEWER' },
        { enabled: true, botSessionId: 'bot-a' },
      ),
    ).rejects.toThrow(/cannot create triggers/u)

    memberSpy.mockResolvedValue({ role: 'EDITOR' } as never)
    memory.rows('agent_conversations').push({
      _id: 'bot-a',
      sessionId: 'bot-a',
      userId: USER_ID,
      teamId: TEAM_ID,
      title: 'NoteTaker',
      avatar: '07-ada',
    })

    await expect(
      updateGoogleMeetAutoJoin(
        { userId: USER_ID, teamId: TEAM_ID, teamRole: 'EDITOR' },
        { enabled: true, botSessionId: 'bot-a' },
      ),
    ).rejects.toThrow(/Connect your Google Calendar/u)
  })
})

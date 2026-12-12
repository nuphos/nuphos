import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import * as turns from '@/lib/agent/conversation-turn'
import { agentConversations } from '@/lib/agent/db/shared'
import * as threads from '@/lib/agent/thread-bridge'
import * as identity from '@/lib/identity'
import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { JOIN_TIMEOUT_MS, reportJoinTimeouts } from './join-outcomes'
import { chatInMeeting, handleRecallEvent, joinMeeting, leaveMeetingTask } from './meetings'
import * as recall from './recall'

import type { AgentConversation } from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'

let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
const created = spyOn(recall, 'createMeetingBot')
const left = spyOn(recall, 'leaveMeeting')
const typed = spyOn(recall, 'sendMeetingChat')
const status = spyOn(recall, 'meetingBotStatus')
const thread = spyOn(threads, 'createAgentThread')
const turn = spyOn(turns, 'startConversationTurn')
const configured = spyOn(recall, 'recallConfig').mockReturnValue({
  botsPerTeamPerDay: 10,
} as never)
const member = spyOn(identity, 'getTeamMembership').mockResolvedValue({ role: 'member' } as never)

const actor = (sessionId: string) => ({ userId: 'owner', teamId: 'team', sessionId, locale: 'en' })

beforeEach(() => {
  memory = portabilityDb()
  for (const spy of [created, left, typed, status, thread, turn]) spy.mockReset()
  created.mockResolvedValue('recall-bot')
  left.mockResolvedValue()
  typed.mockResolvedValue()
  status.mockResolvedValue({ joined: true, last: undefined })
  turn.mockResolvedValue({ status: 'started', run: Promise.resolve(undefined) })
  // The Task create_thread would make: a conversation under the actor.
  thread.mockImplementation((from, _prompt, title) => {
    memory.rows('agent_conversations').push({
      _id: 'meeting',
      sessionId: 'meeting',
      userId: from.userId,
      teamId: from.teamId,
      title,
      parentSessionId: from.sessionId,
      createdAt: new Date(),
      lastActiveAt: new Date(),
    })

    return Promise.resolve({
      threadId: 'meeting',
      _links: { web: '/teams/team/agent/meeting' },
    } as never)
  })
  memory.rows('agent_conversations').push(
    {
      _id: 'bot',
      sessionId: 'bot',
      userId: 'owner',
      teamId: 'team',
      title: 'Ada',
      avatar: '07-ada',
    },
    {
      _id: 'task',
      sessionId: 'task',
      userId: 'owner',
      teamId: 'team',
      title: 'Notes',
      parentSessionId: 'bot',
    },
    { _id: 'lone-task', sessionId: 'lone-task', userId: 'owner', teamId: 'team', title: 'Alone' },
  )
})
// Other files in the run use the real ones.
afterAll(() => {
  for (const spy of [created, left, typed, status, thread, turn, configured, member])
    spy.mockRestore()
})

const conversation = async (sessionId: string) =>
  (await agentConversations().findOne({ sessionId })) as AgentConversation

test('a meeting is a Task under the Bot, which is in the call under the Bot’s name', async () => {
  const { threadId } = await joinMeeting(actor('task'), 'https://meet.example.com/abc', 'Notes.')
  const meeting = await conversation(threadId)

  expect(created.mock.calls[0]?.[0]).toMatchObject({ botName: 'Ada' })
  expect(thread.mock.calls[0]?.[1]).toContain('Notes.')
  expect(meeting).toMatchObject({
    parentSessionId: 'bot',
    title: 'Meeting abc',
    meeting: { botId: 'recall-bot', botName: 'Ada' },
  })
  // No chat is opened for the call, so the Bots list gains no row.
  expect(await agentConversations().find({ kind: 'channel' }).toArray()).toEqual([])
})

test('a second bot for a call the team is already in is refused before Recall is asked', async () => {
  await joinMeeting(actor('bot'), 'https://meet.example.com/abc')

  await expect(joinMeeting(actor('task'), 'https://meet.example.com/abc?pli=1')).rejects.toThrow(
    'Ada from this team is already in that call.',
  )
  expect(created).toHaveBeenCalledTimes(1)
})

test('a Task with no Bot above it is refused before any call bot or Task is made', async () => {
  await expect(joinMeeting(actor('lone-task'), 'https://meet.example.com/abc')).rejects.toThrow(
    'Only a Bot can be in a chat',
  )
  expect(created).not.toHaveBeenCalled()
  expect(thread).not.toHaveBeenCalled()
})

test('the call bot leaves when its Task cannot be made', async () => {
  thread.mockRejectedValue(new Error('no runtime'))

  await expect(joinMeeting(actor('bot'), 'https://meet.example.com/abc')).rejects.toThrow(
    'no runtime',
  )
  expect(left).toHaveBeenCalledWith('recall-bot')
})

test('speech reaches the meeting’s Task under its speaker’s name, until it is archived and the bot leaves', async () => {
  const { threadId } = await joinMeeting(actor('bot'), 'https://meet.example.com/abc')
  const said = {
    event: 'transcript.data',
    data: {
      data: { words: [{ text: 'hello' }], participant: { id: 1, name: 'Can' } },
      bot: { id: 'recall-bot' },
    },
  }

  await handleRecallEvent('delivery-1', said)
  expect(turn.mock.calls[0]?.[0]).toMatchObject({
    targetSessionId: threadId,
    messageId: 'delivery-1',
  })
  // Every message says it, not only the first: nobody in the call speaks for the owner.
  expect(turn.mock.calls[0]?.[2]).toBe('Can (in the call, not your owner): hello')
  expect(left).not.toHaveBeenCalled()

  await agentConversations().updateOne(
    { sessionId: threadId },
    { $set: { archivedAt: new Date() } },
  )
  await handleRecallEvent('delivery-2', said)
  expect(turn).toHaveBeenCalledTimes(1)
  // Nobody is left to hear the call, so its bot leaves.
  expect(left).toHaveBeenCalledWith('recall-bot')
})

test('the Task types in its call, and it or its Bot ends the call', async () => {
  const { threadId } = await joinMeeting(actor('bot'), 'https://meet.example.com/abc')

  await chatInMeeting(actor(threadId), 'On it.')
  expect(typed).toHaveBeenCalledWith('recall-bot', 'On it.')
  await expect(chatInMeeting(actor('bot'), 'hi')).rejects.toThrow('not in a meeting')

  await leaveMeetingTask(actor('bot'), threadId)
  await leaveMeetingTask(actor(threadId))
  expect(left).toHaveBeenCalledTimes(2)
})

test('failed transcription is said in the call’s chat and to its Task', async () => {
  await joinMeeting(actor('bot'), 'https://meet.example.com/abc')
  await handleRecallEvent('delivery-1', {
    event: 'transcript.failed',
    data: { data: { sub_code: 'provider_connection_failed' }, bot: { id: 'recall-bot' } },
  })

  expect(typed.mock.calls[0]?.[1]).toContain('Speech recognition failed')
  expect(turn.mock.calls[0]?.[2]).toStartWith('Speech recognition failed')
})

const ended = (sub_code: string, event = 'bot.call_ended') => ({
  event,
  data: { data: { code: 'call_ended', sub_code }, bot: { id: 'recall-bot' } },
})

test('a bot that leaves on its own tells its Task once and ends the meeting', async () => {
  const { threadId } = await joinMeeting(actor('bot'), 'https://meet.example.com/abc')

  await handleRecallEvent('delivery-1', ended('timeout_exceeded_everyone_left'))
  expect(turn).toHaveBeenCalledTimes(1)
  expect(turn.mock.calls[0]?.[2]).toStartWith(
    'You are no longer in the call (timeout_exceeded_everyone_left)',
  )
  await expect(chatInMeeting(actor(threadId), 'hi')).rejects.toThrow('not in a meeting')
  await expect(leaveMeetingTask(actor(threadId))).rejects.toThrow('not in a meeting')

  // A later end event for the same bot says nothing again.
  await handleRecallEvent('delivery-2', ended('bot_errored', 'bot.fatal'))
  expect(turn).toHaveBeenCalledTimes(1)
})

test('a bot that leaves because its Task asked ends the meeting without waking the Task', async () => {
  const { threadId } = await joinMeeting(actor('bot'), 'https://meet.example.com/abc')

  await handleRecallEvent('delivery-1', ended('bot_received_leave_call'))
  expect(turn).not.toHaveBeenCalled()
  await expect(chatInMeeting(actor(threadId), 'hi')).rejects.toThrow('not in a meeting')
})

const { warn, log } = console
let logged: string[] = []

afterEach(() => {
  // eslint-disable-next-line no-console -- restored even when a test throws
  console.warn = warn
  // eslint-disable-next-line no-console -- restored even when a test throws
  console.log = log
})

/** logEvent writes its record to console.warn; this collects what the test logs. */
function captureWarnings(): { lines: () => Record<string, unknown>[] } {
  logged = []
  // eslint-disable-next-line no-console
  console.warn = (line: unknown) => logged.push(String(line))

  return { lines: () => logged.map((line) => JSON.parse(line) as Record<string, unknown>) }
}

test('a bot Recall gives up on logs meeting_bot.failed, even without a Task', async () => {
  const warnings = captureWarnings()

  await handleRecallEvent('delivery-1', ended('bot_errored', 'bot.fatal'))
  expect(warnings.lines()).toEqual([
    expect.objectContaining({
      event: 'meeting_bot.failed',
      reason: 'fatal',
      code: 'call_ended',
      sub_code: 'bot_errored',
      bot_id: 'recall-bot',
    }),
  ])
})

const MINUTE = 60_000

async function sentAt(sent: number) {
  const { threadId } = await joinMeeting(actor('bot'), 'https://meet.example.com/abc')

  await agentConversations().updateOne(
    { sessionId: threadId },
    { $set: { createdAt: new Date(sent), lastActiveAt: new Date(sent) } },
  )

  return threadId
}

test('a bot that never got into its call logs join_timeout once, with no webhook needed', async () => {
  const sent = Date.now()
  const threadId = await sentAt(sent)

  // Stuck in a state nobody has seen before: it still counts.
  status.mockResolvedValue({ joined: false, last: { code: 'brand_new_state', sub_code: null } })
  const warnings = captureWarnings()

  // Still within the timeout, then in the window just past it, then in the one after.
  await reportJoinTimeouts(10 * MINUTE, sent + 20 * MINUTE)
  await reportJoinTimeouts(10 * MINUTE, sent + JOIN_TIMEOUT_MS + 5 * MINUTE)
  await reportJoinTimeouts(10 * MINUTE, sent + JOIN_TIMEOUT_MS + 15 * MINUTE)
  expect(status).toHaveBeenCalledTimes(1)
  expect(warnings.lines()).toEqual([
    expect.objectContaining({
      event: 'meeting_bot.failed',
      reason: 'join_timeout',
      code: 'brand_new_state',
      bot_id: 'recall-bot',
      session_id: threadId,
    }),
  ])
})

test('a bot Recall says got into its call, or whose meeting ended, is not a join_timeout', async () => {
  const sent = Date.now()

  await sentAt(sent)
  status.mockResolvedValue({ joined: true, last: { code: 'in_call_recording', sub_code: null } })
  const warnings = captureWarnings()

  await reportJoinTimeouts(10 * MINUTE, sent + JOIN_TIMEOUT_MS + 5 * MINUTE)
  await handleRecallEvent('delivery-1', ended('timeout_exceeded_everyone_left'))
  status.mockResolvedValue({ joined: false, last: undefined })
  await reportJoinTimeouts(10 * MINUTE, sent + JOIN_TIMEOUT_MS + 5 * MINUTE)
  expect(status).toHaveBeenCalledTimes(2)
  expect(warnings.lines()).toEqual([])
})

/** logEvent writes info records to console.log; this collects those. */
function captureInfo(): { lines: () => Record<string, unknown>[] } {
  const lines: string[] = []

  // eslint-disable-next-line no-console
  console.log = (line: unknown) => lines.push(String(line))

  return { lines: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) }
}

test('a call that ends before the bot got in logs failed_before_join once, with its platform', async () => {
  const { threadId } = await joinMeeting(actor('bot'), 'https://meet.google.com/abc-defg-hij')

  // A waiting room nobody opened ends as call_ended, not fatal, and before the join deadline.
  status.mockResolvedValue({ joined: false, last: { code: 'call_ended', sub_code: null } })
  const warnings = captureWarnings()

  await handleRecallEvent('delivery-1', ended('timeout_exceeded_waiting_room'))
  await handleRecallEvent('delivery-1', ended('timeout_exceeded_waiting_room'))
  expect(warnings.lines()).toEqual([
    expect.objectContaining({
      event: 'meeting_bot.failed',
      reason: 'failed_before_join',
      sub_code: 'timeout_exceeded_waiting_room',
      bot_id: 'recall-bot',
      session_id: threadId,
      platform: 'google_meet',
    }),
  ])
  // The link itself is never logged.
  expect(logged.join('\n')).not.toContain('abc-defg-hij')
})

test('a bot that got in logs joined, and one its Task called back before it got in logs nothing', async () => {
  await joinMeeting(actor('bot'), 'https://us02web.zoom.us/j/123')
  status.mockResolvedValue({ joined: true, last: { code: 'call_ended', sub_code: null } })
  const info = captureInfo()
  const warnings = captureWarnings()

  await handleRecallEvent('delivery-1', ended('timeout_exceeded_everyone_left'))
  expect(info.lines()).toEqual([
    expect.objectContaining({
      event: 'meeting_bot.joined',
      bot_id: 'recall-bot',
      platform: 'zoom',
    }),
  ])

  memory = portabilityDb()
  memory.rows('agent_conversations').push({
    _id: 'cancelled',
    sessionId: 'cancelled',
    userId: 'owner',
    teamId: 'team',
    meeting: { botId: 'recall-bot', botName: 'Ada', url: 'https://meet.google.com/x' },
  })
  status.mockResolvedValue({ joined: false, last: { code: 'call_ended', sub_code: null } })
  await handleRecallEvent('delivery-2', ended('bot_received_leave_call'))
  expect(warnings.lines()).toEqual([])
  expect(info.lines()).toHaveLength(1)
})

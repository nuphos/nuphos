import { beforeEach, expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useSelectedComputer } from '@/lib/test/doubles/selected-computer'

let runtimeId: string | undefined
let device: Record<string, unknown> | null

useAgentDb({
  getConversationBySessionId: async (sessionId) =>
    sessionId === 'gone' ? null : { sessionId, userId: 'owner', teamId: 't1', runtimeId },
})
useAgentDeviceStore({ getAgentDevice: async () => device })
// The computers selected for the conversation besides its own, with their owners.
const selected: Record<string, string> = { 'mac-1': 'member' }

useSelectedComputer({
  selectedComputer: async (_conversation, deviceId) =>
    selected[deviceId] ? { userId: selected[deviceId], deviceId } : undefined,
})

const { computerDesktop, NO_DESKTOP } = await import('./computer-desktop')

const box = localRuntimeId({ userId: 'owner', deviceId: 'dev-1', provider: 'claude-code' })

const grant = (more: object) => ({
  teamId: 't1',
  everyone: false,
  userIds: [],
  managerIds: [],
  ...more,
})

beforeEach(() => {
  runtimeId = box
  device = { userId: 'owner', deviceId: 'dev-1', label: 'Box 1', access: [grant({})] }
})

test("a computer card names the conversation's own display on its Box", async () => {
  const opened: unknown[] = []
  const desktop = await computerDesktop('t1', 'conv-1', undefined, async (...args) => {
    opened.push(args)

    return { display: 12 }
  })

  expect(desktop).toEqual({ deviceId: 'dev-1', display: 12, title: 'Box 1' })
  expect(opened).toEqual([['t1', 'owner', 'conv-1', { device: 'dev-1' }]])
})

test('a conversation with no desktop to hand over is told so', async () => {
  const none = async () => {
    throw new Error('no desktop pool')
  }

  expect(await computerDesktop('t1', 'conv-1', undefined, none)).toBe(NO_DESKTOP)
  runtimeId = undefined
  expect(await computerDesktop('t1', 'conv-1', undefined, async () => ({ display: 1 }))).toBe(
    NO_DESKTOP,
  )
  expect(await computerDesktop('t1', 'gone', undefined, async () => ({ display: 1 }))).toBe(
    NO_DESKTOP,
  )
  runtimeId = box
  device = null
  expect(await computerDesktop('t1', 'conv-1', undefined, async () => ({ display: 1 }))).toBe(
    NO_DESKTOP,
  )
})

test('a computer other people own, use or manage still hands its desktop over', async () => {
  const open = async () => ({ display: 12 })

  for (const shared of [
    {},
    { box: { createdBy: 'other' } },
    { access: [grant({ everyone: true })] },
    { access: [grant({}), grant({ teamId: 't2', userIds: ['other'] })] },
    { access: [grant({ managerIds: ['other'] })] },
  ]) {
    device = { userId: 'owner', deviceId: 'dev-1', label: 'Box 1', ...shared }
    expect(await computerDesktop('t1', 'conv-1', undefined, open)).toEqual({
      deviceId: 'dev-1',
      display: 12,
      title: 'Box 1',
    })
  }
})

test('a computer card hands over another computer selected for the conversation', async () => {
  const opened: unknown[] = []

  device = { userId: 'member', deviceId: 'mac-1', label: 'MacBook' }
  const desktop = await computerDesktop('t1', 'conv-1', 'mac-1', async (...args) => {
    opened.push(args)

    return { display: 0 }
  })

  expect(desktop).toEqual({ deviceId: 'mac-1', display: 0, title: 'MacBook' })
  // Opened by the conversation's owner, on that computer.
  expect(opened).toEqual([['t1', 'owner', 'conv-1', { device: 'mac-1' }]])
})

test('a Task in the cloud hands over a computer selected for it', async () => {
  runtimeId = 'managed-1'
  device = { userId: 'member', deviceId: 'mac-1', label: 'MacBook' }
  const open = async () => ({ display: 0 })

  expect(await computerDesktop('t1', 'conv-1', 'mac-1', open)).toEqual({
    deviceId: 'mac-1',
    display: 0,
    title: 'MacBook',
  })
  runtimeId = undefined
  expect(await computerDesktop('t1', 'conv-1', 'mac-1', open)).toMatchObject({ deviceId: 'mac-1' })
  // With no computer of its own, it still names only a selected one.
  expect(await computerDesktop('t1', 'conv-1', 'mac-2', open)).toContain('is not selected')
})

test('a computer not selected for the conversation is refused, and nothing opens', async () => {
  let opened = false
  const desktop = await computerDesktop('t1', 'conv-1', 'mac-2', async () => {
    opened = true

    return { display: 0 }
  })

  expect(desktop).toContain('Computer mac-2 is not selected for this conversation')
  expect(opened).toBe(false)
})

test('a computer that refuses to open its desktop surfaces the host refusal instead of NO_DESKTOP', async () => {
  const busy = 'This computer’s screen is open in another agent. Close it there first.'
  const permission = 'Screen Recording is not allowed for mac-screen-host yet'

  for (const reason of [busy, permission]) {
    expect(
      await computerDesktop('t1', 'conv-1', undefined, () =>
        Promise.reject(new AppError(409, 'agent_instance_failed', reason)),
      ),
    ).toBe(reason)
  }

  expect(
    await computerDesktop('t1', 'conv-1', undefined, () =>
      Promise.reject(new AppError(404, 'not_found', 'Conversation desktop not found')),
    ),
  ).toBe(NO_DESKTOP)
})

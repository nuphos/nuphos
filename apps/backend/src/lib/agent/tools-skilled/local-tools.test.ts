import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useIdentity } from '@/lib/test/doubles/identity'
import type { AgentConversation } from '@/lib/agent/db'
import type { TeamMembership } from '@/lib/identity/types'
import { beforeEach, describe, expect, test } from 'bun:test'

import { useAgentDeviceAudit } from '@/lib/test/doubles/agent-devices-audit'
import { useAgentDeviceDispatch } from '@/lib/test/doubles/agent-devices-dispatch'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'

import type { DeviceExecAuditInput } from '@/lib/agent/devices/audit'
import type { LocalExecDispatchOutcome } from '@/lib/agent/devices/dispatch'
import type { z } from 'zod'

let dispatchCalls: { userId: string; deviceId: string; command: string }[]
let dispatchOutcome: LocalExecDispatchOutcome | Error
let audits: DeviceExecAuditInput[]
let teams: Set<string>

useAgentDeviceStore({
  isActiveTeamMember: async (userId, teamId) => teams.has(`${userId}:${teamId}`),
})

useAgentDeviceDispatch({
  dispatchLocalExec: async (userId, deviceId, command) => {
    expect(audits.at(-1)).toMatchObject({ outcome: 'unknown', finishedAt: null })
    dispatchCalls.push({ userId, deviceId, command })
    if (dispatchOutcome instanceof Error) throw dispatchOutcome

    return dispatchOutcome
  },
})

useAgentDeviceAudit({
  recordDeviceExecAudit: async (input) => {
    audits.push(input)
  },
})

const conversationAccess = useAgentDb({
  getConversationBySessionId: () =>
    Promise.resolve({
      sessionId: 's1',
      userId: 'owner',
      teamId: 't1',
      participantIds: ['u1'],
    } as AgentConversation),
})

useIdentity({ getTeamMembership: () => Promise.resolve({ role: 'EDITOR' } as TeamMembership) })

const { createLocalExecTool } = await import('./local-tools')
const { createLocalTerminalTool } = await import('./local-terminal')

const turn = {
  userId: 'u1',
  conversationOwnerUserId: 'u1',
  teamId: 't1',
  sessionId: 's1',
  origin: 'user' as const,
}

type ExecTool = {
  inputSchema: z.ZodObject<{ device: z.ZodTypeAny }>
  execute: (input: unknown, options: unknown) => Promise<unknown>
}

beforeEach(() => {
  dispatchCalls = []
  audits = []
  teams = new Set(['u1:t1'])
  dispatchOutcome = { status: 'ok', result: { stdout: 'ok', stderr: '', exitCode: 0 } }
})

const twoDevices = [
  { deviceId: 'd1', label: 'MacBook' },
  { deviceId: 'd2', label: 'Linux box' },
]

describe('createLocalExecTool schema', () => {
  test('the schema never bakes in a device list that could go stale', () => {
    for (const devices of [[], [{ deviceId: 'd1', label: 'MacBook' }], twoDevices]) {
      const field = (createLocalExecTool(devices, turn) as ExecTool).inputSchema.shape.device

      expect(field.isOptional()).toBe(true)
      expect(field.description).not.toContain('d1')
    }
  })
})

describe('createLocalExecTool execute', () => {
  test('defaults to the sole device when device is omitted', async () => {
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi' }, {})

    expect(result).toEqual({ stdout: 'ok', stderr: '', exitCode: 0 })
    expect(dispatchCalls).toEqual([{ userId: 'u1', deviceId: 'd1', command: 'echo hi' }])
  })

  test('returns a clear error when the device is ambiguous', async () => {
    const tool = createLocalExecTool(twoDevices, turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi' }, {})

    expect(result).toEqual({
      error:
        'Multiple devices are available; pass device=<deviceId>, one of: d1 (MacBook), d2 (Linux box).',
    })

    expect(dispatchCalls).toEqual([])
  })

  test('never runs a requested device id on another device', async () => {
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi', device: 'd2' }, {})

    expect(result).toEqual({
      error: 'Device d2 is not available; pass device=<deviceId>, one of: d1 (MacBook).',
    })

    expect(dispatchCalls).toEqual([])
  })

  test('rejects an unknown device id among several and lists the current ones', async () => {
    const tool = createLocalExecTool(twoDevices, turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi', device: 'd9' }, {})

    expect(result).toEqual({
      error:
        'Device d9 is not available; pass device=<deviceId>, one of: d1 (MacBook), d2 (Linux box).',
    })

    expect(dispatchCalls).toEqual([])
  })

  test('surfaces a clean error when no devices are available', async () => {
    const tool = createLocalExecTool([], turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi' }, {})

    expect(result).toEqual({
      error:
        'No local device is usable in this conversation. Either none is selected in its credential selector, or the selected one is offline: Nuphos Desktop must be open and signed in on it, with local exec allowed. list_credentials shows which.',
    })

    expect(dispatchCalls).toEqual([])
  })

  test('maps a mid-flight disconnect to a clear error', async () => {
    dispatchOutcome = { status: 'device_disconnected' }
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi' }, {})

    expect(result).toEqual({ error: 'Device disconnected while the command was running.' })
  })

  test('a terminal request names the missing support instead of a generic unavailable device', async () => {
    const none = createLocalExecTool([], turn, 'terminal') as ExecTool
    const some = createLocalExecTool(twoDevices, turn, 'terminal') as ExecTool

    expect(await none.execute({ label: 'run', command: '{}' }, {})).toEqual({
      error:
        'No selected device can open a terminal: terminals need a computer that is online and whose `nuphos agent` supports them. Use local_exec instead.',
    })
    expect(await none.execute({ label: 'run', command: '{}', device: 'box' }, {})).toEqual({
      error:
        'Device box cannot open a terminal: terminals need a computer that is online and whose `nuphos agent` supports them. Use local_exec instead.',
    })
    expect(await some.execute({ label: 'run', command: '{}', device: 'box' }, {})).toEqual({
      error:
        'Device box cannot open a terminal: terminals need a computer that is online and whose `nuphos agent` supports them. Use local_exec instead. Terminals can open on: d1 (MacBook), d2 (Linux box).',
    })
    expect(dispatchCalls).toEqual([])
  })

  test('says why a selected computer cannot be used instead of calling it unavailable', async () => {
    const unavailable = [
      { deviceId: 'mac', label: 'MacBook', reason: 'offline' as const },
      { deviceId: 'pc', label: 'Desktop PC', reason: 'not_shared' as const },
      { deviceId: 'box', label: 'Box', reason: 'local_exec_off' as const },
    ]
    const none = createLocalExecTool([], { ...turn, unavailable }) as ExecTool
    const some = createLocalExecTool([{ deviceId: 'd1', label: 'Linux' }], {
      ...turn,
      unavailable,
    }) as ExecTool

    expect(await none.execute({ label: 'run', command: 'ls' }, {})).toEqual({
      error:
        'No selected device can run commands now. Device mac (MacBook) is offline: Nuphos Desktop or `nuphos agent` must be running and signed in on it. Device pc (Desktop PC) is no longer shared with the owner of this conversation. Device box (Box) has local exec turned off by its owner.',
    })
    expect(await some.execute({ label: 'run', command: 'ls', device: 'pc' }, {})).toEqual({
      error:
        'Device pc (Desktop PC) is no longer shared with the owner of this conversation. Otherwise pass device=<deviceId>, one of: d1 (Linux).',
    })
    // A terminal on a computer that is merely offline says so, not that it lacks support.
    const terminal = createLocalExecTool([], { ...turn, unavailable }, 'terminal') as ExecTool

    expect(await terminal.execute({ label: 'run', command: '{}', device: 'mac' }, {})).toEqual({
      error:
        'Device mac (MacBook) is offline: Nuphos Desktop or `nuphos agent` must be running and signed in on it.',
    })
    expect(dispatchCalls).toEqual([])
  })

  test('says a computer that cannot open the stream does not support it, rather than disconnected', async () => {
    dispatchOutcome = { status: 'unsupported' }
    const exec = createLocalExecTool([{ deviceId: 'd1', label: 'Box' }], turn) as ExecTool
    const terminal = createLocalExecTool(
      [{ deviceId: 'd1', label: 'Box' }],
      turn,
      'terminal',
    ) as ExecTool

    expect(await exec.execute({ label: 'run', command: 'echo hi' }, {})).toEqual({
      error: 'Device d1 does not support local commands.',
    })
    expect(await terminal.execute({ label: 'run', command: '{}' }, {})).toEqual({
      error: 'Device d1 does not support terminals; use local_exec there instead.',
    })
  })

  test('maps a timeout to a clear error', async () => {
    dispatchOutcome = { status: 'timeout' }
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi' }, {})

    expect(result).toEqual({ error: 'Timed out waiting for the device to run the command.' })
  })
})

describe('createLocalExecTool membership', () => {
  test('denies and audits a run once the owner has left the session team', async () => {
    teams = new Set()
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi' }, {})

    expect(result).toEqual({ error: 'You are no longer a member of this team.' })
    expect(dispatchCalls).toEqual([])
    expect(audits[0]).toMatchObject({
      teamId: 't1',
      deviceId: 'd1',
      outcome: 'rejected',
      reason: 'not_team_member',
    })
  })

  test('an invited turn uses conversation authority while auditing the real sender', async () => {
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], {
      ...turn,
      conversationOwnerUserId: 'owner-1',
    }) as ExecTool
    const result = await tool.execute({ label: 'run', command: 'echo hi' }, {})

    expect(result).toEqual({ stdout: 'ok', stderr: '', exitCode: 0 })
    expect(dispatchCalls).toEqual([{ userId: 'owner-1', deviceId: 'd1', command: 'echo hi' }])
    expect(audits[0]).toMatchObject({
      deviceId: 'd1',
      actorUserId: 'u1',
      conversationOwnerUserId: 'owner-1',
      outcome: 'unknown',
    })
  })
})

describe('createLocalExecTool audit', () => {
  test('records a successful run with the turn identity and exit code, never the output', async () => {
    dispatchOutcome = { status: 'ok', result: { stdout: 'secret output', stderr: '', exitCode: 3 } }
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool

    await tool.execute({ label: 'run', command: 'false' }, {})

    expect(audits).toHaveLength(2)
    const [intent, entry] = audits

    expect(intent).toMatchObject({ outcome: 'unknown', finishedAt: null })
    expect(intent?.operationId).toBe(entry?.operationId)
    expect(intent?.dispatchedAt).toBeUndefined()

    expect(entry).toMatchObject({
      ownerUserId: 'u1',
      actorUserId: 'u1',
      conversationOwnerUserId: 'u1',
      origin: 'user',
      teamId: 't1',
      sessionId: 's1',
      deviceId: 'd1',
      command: 'false',
      outcome: 'ok',
      exitCode: 3,
    })

    expect(entry?.dispatchedAt).toBeInstanceOf(Date)
    expect(entry?.finishedAt?.getTime()).toBeGreaterThanOrEqual(entry?.requestedAt.getTime() ?? 0)
    expect(JSON.stringify(entry)).not.toContain('secret output')
  })

  test('records a device that went offline mid-flight', async () => {
    dispatchOutcome = { status: 'device_disconnected' }
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool

    await tool.execute({ label: 'run', command: 'sleep 5' }, {})

    expect(audits.map((a) => a.outcome)).toEqual(['unknown', 'device_offline'])
  })

  test('records a timeout', async () => {
    dispatchOutcome = { status: 'timeout' }
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool

    await tool.execute({ label: 'run', command: 'sleep 99' }, {})

    expect(audits.map((a) => a.outcome)).toEqual(['unknown', 'timeout'])
  })

  test('records a rejected dispatch to an unavailable device without dispatching', async () => {
    const tool = createLocalExecTool(twoDevices, turn) as ExecTool

    await tool.execute({ label: 'run', command: 'ls', device: 'd9' }, {})

    expect(dispatchCalls).toEqual([])
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      deviceId: 'd9',
      outcome: 'rejected',
      reason: 'device_unavailable',
    })

    expect(audits[0]?.dispatchedAt).toBeUndefined()
  })

  test('records a dispatch failure and rethrows', async () => {
    dispatchOutcome = new Error('redis down')
    const tool = createLocalExecTool([{ deviceId: 'd1', label: 'MacBook' }], turn) as ExecTool

    let thrown: unknown

    try {
      await tool.execute({ label: 'run', command: 'ls' }, {})
    } catch (err) {
      thrown = err
    }

    expect(thrown).toBeInstanceOf(Error)
    expect(audits.map((a) => [a.outcome, a.reason])).toEqual([
      ['unknown', undefined],
      ['error', 'dispatch_failed'],
    ])
  })
})

describe('shared dock terminal authorization', () => {
  test('binds requests to the server conversation and records an audit', async () => {
    dispatchOutcome = {
      status: 'ok',
      result: { stdout: '{"terminalId":"tab-1"}', stderr: '', exitCode: 0 },
    }
    const tool = createLocalTerminalTool(twoDevices, turn) as ExecTool
    const result = await tool.execute(
      { label: 'open', action: 'open', device: 'd1', sessionId: 'forged' },
      {},
    )

    expect(result).toEqual({ terminalId: 'tab-1' })
    expect(JSON.parse(dispatchCalls[0]!.command)).toMatchObject({
      sessionId: 's1',
      teamId: 't1',
      action: 'open',
    })

    expect(audits.at(-1)).toMatchObject({ deviceId: 'd1', sessionId: 's1', outcome: 'ok' })
  })

  test('a teammate can open the terminal but cannot select an unavailable device', async () => {
    const other = createLocalTerminalTool(twoDevices, {
      ...turn,
      conversationOwnerUserId: 'u2',
    }) as ExecTool

    dispatchOutcome = {
      status: 'ok',
      result: { stdout: '{"terminalId":"shared"}', stderr: '', exitCode: 0 },
    }

    expect(await other.execute({ label: 'open', action: 'open', device: 'd1' }, {})).toEqual({
      terminalId: 'shared',
    })

    expect(dispatchCalls[0]?.userId).toBe('u2')
    const single = createLocalTerminalTool([twoDevices[0]!], turn) as ExecTool

    expect(
      await single.execute({ label: 'open', action: 'open', device: 'missing' }, {}),
    ).toHaveProperty('error')

    expect(dispatchCalls).toHaveLength(1)
  })

  test('write submits exactly once whatever line ending the model sends', async () => {
    dispatchOutcome = { status: 'ok', result: { stdout: '{}', stderr: '', exitCode: 0 } }
    const tool = createLocalTerminalTool(twoDevices, turn) as ExecTool

    for (const data of ['ls', 'ls\\r', 'ls\r', 'ls\n', 'ls\r\n', 'ls\\r\\n']) {
      expect(
        await tool.execute(
          { label: 'run', action: 'write', terminalId: 'tab-1', device: 'd1', data },
          {},
        ),
      ).toEqual({})
    }

    expect(dispatchCalls.map((call) => JSON.parse(call.command).data)).toEqual(
      Array(6).fill('ls\r'),
    )
  })
})

test('shared Box audit preserves the actor separately from its transport owner', async () => {
  const tool = createLocalExecTool(
    [{ deviceId: 'd1', label: 'Shared', ownerUserId: 'host-owner' }],
    turn,
  ) as ExecTool

  await tool.execute({ label: 'run', command: 'echo hi' }, {})

  expect(audits[0]).toMatchObject({ ownerUserId: 'host-owner', actorUserId: 'u1' })
  expect(dispatchCalls[0]?.userId).toBe('u1')
})

test('removing a teammate from the conversation stops their next local command', async () => {
  let participants = ['u1']

  conversationAccess({
    getConversationBySessionId: () =>
      Promise.resolve({
        sessionId: 's1',
        userId: 'owner',
        teamId: 't1',
        generalAccess: 'none',
        participantIds: participants,
      } as AgentConversation),
  })
  const tool = createLocalExecTool([twoDevices[0]!], {
    ...turn,
    conversationOwnerUserId: 'owner',
  }) as ExecTool

  expect(await tool.execute({ label: 'run', command: 'echo hi' }, {})).toEqual({
    stdout: 'ok',
    stderr: '',
    exitCode: 0,
  })
  participants = []

  await expect(tool.execute({ label: 'run', command: 'echo again' }, {})).rejects.toMatchObject({
    code: 'conversation_read_only',
  })
  expect(dispatchCalls).toHaveLength(1)
})

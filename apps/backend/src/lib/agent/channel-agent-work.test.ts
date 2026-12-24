import { expect, test } from 'bun:test'

import { channelAgentWork } from './channel-agent-work'

import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'

const active = (extra: Partial<SessionExecutionState> = {}): SessionExecutionState => ({
  state: 'active',
  schemaVersion: 2,
  phase: 'working',
  ...extra,
})

test('a turn that answers another chat shows nothing here', () => {
  expect(channelAgentWork('here', active(), { channelIds: ['elsewhere'] })).toBeUndefined()
  expect(channelAgentWork('here', active(), null)).toBeUndefined()
})

test('a run with no push yet says the agent is at work', () => {
  expect(channelAgentWork('here', null, { channelIds: ['here'] })).toEqual({
    state: 'active',
    schemaVersion: 2,
    phase: 'working',
    channelIds: ['here'],
  })
})

test('a rested snapshot or a turn held on a request shows no line', () => {
  const run = { channelIds: ['here'] }

  expect(channelAgentWork('here', { state: 'idle' }, run)).toBeUndefined()
  expect(
    channelAgentWork(
      'here',
      active({ requests: [{ waitId: 'w', kind: 'agent-permission', createdAt: 1 }] }),
      run,
    ),
  ).toBeUndefined()
})

test("members get the step's own words and nothing the owner alone may see", () => {
  const stored = active({
    epoch: 'e1',
    revision: 7,
    label: 'Working…',
    providerDetails: { secret: 1 },
    commands: [{ name: 'deploy', description: 'ships' }],
    canOpenDesktop: true,
    channelIds: ['here', 'private-chat'],
    tools: [
      {
        id: 'a',
        status: 'in_progress',
        title: 'Bash',
        description: 'Searching the issues',
        terminal: {
          terminalId: 't',
          command: 'cat ~/.ssh/id_rsa',
          output: 'KEY',
          status: 'running',
        },
        desktop: { display: 1, deviceId: 'd' },
      } as never,
      { id: 'b', status: 'completed', description: 'Done earlier' } as never,
      { id: 'c', status: 'in_progress', title: 'Read secrets.env' },
    ],
  })
  const work = channelAgentWork('here', stored, { channelIds: ['here', 'private-chat'] })

  expect(work).toEqual({
    state: 'active',
    schemaVersion: 2,
    phase: 'working',
    epoch: 'e1',
    revision: 7,
    tools: [{ id: 'a', status: 'in_progress', description: 'Searching the issues' }],
    channelIds: ['here'],
  })
  expect(JSON.stringify(work)).not.toMatch(/id_rsa|KEY|secrets|private-chat|deploy/)
})

test('a plan entry is shown, cut to a line', () => {
  const work = channelAgentWork('here', active({ phase: 'plan', label: 'x'.repeat(500) }), {
    channelIds: ['here'],
  })

  expect(work?.label).toHaveLength(200)
})

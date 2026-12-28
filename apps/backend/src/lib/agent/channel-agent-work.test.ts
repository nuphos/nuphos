import { expect, test } from 'bun:test'

import { channelAgentWork } from './channel-agent-work'

import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'
import type { ChannelAgentWork } from './channel-agent-work'

const AT_WORK: ChannelAgentWork = {
  state: 'active',
  schemaVersion: 2,
  phase: 'working',
  channelIds: ['here'],
}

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
  expect(channelAgentWork('here', null, { channelIds: ['here'] })).toEqual(AT_WORK)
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

test('members are told the agent is at work and given none of its words', () => {
  const stored = active({
    phase: 'plan',
    epoch: 'e1',
    revision: 7,
    label: 'Drafting the offer for Northwind',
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
      { id: 'c', status: 'in_progress', title: 'Read secrets.env' },
    ],
  })
  // Steered in from a private chat: the turn lists both, and its words are the private chat's.
  const work = channelAgentWork('here', stored, { channelIds: ['here', 'private-chat'] })

  expect(work).toEqual(AT_WORK)
  expect(JSON.stringify(work)).not.toMatch(
    /Northwind|Searching|id_rsa|KEY|secrets|private-chat|deploy|e1/,
  )
})

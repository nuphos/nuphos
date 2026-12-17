import { describe, expect, test } from 'bun:test'

import { silentEnd } from './notifiable-run'

type Conversation = NonNullable<Parameters<typeof silentEnd>[3]>

const finished = { kind: 'finished', text: 'Done.' } as const
const bot: Conversation = { avatar: '07-ada', inputRequests: [] }
const task: Conversation = { inputRequests: [] }

describe('silentEnd', () => {
  test('a Trigger turn or a Bot internal turn ends quietly', () => {
    expect(silentEnd(finished, null, { createdAt: 1, triggerWoken: true }, task)).toBe(true)
    expect(silentEnd(finished, null, { createdAt: 1, internalWoken: true }, bot)).toBe(true)
    expect(silentEnd(finished, null, { createdAt: 1, trace: runtime }, bot)).toBe(true)
    expect(silentEnd(finished, null, { createdAt: 1, internalWoken: true }, task)).toBe(false)
  })

  test('a person steering in makes the end of a Bot internal or Trigger turn push', () => {
    // A steer clears both wake flags and marks the run.
    const steered = { createdAt: 1, humanJoined: true }

    expect(silentEnd(finished, null, steered, task)).toBe(false)
    expect(silentEnd(finished, null, steered, bot)).toBe(false)
    expect(silentEnd(finished, null, { ...steered, trace: runtime }, bot)).toBe(false)
  })

  test('a card asked during the turn pushes, unless its channel already did', () => {
    const run = { createdAt: 10, turnStartedAt: 5, triggerWoken: true }
    const asked = (channelId?: string): Conversation => ({
      ...task,
      inputRequests: [
        { status: 'open', askedAt: new Date(6), ...(channelId ? { channelId } : {}) },
      ],
    })

    // Asked before an approval handoff, but still in this turn.
    expect(silentEnd(finished, null, run, asked())).toBe(false)
    expect(silentEnd(finished, null, run, asked('channel-1'))).toBe(true)
  })
})

const runtime = { userId: 'u1', method: 'RUNTIME' }

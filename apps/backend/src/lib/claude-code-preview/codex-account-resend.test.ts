import { describe, expect, it, mock } from 'bun:test'

import { OpenAbRpcError } from './openab-acp-errors'
import { resendIfAccountUnchecked } from './prompt-failure'
import { redactedPromptUpdates } from './redacted-prompt-updates'

const session = { conversationId: 'conversation', teamId: 'team' }
const unchecked = (how: 'failed' | 'timed out') =>
  new OpenAbRpcError(`Internal error: workspace routing discovery ${how}`, -32603)
const failingOnce = (error: Error) => {
  let failed = false

  return mock(async () => {
    if (failed) return 'answered'
    failed = true
    throw error
  })
}

describe('a Codex account check that fails', () => {
  it.each(['failed', 'timed out'] as const)('is sent once more when it %s', async (how) => {
    const send = failingOnce(unchecked(how))

    expect(await resendIfAccountUnchecked(send, async () => true, session)).toBe('answered')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('is not sent a third time', async () => {
    const send = mock(async () => {
      throw unchecked('failed')
    })

    await expect(resendIfAccountUnchecked(send, async () => true, session)).rejects.toThrow(
      'workspace routing discovery failed',
    )
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('is left failed once the turn has said or run something', async () => {
    const send = failingOnce(unchecked('failed'))

    await expect(resendIfAccountUnchecked(send, async () => false, session)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('leaves every other failure alone', async () => {
    const send = failingOnce(new OpenAbRpcError('Internal error: Unable to connect', -32603))

    await expect(resendIfAccountUnchecked(send, async () => true, session)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('whether a turn has acted', () => {
  const updates = () => redactedPromptUpdates(() => {})

  it('has not after runtime bookkeeping', () => {
    const turn = updates()

    turn.onAgentUpdate({ kind: 'runtime-state', snapshot: {} as never })

    expect(turn.acted()).toBe(false)
  })

  it('has after a tool call', () => {
    const turn = updates()

    turn.onAgentUpdate({ kind: 'tool', toolCallId: 'call', title: 'Deploy', status: 'pending' })

    expect(turn.acted()).toBe(true)
  })

  it('has after reply text', () => {
    const turn = updates()

    turn.onTextDelta('On it.')

    expect(turn.acted()).toBe(true)
  })
})

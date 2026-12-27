import { describe, expect, test } from 'bun:test'

import {
  isSessionOutputSinkUnavailable,
  settlePendingCall,
  OpenAbRpcError,
  SESSION_OUTPUT_SINK_UNAVAILABLE,
} from './openab-acp-errors'
import { promptFailure } from './prompt-failure'
import { MESSAGE_TOO_LARGE_CODE, runtimeFailure } from './runtime-failure'

const session = { conversationId: 'c', teamId: 't', openabSessionId: 'acp_s' }

/** The error a pending call rejects with, and whether the session was fenced off for it. */
function settled(error: Record<string, unknown>) {
  let rejection: unknown
  const cancelled = new Set<string>()

  settlePendingCall(
    {
      sessionId: 'acp_s',
      onTextDelta: () => {},
      resolve: () => {},
      reject: (value) => {
        rejection = value
      },
      timer: setTimeout(() => {}, 0),
    },
    { error },
    cancelled,
  )

  return { rejection: rejection as OpenAbRpcError, fenced: cancelled.has('acp_s') }
}

/** Whether the prompt is handed back for another try, as one that never reached the agent is. */
async function handedBack(error: OpenAbRpcError) {
  let putBack = false

  await promptFailure(error, session, undefined, [
    async () => {
      putBack = true

      return true
    },
  ])

  return putBack
}

describe('a gateway refusal with data.kind', () => {
  test('keeps the kind, and still reads the agent error beside it', () => {
    const data = { kind: 'output_sink_unavailable', code: -32603, message: 'Internal error' }
    const { rejection } = settled({ code: -32603, message: 'reworded', data })

    expect(rejection.kind).toBe('output_sink_unavailable')
    expect(rejection.adapter).toEqual({ code: -32603, message: 'Internal error' })
  })

  test('is recognised by its kind, whatever the message says', async () => {
    const { rejection, fenced } = settled({
      code: -32603,
      message: 'reworded',
      data: { kind: 'output_sink_unavailable' },
    })

    expect(isSessionOutputSinkUnavailable(rejection)).toBe(true)
    expect(fenced).toBe(false)
    expect(
      await handedBack(
        new OpenAbRpcError('reworded', -32000, undefined, 'too_many_prompts'),
      ),
    ).toBe(true)
    expect(
      runtimeFailure(new OpenAbRpcError('reworded', -32600, undefined, 'prompt_too_large'))?.code,
    ).toBe(MESSAGE_TOO_LARGE_CODE)
  })

  test('is not taken for another one that reads alike', async () => {
    const other = (message: string, code: number) =>
      new OpenAbRpcError(message, code, undefined, 'something_else')

    expect(isSessionOutputSinkUnavailable(other(SESSION_OUTPUT_SINK_UNAVAILABLE, -32603))).toBe(
      false,
    )
    expect(await handedBack(other('Too many in-flight prompts for this connection', -32000))).toBe(
      false,
    )
    expect(
      runtimeFailure(
        other('Frame too large: 2 exceeds the 1-byte limit for `session/prompt`', -32600),
      ),
    ).toBeUndefined()
  })
})

describe('a gateway refusal from a runtime that sends text only', () => {
  test('is still recognised', async () => {
    const sink = settled({ code: -32603, message: SESSION_OUTPUT_SINK_UNAVAILABLE })
    const full = settled({ code: -32000, message: 'Too many in-flight prompts (max 32)' })
    const large = settled({
      code: -32600,
      message: 'Frame too large: 2 exceeds the 1-byte limit for `session/prompt`',
    })

    expect(sink.rejection.kind).toBeUndefined()
    expect(isSessionOutputSinkUnavailable(sink.rejection)).toBe(true)
    expect(sink.fenced).toBe(false)
    expect(await handedBack(full.rejection)).toBe(true)
    expect(runtimeFailure(large.rejection)?.code).toBe(MESSAGE_TOO_LARGE_CODE)
  })
})

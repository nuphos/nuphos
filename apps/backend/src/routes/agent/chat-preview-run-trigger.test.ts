import '@/routes/agent'

import { expect, test } from 'bun:test'

import { useRedis } from '@/lib/test/doubles/redis'

useRedis({ redisEnabled: () => false })

const { createPreviewRunState, createPreviewToolLog } = await import('./chat-preview-run')
const { createAgentRun, registerAgentRun } = await import('./run-registry')
const { noteAdoptedTriggerTurn, pendingTriggerTurn } =
  await import('@/lib/claude-code-preview/runtime-handoff-store')

function triggerRun(sessionId: string) {
  const run = createAgentRun('u1', sessionId, `st-${sessionId}`, undefined, { triggerWoken: true })

  registerAgentRun(run)

  return createPreviewRunState({ run, userId: 'u1', sessionId, tools: createPreviewToolLog() })
}

test('a Trigger turn that parks for approval stays Trigger-woken on the stream it resumes on', () => {
  const state = triggerRun('conv-trigger-approval')
  const began = state.current().createdAt

  state.onPause({ kind: 'agent-permission' } as never)
  expect(state.onResume({ payload: {}, streamId: 'st-approved', resolvedAt: 1 })).toBe(true)
  expect(state.current().streamId).toBe('st-approved')
  expect(state.current().triggerWoken).toBe(true)
  // A decision card opened before the approval still counts as this turn's.
  expect(state.current().turnStartedAt).toBe(began)
  state.finish()
})

test('a person joining a Trigger turn makes its end notify, across a handoff too', () => {
  const state = triggerRun('conv-trigger-person')

  state.personJoined()
  expect(state.current().triggerWoken).toBeUndefined()

  state.onPause({ kind: 'agent-permission' } as never)
  state.onResume({ payload: {}, streamId: 'st-person-approved', resolvedAt: 1 })
  expect(state.current().triggerWoken).toBeUndefined()
  state.finish()
})

test('a person steering in after shutdown recorded the handoff makes the adopted end notify', () => {
  const state = triggerRun('conv-trigger-handed')

  noteAdoptedTriggerTurn({ conversationId: 'conv-trigger-handed', triggerTurnSince: 500 })
  state.personJoined()
  expect(pendingTriggerTurn('conv-trigger-handed')).toBeUndefined()
  state.finish()
})

test('a person steering into a Bot internal turn makes its end notify, across a handoff too', () => {
  const run = createAgentRun('u1', 'conv-bot-steer', 'st-bot-steer', undefined, {
    internalWoken: true,
  })

  registerAgentRun(run)
  const state = createPreviewRunState({
    run,
    userId: 'u1',
    sessionId: 'conv-bot-steer',
    tools: createPreviewToolLog(),
  })

  state.personJoined()
  expect(state.current().internalWoken).toBeUndefined()
  expect(state.current().humanJoined).toBe(true)

  state.onPause({ kind: 'agent-permission' } as never)
  state.onResume({ payload: {}, streamId: 'st-bot-steer-approved', resolvedAt: 1 })
  expect(state.current().internalWoken).toBeUndefined()
  expect(state.current().humanJoined).toBe(true)
  state.finish()
})

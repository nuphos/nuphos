import '@/routes/agent'

import { expect, spyOn, test } from 'bun:test'

import { useRedis } from '@/lib/test/doubles/redis'

useRedis({ redisEnabled: () => false, withRedis: () => Promise.resolve(null) })

const { appendAgentRunDone, appendAgentRunTurnComplete, finishAgentRun } =
  await import('./run-frames')
const { createAgentRun } = await import('./run-registry')

// The end of a run is one lifecycle event, run.finished (error_frame_appended for a failed one).
// Each terminal frame used to add another, twice per run, with nothing the others lack.
test('a run that ends reports its end once', () => {
  const run = createAgentRun('user-a', 'session-a', 'stream-a')
  const events: unknown[] = []
  const log = spyOn(console, 'log').mockImplementation((line: unknown) => {
    events.push((JSON.parse(String(line)) as { event?: unknown }).event)
  })

  try {
    appendAgentRunTurnComplete(run)
    appendAgentRunDone(run)
    finishAgentRun(run)
  } finally {
    log.mockRestore()
  }

  expect(events.filter((event) => String(event).startsWith('agent.chat.run.'))).toEqual([
    'agent.chat.run.finished',
  ])
})

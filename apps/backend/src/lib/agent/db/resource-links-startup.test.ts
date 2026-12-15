import { expect, test } from 'bun:test'

import { markShuttingDown } from '@/lib/lifecycle'

import { startResourceLinkBackfill } from './resource-links-startup'

test('a successful backfill marks the links moved and does not exit', async () => {
  const calls: string[] = []

  await startResourceLinkBackfill({
    run: () => Promise.resolve(3),
    onMoved: () => calls.push('moved'),
    exit: (code) => calls.push(`exit:${String(code)}`),
  })
  expect(calls).toEqual(['moved'])
})

test('a failed backfill exits non-zero so the orchestrator restarts and retries it', async () => {
  const calls: string[] = []

  await startResourceLinkBackfill({
    run: () => Promise.reject(new Error('mongo unavailable')),
    onMoved: () => calls.push('moved'),
    exit: (code) => calls.push(`exit:${String(code)}`),
  })
  expect(calls).toEqual(['exit:1'])
})

test('a failure while the replica is already shutting down does not race the shutdown exit', async () => {
  const calls: string[] = []

  markShuttingDown()
  await startResourceLinkBackfill({
    run: () => Promise.reject(new Error('database closed')),
    onMoved: () => calls.push('moved'),
    exit: (code) => calls.push(`exit:${String(code)}`),
  })
  expect(calls).toEqual([])
})

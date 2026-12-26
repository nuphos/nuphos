import { logEvent } from '@/lib/observability'

/** Runs one step before listening and logs its time, so a slow start names its step. */
export async function startupStep<T>(step: string, run: () => Promise<T>): Promise<T> {
  const startedAt = performance.now()
  const result = await run()

  logEvent('info', 'backend.startup.step', {
    step,
    duration_ms: Math.round(performance.now() - startedAt),
  })

  return result
}

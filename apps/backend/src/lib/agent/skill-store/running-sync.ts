import { AppError } from '@/lib/errors'

export type SyncStorage = {
  /** Waits for a storage request, unless the sync is stopped first. */
  answer: <T>(request: Promise<T>) => Promise<T>
  /** Counts an answer that is only part of a request, such as one page of a list. */
  answered: () => void
  /** Aborted when the sync is stopped. */
  signal: AbortSignal
}

export type RunningSync<Result> = {
  result: Promise<Result>
  /** How many storage requests have been answered. */
  answers: number
  stop: AbortController
}

/** Starts `run`, whose storage requests all go through `storage.answer`. `ended` runs before `result` settles. */
export function startSync<Result>(
  run: (storage: SyncStorage) => Promise<Result>,
  ended: () => void,
): RunningSync<Result> {
  const stop = new AbortController()
  const stopped = Promise.withResolvers<never>()

  stop.signal.addEventListener('abort', () => {
    stopped.reject(stop.signal.reason)
  })
  // Nothing may be waiting on storage when the sync is stopped.
  stopped.promise.catch(() => undefined)

  const answered = () => {
    running.answers += 1
  }
  const answer: SyncStorage['answer'] = async (request) => {
    // A stopped sync ends here, so an answer that comes later is never written.
    const value = await Promise.race([request, stopped.promise])

    answered()

    return value
  }
  const running: RunningSync<Result> = {
    result: Promise.resolve()
      .then(() => run({ answer, answered, signal: stop.signal }))
      .finally(ended),
    answers: 0,
    stop,
  }

  return running
}

/** Waits at most `maxWaitMs`, and stops a sync that storage did not answer once in that time. */
export async function waitForSync<Result>(
  running: RunningSync<Result>,
  maxWaitMs: number,
): Promise<Result> {
  const before = running.answers
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => {
    const error = new AppError(504, 'skills_store_timeout', 'Skills store did not answer in time')

    if (running.answers === before) running.stop.abort(error)
    late.reject(error)
  }, maxWaitMs)

  try {
    return await Promise.race([running.result, late.promise])
  } finally {
    clearTimeout(timer)
  }
}

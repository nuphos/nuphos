/**
 * Ends a request at its signal wherever it is waiting, and says it was abandoned. The S3 client
 * looks up default-chain credentials before a request without watching the signal.
 */
export async function untilAborted<T>(
  request: Promise<T>,
  signal: AbortSignal | undefined,
  abandoned: () => void,
): Promise<T> {
  if (!signal) return request

  const settled = new AbortController()
  const aborted = new Promise<void>((done) => {
    signal.addEventListener(
      'abort',
      () => {
        done()
      },
      { signal: settled.signal },
    )
    if (signal.aborted) done()
  })

  try {
    return await Promise.race([
      request,
      aborted.then(() => {
        abandoned()
        signal.throwIfAborted()

        return request
      }),
    ])
  } finally {
    settled.abort()
  }
}

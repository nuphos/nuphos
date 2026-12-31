/** Under the backend's 45 s wait for a removal. */
export const REMOVE_REPLY_MS = 30_000

/**
 * A removed agent is off the list at once, but stopping one that is still starting can outlast
 * the backend's wait: answer anyway and let the cleanup finish.
 */
export function answerInTime(removal: Promise<unknown>): Promise<object> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, REMOVE_REPLY_MS)
  })

  removal.catch((error: unknown) => console.warn('[local-runtime] removing an agent', error))

  return Promise.race([removal, late])
    .then(() => ({}))
    .finally(() => clearTimeout(timer))
}

/**
 * The error `reading` refuses with. Use it instead of `expect().rejects` on `readBotBundle`: on
 * Bun 1.4 that matcher runs a nested event loop, which can sleep on the `setImmediate` the reader
 * awaits until an unrelated timer wakes it (oven-sh/bun#45020).
 */
export const refusal = (reading: Promise<unknown>) =>
  reading.then(
    () => {
      throw new Error('the bundle was accepted')
    },
    (error: unknown) => error as Error,
  )

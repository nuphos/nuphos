/**
 * A runtime-desktop target in the API path: a conversation's id as one segment, or
 * `runtime/<id>` for a computer's own screen. Ids are letters, digits, `_` and `-`
 * only, so no id from a tab's route can turn into a dot segment or another API path.
 */
export function desktopPath(sessionId: string): string {
  if (!/^(runtime\/)?[\w-]+$/u.test(sessionId)) throw new Error('Invalid desktop id')

  return sessionId
}

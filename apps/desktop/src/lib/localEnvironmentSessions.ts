export type LocalEnvironmentSession = { sessionId: string; rootDir: string }

type WorkspaceRow = {
  sessionId: string
  workspace?: { path?: string; runtimeId?: string }
}

/** Conversation folders on this computer: the workspace is bound to one of its agents. */
export function localEnvironmentSessions(
  rows: readonly WorkspaceRow[],
  userId: string,
  deviceId: string,
): LocalEnvironmentSession[] {
  const prefix = `local_${userId}_${deviceId}`
  const sessions: LocalEnvironmentSession[] = []

  for (const row of rows) {
    const rootDir = row.workspace?.path
    const runtimeId = row.workspace?.runtimeId

    if (!rootDir || !runtimeId || !absolutePath(rootDir)) continue
    if (runtimeId !== prefix && !runtimeId.startsWith(`${prefix}_`)) continue
    sessions.push({ sessionId: row.sessionId, rootDir })
  }

  return sessions
}

function absolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value)
}

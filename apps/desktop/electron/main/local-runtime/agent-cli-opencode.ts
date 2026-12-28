import { readdirSync } from 'node:fs'
import path from 'node:path'

/** A private server, so the owner's own OpenCode background service is neither used nor started. */
export const OPENCODE_AUTH_LIST = ['auth', 'list', '--standalone', '--format', 'json']

/**
 * OpenCode answers on OpenCode Zen's free models with no provider connected, so it is always
 * signed in. OpenCode 2.x's `auth list` names the first connected integration as the account;
 * 1.x rejects the flags and names none.
 */
export function parseOpenCodeAuthList(output: string): { loggedIn: true; account?: string } {
  try {
    const integrations: unknown = JSON.parse(output)
    const connected = Array.isArray(integrations)
      ? (integrations as { name?: unknown; connections?: unknown[] }[]).find(
          (integration) => integration.connections?.length,
        )
      : undefined

    if (typeof connected?.name === 'string') return { loggedIn: true, account: connected.name }
  } catch {
    // A 1.x CLI, which prints its help instead.
  }

  return { loggedIn: true }
}

/** Whether `auth list` names a connected provider; undefined when it cannot be read, as from 1.x. */
export function openCodeConnected(output: string): boolean | undefined {
  try {
    const integrations: unknown = JSON.parse(output)

    if (Array.isArray(integrations))
      return (integrations as { connections?: unknown[] }[]).some((integration) =>
        Boolean(integration.connections?.length),
      )
  } catch {
    // A 1.x CLI, which prints its help instead.
  }

  return undefined
}

/**
 * The logins OpenCode 2.x's database holds in this home. Read from the database itself: the
 * provider list loads in parts, so a login missing from it may still be stored. Throws when no
 * database here has a credential table, which confirms nothing.
 */
export async function storedCredentials(
  agentHome: string,
): Promise<{ id: string; integration: string }[]> {
  // Loaded here, not at the top: `nuphos agent` runs on any Node 22, and before 22.13 an import
  // of node:sqlite would stop the whole computer runtime from starting.
  const { DatabaseSync } = await import('node:sqlite')
  const dir = path.join(agentHome, '.local', 'share', 'opencode')
  let logins: { id: string; integration: string }[] | undefined

  for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.db'))) {
    const db = new DatabaseSync(path.join(dir, name), { readOnly: true })

    try {
      if (db.prepare("select 1 from sqlite_master where name = 'credential'").get())
        logins = [
          ...(logins ?? []),
          ...db
            .prepare('select * from credential')
            .all()
            .map((row) => ({ id: String(row.id), integration: String(row.integration_id) })),
        ]
    } finally {
      db.close()
    }
  }
  if (!logins) throw new Error('OpenCode keeps no readable logins here')

  return logins
}

/**
 * The status of an OpenCode: always signed in, to its free models. 2.x's `auth list` is asked
 * before its provider catalog has loaded and often names nothing, so the account is the provider
 * of a stored login when there is one. 1.x prints no JSON, and names none.
 */
export async function openCodeStatus(
  output: string,
  agentHome: string,
): Promise<{ loggedIn: true; account?: string }> {
  const listed = parseOpenCodeAuthList(output)

  if (openCodeConnected(output) === undefined) return listed
  const [stored] = await storedCredentials(agentHome).catch(() => [])

  return stored ? { loggedIn: true, account: stored.integration } : listed
}

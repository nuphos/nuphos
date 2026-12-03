import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

// Claude Desktop's app-data folder, as Electron's `appData` resolves it.
function claudeDesktopSessionsDir(): string {
  const appData =
    process.platform === 'win32'
      ? (process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'))
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support')
        : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'))

  return path.join(appData, 'Claude', 'claude-code-sessions')
}

/**
 * Claude Code session id -> the Claude Code session id of the session that
 * started it, read from Claude Desktop's own per-session records. A record
 * names its transcript as `cliSessionId`, and a side session names its
 * parent's record in `spawnedFrom`.
 */
export async function claudeDesktopParents(): Promise<Map<string, string>> {
  const root = claudeDesktopSessionsDir()
  const records = new Map<string, { cli?: unknown; parent?: unknown }>()

  for (const accountDir of await fs.readdir(root).catch(() => [])) {
    for (const orgDir of await fs.readdir(path.join(root, accountDir)).catch(() => [])) {
      const dir = path.join(root, accountDir, orgDir)

      for (const name of await fs.readdir(dir).catch(() => [])) {
        if (!name.startsWith('local_') || !name.endsWith('.json')) continue
        try {
          const record = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))
          const from = record.spawnedFrom

          records.set(record.sessionId, {
            cli: record.cliSessionId,
            parent: from?.sideSession === true && !record.lineageDetached ? from.sessionId : null,
          })
        } catch {
          // Claude Desktop may be rewriting it; the session just lists on its own.
        }
      }
    }
  }
  const parents = new Map<string, string>()

  for (const { cli, parent } of records.values()) {
    const parentCli = typeof parent === 'string' ? records.get(parent)?.cli : null

    if (typeof cli === 'string' && typeof parentCli === 'string') parents.set(cli, parentCli)
  }

  return parents
}

import path from 'node:path'

export type AgentChatDeepLinkPayload = {
  prompt: string
  files: string[]
  cwd?: string
  source?: string
  teamId?: string
  /** Point and Ask only, never read from a link: send at once, into this task or to this Bot's
   *  chat when set. */
  send?: boolean
  sessionId?: string
  botId?: string
}

const PROTOCOL = 'nuphos:'
const HOST = 'agent-chat'

function normalizeFilePath(filePath: string, cwd?: string): string {
  if (!cwd || path.isAbsolute(filePath) || !path.isAbsolute(cwd)) return filePath

  return path.resolve(cwd, filePath)
}

export function isAgentChatUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)

    return url.protocol === PROTOCOL && url.hostname === HOST
  } catch {
    return false
  }
}

/**
 * Reads a `nuphos://agent-chat` link. Any app or page can open one, so what it
 * carries only fills a new chat's composer; the user sends it.
 */
export function parseAgentChatUrl(rawUrl: string): AgentChatDeepLinkPayload | null {
  let url: URL

  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== PROTOCOL || url.hostname !== HOST) return null

  const prompt = url.searchParams.get('prompt')?.trim() ?? ''
  const cwd = url.searchParams.get('cwd')?.trim() || undefined
  const files = Array.from(
    new Set(
      [...url.searchParams.getAll('file'), ...url.searchParams.getAll('files')]
        .map((file) => file.trim())
        .filter(Boolean)
        .map((file) => normalizeFilePath(file, cwd)),
    ),
  )
  const source = url.searchParams.get('source')?.trim() || undefined
  const teamId =
    (url.searchParams.get('teamId') ?? url.searchParams.get('team_id'))?.trim() || undefined

  if (!prompt && files.length === 0) return null

  return { prompt, files, cwd, source, teamId }
}

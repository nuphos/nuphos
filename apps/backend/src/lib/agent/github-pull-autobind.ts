import { createHmac, timingSafeEqual } from 'node:crypto'

import { z } from 'zod'

import { getConversationBySessionId } from './db'
import { bindSessionResource } from './session-resources'

import { config } from '@/config'
import { getInstallationToken } from '@/lib/byos/github'
import { GITHUB_API, githubFetch } from '@/lib/byos/github-http'
import { logEvent } from '@/lib/observability'

function githubHeaders(token: string) {
  return { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }
}

// author_association reports private org members as CONTRIBUTOR/NONE, so ask GitHub directly.
export async function canPush(installationId: number, repository: string, login: string) {
  const { token } = await getInstallationToken(installationId)
  const response = await githubFetch(
    `${GITHUB_API}/repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`,
    { headers: githubHeaders(token) },
  )

  if (!response.ok) {
    logEvent('warn', 'github.resource.permission_lookup_failed', {
      installation_id: installationId,
      status: response.status,
    })

    return false
  }
  // Legacy `permission` folds maintain into write and triage into read; role_name would not.
  const { permission } = (await response.json()) as { permission?: string }

  return permission === 'admin' || permission === 'write'
}

export const pullHead = z.object({
  sha: z.string(),
  ref: z.string(),
  repo: z.object({ full_name: z.string() }).nullable(),
})

const SESSION_TRAILER = /^Nuphos-Session: ([0-9a-f-]{36})\.([0-9a-f]{32})$/m

function trailerSignature(sessionId: string, repository: string, branch: string) {
  const secret = config.byos.github.webhookSecret

  if (!secret) return null

  return createHmac('sha256', secret)
    .update(`session-trailer\n${sessionId}\n${repository.toLowerCase()}\n${branch}`)
    .digest('hex')
    .slice(0, 32)
}

/**
 * The trailer a session puts on the commits of one branch. The server signs it, so only
 * that session can name itself there, and the signature covers the repository and branch,
 * so a copy of it on another branch names nothing.
 */
export function sessionTrailer(sessionId: string, repository: string, branch: string) {
  const signature = trailerSignature(sessionId, repository, branch)

  return signature ? `Nuphos-Session: ${sessionId}.${signature}` : null
}

/** The session a commit message names, if its trailer was signed for this branch. */
export function trailerSession(message: string, repository: string, branch: string) {
  const [, sessionId, signature] = SESSION_TRAILER.exec(message) ?? []
  const expected = sessionId ? trailerSignature(sessionId, repository, branch) : null

  if (!sessionId || !signature || !expected) return
  const valid = timingSafeEqual(Buffer.from(signature), Buffer.from(expected))

  return valid ? sessionId : undefined
}

/**
 * Links an opened PR to the session its head commit names, as that session's owner would with
 * bind_session_resource. The sender must be trusted, or a stranger's PR could name any session,
 * and the PR must come from the repository itself, since a fork's branch name is its owner's choice.
 */
export async function bindOpenedPull(
  installationId: number,
  repository: string,
  pull: { number: number; head: z.infer<typeof pullHead> },
  senderTrusted: () => Promise<boolean>,
) {
  if (pull.head.repo?.full_name.toLowerCase() !== repository.toLowerCase()) return
  try {
    const { token } = await getInstallationToken(installationId)
    const response = await githubFetch(
      `${GITHUB_API}/repos/${repository}/commits/${pull.head.sha}`,
      {
        headers: githubHeaders(token),
      },
    )

    if (!response.ok) return
    const { commit } = (await response.json()) as { commit: { message: string } }
    const sessionId = trailerSession(commit.message, repository, pull.head.ref)
    const conversation = sessionId ? await getConversationBySessionId(sessionId) : null

    if (!conversation?.teamId || !(await senderTrusted())) return
    await bindSessionResource(
      {
        userId: conversation.userId,
        teamId: conversation.teamId,
        sessionId: conversation.sessionId,
      },
      { provider: 'github', installationId, repository, number: pull.number },
    )
  } catch (error) {
    // The PR just stays unlinked, as when the agent never binds it.
    logEvent('warn', 'github.resource.auto_bind_failed', { error: String(error) })
  }
}

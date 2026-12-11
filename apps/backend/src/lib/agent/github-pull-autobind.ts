import { z } from 'zod'

import { getConversationBySessionId } from './db'
import { bindSessionResource } from './session-resources'
import { openTrailer, sealTrailer } from './session-trailer'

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

/** The trailer this session puts on commits of the branch; null when the server has no key. */
export function sessionTrailer(sessionId: string, repository: string, branch: string) {
  const secret = config.byos.github.webhookSecret

  return secret ? sealTrailer(secret, sessionId, repository, branch) : null
}

function trailerSession(message: string, repository: string, branch: string) {
  const secret = config.byos.github.webhookSecret

  return secret ? openTrailer(secret, message, repository, branch) : undefined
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

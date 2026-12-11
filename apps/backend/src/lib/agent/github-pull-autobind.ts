import { getConversationBySessionId } from './db'
import { bindSessionResource } from './session-resources'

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

const SESSION_TRAILER = /^Nuphos-Session: ([0-9a-f-]{36})$/m

/** The session whose agent committed to a PR, named by the trailer its commits carry. */
export function trailerSession(messages: string[]) {
  for (const message of messages) {
    const session = SESSION_TRAILER.exec(message)?.[1]

    if (session) return session
  }
}

/** Links the PR to the session its commits name, as that session's owner would with bind_session_resource. */
export async function bindPullToTrailerSession(
  installationId: number,
  repository: string,
  number: number,
) {
  try {
    const { token } = await getInstallationToken(installationId)
    const response = await githubFetch(
      `${GITHUB_API}/repos/${repository}/pulls/${String(number)}/commits?per_page=100`,
      { headers: githubHeaders(token) },
    )

    if (!response.ok) return
    const commits = (await response.json()) as { commit: { message: string } }[]
    const sessionId = trailerSession(commits.map((entry) => entry.commit.message))
    const conversation = sessionId ? await getConversationBySessionId(sessionId) : null

    if (!conversation?.teamId) return
    await bindSessionResource(
      {
        userId: conversation.userId,
        teamId: conversation.teamId,
        sessionId: conversation.sessionId,
      },
      { provider: 'github', installationId, repository, number },
    )
  } catch (error) {
    // The PR just stays unlinked, as when the agent never binds it.
    logEvent('warn', 'github.resource.auto_bind_failed', { error: String(error) })
  }
}

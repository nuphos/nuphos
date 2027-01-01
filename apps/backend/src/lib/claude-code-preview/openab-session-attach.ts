import {
  agentConversations,
  getConversationPreviewAttachment,
  markConversationWorkLost,
  restartOnSavedPick,
  setConversationPreviewAttachment,
} from '@/lib/agent/db'
import { savedPick } from '@/lib/agent/db/settings-history'
import { runtimeAddress, sameRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { logEvent } from '@/lib/observability'

import { assertConversationRuntimeAvailable } from './runtime-portability-store'
import { storedPick } from './session-config-options'
import { workspaceDirectory } from './session-context'
import { RUNTIME_CWD } from './team-openab-runtime'

import type { AcpHttpMcpServer } from './openab-acp-client'
import type { OpenAbSessionRuntime, RuntimeDefaults } from './openab-acp-session'
import type { TeamPreviewClient, TeamRuntimeEndpoint } from './team-openab-runtime'

/**
 * Reattach to the conversation's durable OpenAB session, or create one. The
 * mapping lives on the conversation doc so ANY backend replica resumes the
 * same inner session. A stale mapping — runtime changed, or the pod behind it
 * restarted and dropped the session — falls through to a fresh session, which
 * is recorded as the new attachment.
 */
export async function attachOpenAbSession(
  client: TeamPreviewClient,
  teamId: string,
  conversationId: string,
  endpoint: TeamRuntimeEndpoint,
  mcpServers: AcpHttpMcpServer[],
  systemPrompt: string | undefined,
  runtime: OpenAbSessionRuntime | undefined,
  onResume?: (sessionId: string, defaults: RuntimeDefaults, workingDirectory?: string) => void,
): Promise<{
  openabSessionId: string
  fresh: boolean
  defaults: RuntimeDefaults
  workingDirectory?: string
}> {
  await assertConversationRuntimeAvailable(conversationId)
  const stored = await getConversationPreviewAttachment(conversationId, teamId)

  // The settings a session starts with are fixed with its attachment, so any
  // backend replica recreating it later applies the same ones.
  const conversation = await agentConversations().findOne(
    { sessionId: conversationId, teamId },
    { projection: { initialSessionConfig: 1, workspace: 1, settingsHistory: 1 } },
  )
  const resumes = stored && sameRuntimeUrl(stored.runtimeUrl, endpoint.url)
  // The same session keeps what it runs; a new one starts on the saved pick.
  const pick = savedPick({ ...conversation, claudeCodePreview: stored ?? undefined })
  const defaults = resumes ? storedPick(stored) : pick
  const workingDirectory = workspaceDirectory(conversation, endpoint.runtimeId)
  const sessionRuntime = {
    ...runtime,
    defaults,
    ...(resumes && { replacementDefaults: pick }),
    ...(workingDirectory && { workingDirectory }),
  }

  if (resumes) {
    // Resuming may immediately replay output, before the RPC response.
    onResume?.(stored.openabSessionId, defaults, workingDirectory)
    const { alive } = await client.loadSession(
      stored.openabSessionId,
      RUNTIME_CWD,
      mcpServers,
      systemPrompt,
      sessionRuntime,
    )

    // Resume succeeded at the gateway, but the pool may have lost the
    // inner agent session (pod restarted, idle reap). Keep the placement
    // and session id, but treat the turn as fresh so the history preamble
    // restores the conversation's context.
    if (!alive) {
      logEvent('warn', 'agent.openab_session.inner_session_lost', {
        team_id: teamId,
        session_id: conversationId,
        openab_session_id: stored.openabSessionId,
      })
      await markConversationWorkLost(conversationId, teamId, 'session_lost')
    }
    const restarted = alive ? undefined : await restartOnSavedPick(conversationId, teamId)

    return {
      openabSessionId: stored.openabSessionId,
      fresh: !alive,
      defaults: restarted ?? defaults,
      workingDirectory,
    }
  }
  const { sessionId: openabSessionId } = await client.createSession(
    RUNTIME_CWD,
    mcpServers,
    systemPrompt,
    sessionRuntime,
  )

  // A new session holds none of the earlier turns. On record until a prompt takes it, so a turn
  // lost before then is resent with the history. Written first: a session is never attached
  // without it.
  await markConversationWorkLost(conversationId, teamId, 'session_lost')

  // Placement is part of the conversation's durable identity. Never start a
  // prompt on process-local state if another replica could not recover this
  // exact runtime/session binding.
  await setConversationPreviewAttachment(conversationId, teamId, {
    openabSessionId,
    // The computer's own address, whoever's turn made it: an owner's check then matches too.
    runtimeUrl: runtimeAddress(endpoint.url),
    runtimeDefaults: defaults,
  })

  return { openabSessionId, fresh: true, defaults, workingDirectory }
}

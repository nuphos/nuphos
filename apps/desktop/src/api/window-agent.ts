import type {
  AgentAuditConversationsPage,
  AgentAuditEventsPage,
  AgentAuditListArgs,
  AgentComplianceExportResult,
  AgentJournalResponse,
  AgentMemoryIngestEventPage,
  AgentMemoryItem,
  AgentMemoryPage,
  AgentMemoryScope,
  AgentMemoryScorecard,
} from './agent-audit-types.ts'
import type { AgentDecisionApi, AgentStartArgs } from './agent-chat-types.ts'
import type { ConversationMoveCheck } from './agent-types.ts'
import type {
  AgentTrigger,
  DeleteAgentTriggerResult,
  UpdateAgentTriggerInput,
} from './agent-trigger-types.ts'
import type {
  AgentConversationCredentialsResponse,
  AgentConversationDetail,
  AgentConversationMessagesPage,
  AgentConversationsPage,
  AgentCredentialOptions,
  AgentCredentialSelection,
  AgentPersistedMessage,
  AgentSlackThread,
} from './agent-types.ts'
import type { LocalSessionImportResult, LocalSessionSource } from './app-types.ts'
import type { Plan, PlansPage } from './plan-types.ts'
import type { SessionConfigSelection, SessionConfigState } from './session-config-types'
import type { CloudCliProvider, CloudCliProbe } from '../lib/cloudCli.ts'
import type { AgentProvider } from '../types/runtime.ts'

/** What one archive or restore moved: a Bot goes with its chats. Absent from older servers. */
export type ArchiveResult = {
  ok: boolean
  archived: boolean
  sessionIds?: string[]
  botSessionId?: string
}

export type WindowAgentApi = AgentDecisionApi & {
  cloudProbeCliVersion(provider: CloudCliProvider, probeId?: string): Promise<string | null>
  cloudProbeCli(provider: CloudCliProvider): Promise<CloudCliProbe>
  agentCheckConversationMove(
    sessionId: string,
    teamId: string,
    runtimeId: string,
  ): Promise<ConversationMoveCheck>
  agentMoveConversationRuntime(
    sessionId: string,
    teamId: string,
    runtimeId: string,
    grantComputerUse?: boolean,
  ): Promise<{
    runtimeId: string
    runtimeLabel: string
    agentRuntime: AgentProvider
  }>
  agentImportLocalSession(args: {
    source: LocalSessionSource
    id: string
    teamId: string
    runtimeId: string
    agentRuntime: AgentProvider
    permissionMode: 'auto' | 'bypass'
    withChildren?: boolean
  }): Promise<LocalSessionImportResult>
  agentGetSessionConfig(sessionId: string, teamId: string): Promise<SessionConfigState>
  agentSetSessionConfig(
    sessionId: string,
    teamId: string,
    selection: SessionConfigSelection,
  ): Promise<SessionConfigState>
  agentStart(args: AgentStartArgs): Promise<void>
  agentSetVisibleSessions(sessionIds: string[]): Promise<void>
  agentNotifyStopped(args: {
    title: string
    body: string
    sessionId: string
    teamId?: string
  }): Promise<void>
  agentAbort(streamId: string): Promise<{
    status: 'local' | 'forwarded' | 'not_found' | 'unauthenticated' | 'failed'
    detail?: string
  }>
  agentReportFailure(streamId: string, payload: Record<string, unknown>): Promise<void>
  agentFollowChanges(teamId: string): Promise<void>
  agentAbortClientTools(sessionId: string): Promise<void>
  agentExecuteClientTool(args: {
    sessionId: string
    toolCallId: string
    toolName: string
    input: unknown
  }): Promise<unknown>
  agentListConversations(
    teamId: string,
    options?: {
      cursor?: string
      limit?: number
      scope?: 'mine' | 'team' | 'shared'
      ownerId?: string
      search?: string
      archived?: 'exclude' | 'only'
      sort?: 'activity' | 'created' | 'archived'
      pendingDecision?: boolean
      includeOnboarding?: boolean
      kind?: 'channel'
    },
  ): Promise<AgentConversationsPage>
  agentRenameConversation(
    sessionId: string,
    title: string,
    teamId?: string,
  ): Promise<{ title: string }>
  agentSetConversationArchived(
    sessionId: string,
    archived: boolean,
    teamId?: string,
  ): Promise<ArchiveResult>
  agentSetConversationWatched(
    sessionId: string,
    watching: boolean,
    teamId?: string,
  ): Promise<{ ok: boolean; watching: boolean }>
  agentUnlinkConversationParent(sessionId: string, teamId?: string): Promise<{ ok: boolean }>
  agentRecordFork(
    sessionId: string,
    forkSessionId: string,
    teamId?: string,
  ): Promise<{ ok: boolean }>
  agentRecordEditFork(
    sessionId: string,
    forkSessionId: string,
    teamId?: string,
  ): Promise<{ ok: boolean }>
  agentMarkConversationRead(
    sessionId: string,
    seq: number,
    teamId?: string,
  ): Promise<{ activitySeq: number; readSeq: number; unread: boolean }>
  agentCancelRuntime(sessionId: string, teamId?: string): Promise<{ ok: boolean; status: string }>
  agentRetractMessage(
    sessionId: string,
    messageId: string,
    teamId?: string,
  ): Promise<{ ok: boolean }>
  agentSteerConversation(
    sessionId: string,
    text: string,
    teamId?: string,
    groupId?: string,
    queuedId?: string,
  ): Promise<{ ok: boolean; messageId: string; text?: string; upload?: Record<string, unknown> }>
  agentListQueue(
    sessionId: string,
    teamId?: string,
  ): Promise<{
    messages: { id: string; mine: boolean; text: string; unreadable?: boolean }[]
    held?: { reason: 'usage_limit'; until?: string }
  }>
  agentUnqueueMessage(
    sessionId: string,
    messageId: string,
    teamId?: string,
  ): Promise<{ ok: boolean; text: string }>
  agentReorderQueue(sessionId: string, ids: string[], teamId?: string): Promise<{ ok: boolean }>
  agentSlackPickup(
    sessionId: string,
    teamId?: string,
  ): Promise<{ status: 'bound' | 'already_bound'; slackThread: AgentSlackThread }>
  agentGetConversation(
    sessionId: string,
    teamId?: string,
    options?: { tail?: number; runtimeState?: 'omit'; messages?: 'omit' },
  ): Promise<AgentConversationDetail>
  agentGetConversationMessages(
    sessionId: string,
    args: { before: number; limit?: number },
    teamId?: string,
  ): Promise<AgentConversationMessagesPage>
  agentGetJournal(sessionId: string, teamId?: string): Promise<AgentJournalResponse>
  agentListJournalConversations(args: AgentAuditListArgs): Promise<AgentAuditConversationsPage>
  agentListJournalEvents(args: AgentAuditListArgs): Promise<AgentAuditEventsPage>
  agentExportJournal(args: AgentAuditListArgs): Promise<AgentComplianceExportResult>
  agentGetCredentialOptions(teamId?: string): Promise<AgentCredentialOptions>
  agentUpdateConversationCredentials(args: {
    sessionId: string
    teamId?: string
    credentialAccess: AgentCredentialSelection
  }): Promise<AgentConversationCredentialsResponse>
  agentSyncConversationTranscript(args: {
    sessionId: string
    agentRuntime?: AgentProvider
    runtimeId?: string
    teamId?: string
    title: string
    messages: AgentPersistedMessage[]
    baseIndex?: number
    import?: boolean
    workspace?: { kind: 'folder'; path: string }
    permissionMode?: 'auto' | 'bypass'
  }): Promise<void>
  agentDeleteConversation(sessionId: string, teamId?: string): Promise<void>
  agentSendMessageFeedback(args: {
    sessionId: string
    messageId: string
    rating: 'up' | 'down' | null
    comment?: string
    teamId?: string
  }): Promise<void>
  agentSetMessageReaction(args: {
    sessionId: string
    messageId: string
    emoji: string
    add: boolean
    teamId?: string
  }): Promise<void>
  agentListMemories(
    cursor?: string,
    limit?: number,
    teamId?: string,
    scope?: AgentMemoryScope,
    state?: 'live' | 'removed',
  ): Promise<AgentMemoryPage>
  agentGetMemory(
    memoryId: string,
    teamId?: string,
    scope?: AgentMemoryScope,
  ): Promise<AgentMemoryItem>
  agentGetMemoryIngestEvent(
    sessionId: string,
    teamId?: string,
    eventId?: string,
  ): Promise<AgentMemoryIngestEventPage>
  agentGetMemoryAttribution(
    sessionId: string,
    teamId?: string,
    turnKey?: string,
  ): Promise<{
    rows: { memoryId: string; tier: string; turnKey: string }[]
  }>
  agentGetMemoryScorecard(teamId?: string, ids?: string[]): Promise<AgentMemoryScorecard>
  agentDeleteMemory(
    memoryId: string,
    teamId?: string,
    scope?: AgentMemoryScope,
    reason?: string,
  ): Promise<void>
  agentRestoreMemory(memoryId: string, teamId?: string, scope?: AgentMemoryScope): Promise<void>
  agentGetAutoModeBypass(sessionId: string): Promise<{ enabled: boolean; bypass: boolean }>
  agentSetAutoModeBypass(
    sessionId: string,
    bypass: boolean,
  ): Promise<{ ok: boolean; bypass: boolean }>
  agentListPlans(args: {
    teamId?: string
    mine?: boolean
    cursor?: string
    limit?: number
  }): Promise<PlansPage>
  agentGetPlan(planId: string, teamId?: string): Promise<Plan>
  agentListTriggers(teamId?: string, targetSessionId?: string): Promise<AgentTrigger[]>
  agentGetTrigger(triggerId: string, teamId?: string): Promise<AgentTrigger>
  agentUpdateTrigger(
    triggerId: string,
    patch: UpdateAgentTriggerInput,
    teamId?: string,
  ): Promise<AgentTrigger>
  agentDeleteTrigger(triggerId: string, teamId?: string): Promise<DeleteAgentTriggerResult>
}

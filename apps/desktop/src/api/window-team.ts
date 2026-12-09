import type { SessionConfigPick, SessionConfigState } from './session-config-types.ts'
import type {
  LarkAvailableChat,
  LarkBindInput,
  LarkChatMapping,
  LarkConnectionStatus,
  LarkInstallation,
  LarkPairCode,
  LarkUserMapping,
  SlackChannelBot,
  SlackChannelMapping,
  SlackChannelOption,
  SlackConnectionStatus,
  SlackInstallation,
  SlackUserMapping,
  DiscordConnection,
} from '../types/messaging.ts'
import type { AtlasClustersResponse, AwsAccount, GcpProject } from '../types/provider-accounts.ts'
import type {
  AgentProvider,
  RuntimeInstance,
  RuntimeLoginStatus,
  RuntimeMetrics,
  RuntimeQuota,
  RuntimeQuotaHistoryRange,
  RuntimeQuotaHistorySeries,
  ExternalRuntimeProviderProbe,
  RegisterExternalRuntimeInput,
  UpdateRuntimeInput,
} from '../types/runtime'
import type { TeamImportPreview } from '../types/team-migration'
import type {
  TeamGoogleClient,
  AtlasTeam,
  OpenAbRuntimeStatus,
  DiscoverableTeam,
  TeamInvitation,
  TeamMember,
  TeamRole,
  HomeLayout,
  HomeLayouts,
  RuntimeFallback,
  TeamActivity,
  TeamActivityRange,
  AgentStats,
  AgentStatsQuery,
  SidebarFavoriteCloudEntry,
  SidebarFavoritesCloudSnapshot,
} from '../types/team.ts'
import type { TeamUsageAnswer, TeamUsageQuery } from '../types/usage.ts'

export type WhatsAppStatus = { connected: boolean; invalid: boolean }

export type WindowTeamApi = {
  atlasExportTeam(teamId: string): Promise<boolean>
  atlasPreviewTeamImport(): Promise<TeamImportPreview | null>
  atlasConfirmTeamImport(token: string, sourceMember?: string): Promise<AtlasTeam>
  atlasGetTeamGoogleClient(teamId: string): Promise<TeamGoogleClient>
  atlasSetTeamGoogleClient(teamId: string, clientId: string, clientSecret: string): Promise<void>
  atlasDeleteTeamGoogleClient(teamId: string): Promise<void>
  atlasStartRuntimeLogin(teamId: string, runtimeId: string): Promise<RuntimeLoginStatus>
  atlasGetRuntimeLogin(teamId: string, runtimeId: string): Promise<RuntimeLoginStatus>
  atlasCancelRuntimeLogin(teamId: string, runtimeId: string, attemptId: string): Promise<void>
  atlasSubmitRuntimeLoginCode(
    teamId: string,
    runtimeId: string,
    attemptId: string,
    code: string,
  ): Promise<RuntimeLoginStatus>
  atlasListRuntimeInstances(teamId: string): Promise<RuntimeInstance[]>
  atlasListRuntimeQuotas(teamId: string): Promise<RuntimeQuota[]>
  atlasGetRuntimeQuotaHistory(
    teamId: string,
    range: RuntimeQuotaHistoryRange,
  ): Promise<RuntimeQuotaHistorySeries[]>
  atlasProbeExternalRuntimeProvider(
    teamId: string,
    url: string,
    password: string,
  ): Promise<ExternalRuntimeProviderProbe>
  atlasRegisterExternalRuntime(
    teamId: string,
    input: RegisterExternalRuntimeInput,
  ): Promise<{ id: string }>
  atlasUpdateRuntimeInstance(
    teamId: string,
    runtimeId: string,
    input: UpdateRuntimeInput,
  ): Promise<RuntimeInstance>
  atlasRemoveRuntimeInstance(teamId: string, runtimeId: string): Promise<void>
  atlasReadRuntimeFile(
    teamId: string,
    runtimeId: string,
    sessionId: string,
    path: string,
  ): Promise<{ name: string; size: number; data: string }>
  atlasReadLinkedFile(
    teamId: string,
    runtimeId: string,
    sessionId: string,
    path: string,
  ): Promise<{ name: string; size: number; data: string; origin: 'this-computer' | 'agent' }>
  atlasOpenHtmlFile(
    local: boolean,
    teamId: string,
    runtimeId: string,
    sessionId: string,
    path: string,
  ): Promise<void>
  atlasTransferLinkedFile(
    teamId: string,
    runtimeId: string,
    sessionId: string,
    path: string,
  ): Promise<{
    groupId: string
    fileId: string
    fileName: string
    size: number
    url: string
    origin: 'this-computer' | 'agent'
  }>
  atlasTransferRuntimeFile(
    teamId: string,
    runtimeId: string,
    sessionId: string,
    path: string,
  ): Promise<{ groupId: string; fileId: string; fileName: string; size: number; url: string }>
  atlasListRuntimeFiles(
    teamId: string,
    runtimeId: string,
    sessionId: string,
    path: string,
  ): Promise<{ entries: { name: string; kind: 'directory' | 'file' }[]; truncated: boolean }>
  atlasGetRuntimeModelConfig(
    teamId: string,
    runtimeId: string,
    pick: SessionConfigPick,
  ): Promise<SessionConfigState>
  atlasRequestRuntimeUpdate(teamId: string, runtimeId: string): Promise<{ version: string }>
  /** `wake` resumes a paused Box: only a sign-in waiting for its agent asks for it. */
  atlasGetRuntimeInstanceStatus(
    teamId: string,
    runtimeId: string,
    wake?: boolean,
  ): Promise<OpenAbRuntimeStatus>
  atlasGetRuntimeInstanceMetrics(
    teamId: string,
    runtimeId: string,
    hours: number,
  ): Promise<RuntimeMetrics>

  atlasGetSidebarFavorites(teamId: string): Promise<SidebarFavoritesCloudSnapshot>
  atlasPutSidebarFavorites(
    teamId: string,
    entries: SidebarFavoriteCloudEntry[],
    expectedRevision: number,
  ): Promise<SidebarFavoritesCloudSnapshot>
  atlasGetHomeLayout(teamId: string): Promise<HomeLayouts>
  atlasGetRuntimeFallback(teamId: string): Promise<RuntimeFallback>
  atlasPutRuntimeFallback(
    teamId: string,
    runtimeId: string,
    fallbackRuntimeId: string | null,
  ): Promise<unknown>
  atlasGetTeamActivity(teamId: string, range: TeamActivityRange): Promise<TeamActivity>
  atlasGetAgentStats(teamId: string, query: AgentStatsQuery): Promise<AgentStats>
  atlasQueryTeamUsage(teamId: string, query: TeamUsageQuery): Promise<TeamUsageAnswer>
  atlasPutHomeLayout(
    teamId: string,
    scope: 'personal' | 'team',
    layout: HomeLayout | null,
  ): Promise<void>
  atlasCreateTeam(name: string): Promise<AtlasTeam>
  atlasUpdateTeam(teamId: string, input: { name: string }): Promise<AtlasTeam>
  atlasSetTeamAvatar(teamId: string, image: Uint8Array | null): Promise<AtlasTeam>
  atlasSetTeamEmailDomainDiscovery(teamId: string, enabled: boolean): Promise<AtlasTeam>
  atlasSetTeamAgentRuntime(teamId: string, runtime: AgentProvider): Promise<AtlasTeam>
  atlasListDiscoverableTeams(): Promise<DiscoverableTeam[]>
  atlasJoinDiscoverableTeam(teamId: string): Promise<AtlasTeam>
  atlasListTeamMembers(teamId: string, includeRemoved?: boolean): Promise<TeamMember[]>
  atlasListTeamInvitations(teamId: string): Promise<TeamInvitation[]>
  atlasCancelTeamInvitation(teamId: string, invitationId: string): Promise<TeamInvitation>
  atlasRemoveTeamMember(teamId: string, memberId: string): Promise<void>
  atlasDeleteTeam(teamId: string): Promise<void>
  atlasLeaveTeam(teamId: string): Promise<void>
  atlasUpdateTeamMemberRole(teamId: string, memberId: string, role: TeamRole): Promise<TeamMember>
  atlasListMyInvitations(): Promise<TeamInvitation[]>
  /** `emailSent` is false when the email failed or is not set up: the invitation still stands. */
  atlasInviteTeamMember(
    teamId: string,
    inviteeEmail: string,
    role?: TeamRole,
  ): Promise<{ invitation: TeamInvitation; emailSent: boolean }>
  atlasResendTeamInvitation(
    teamId: string,
    invitationId: string,
  ): Promise<{ invitation: TeamInvitation; emailSent: boolean }>
  atlasAcceptInvitation(invitationId: string): Promise<TeamInvitation>
  atlasRejectInvitation(invitationId: string): Promise<TeamInvitation>
  atlasListSlackChannelMappings(
    teamId: string,
  ): Promise<{ mappings: SlackChannelMapping[]; myBots: SlackChannelBot[] }>
  atlasSetSlackChannelBot(
    teamId: string,
    channel: { slackWorkspaceId: string; slackChannelId: string },
    botSessionId: string,
    answers: boolean,
  ): Promise<SlackChannelBot[]>
  atlasGetSlackConnectionStatus(teamId: string): Promise<SlackConnectionStatus>
  atlasGetSlackInstallation(
    teamId: string,
  ): Promise<{ installation: SlackInstallation | null; oauthAvailable: boolean }>
  atlasStartSlackInstall(teamId: string): Promise<void>
  atlasGetDiscordConnection(teamId: string): Promise<DiscordConnection>
  atlasDisconnectDiscord(teamId: string): Promise<void>
  atlasStartDiscordInstall(teamId: string): Promise<void>
  atlasStartDiscordLink(teamId: string): Promise<void>
  atlasCancelSlackOAuth(teamId: string): Promise<void>
  atlasDisconnectSlack(teamId: string): Promise<void>
  atlasListSlackChannels(
    teamId: string,
  ): Promise<{ slackWorkspaceId: string | null; channels: SlackChannelOption[] }>
  atlasGetMySlackUserMapping(teamId: string): Promise<SlackUserMapping | null>
  atlasLinkMySlackUser(
    teamId: string,
    input: { slackWorkspaceId: string; slackUserId: string },
  ): Promise<SlackUserMapping>
  atlasUpsertSlackChannelMapping(
    teamId: string,
    input: { slackWorkspaceId: string; slackChannelId: string; enabled?: boolean },
  ): Promise<SlackChannelMapping>
  atlasDeleteSlackChannelMapping(
    teamId: string,
    slackWorkspaceId: string,
    slackChannelId: string,
  ): Promise<void>
  atlasUpsertSlackUserMapping(
    teamId: string,
    input: {
      slackWorkspaceId: string
      slackUserId: string
      nuphosUserId: string
      enabled?: boolean
    },
  ): Promise<SlackUserMapping>
  atlasDeleteSlackUserMapping(
    teamId: string,
    slackWorkspaceId: string,
    slackUserId: string,
  ): Promise<void>
  atlasGetLarkInstallation(
    teamId: string,
  ): Promise<{ installation: LarkInstallation | null; webhookUrl: string | null }>
  atlasGetLarkConnectionStatus(teamId: string): Promise<LarkConnectionStatus>
  atlasBindLark(
    teamId: string,
    input: LarkBindInput,
  ): Promise<{ installation: LarkInstallation; webhookUrl: string }>
  atlasDisconnectLark(teamId: string): Promise<void>
  atlasListLarkChatMappings(teamId: string): Promise<LarkChatMapping[]>
  atlasListLarkAvailableChats(teamId: string): Promise<LarkAvailableChat[]>
  atlasUpsertLarkChatMapping(
    teamId: string,
    input: { chatId: string; enabled?: boolean; name?: string },
  ): Promise<LarkChatMapping>
  atlasDeleteLarkChatMapping(teamId: string, chatId: string): Promise<void>
  atlasListLarkUserMappings(teamId: string): Promise<LarkUserMapping[]>
  atlasDeleteLarkUserMapping(teamId: string, openId: string): Promise<void>
  atlasCreateLarkPairCode(teamId: string): Promise<LarkPairCode>
  atlasGetWhatsAppStatus(teamId: string): Promise<WhatsAppStatus>
  atlasConnectWhatsApp(teamId: string, apiKey: string): Promise<void>
  atlasDisconnectWhatsApp(teamId: string): Promise<void>
  atlasGetApiUrl(): Promise<string>
  atlasListClusters(teamId: string): Promise<AtlasClustersResponse>
  atlasUseCluster(
    teamId: string,
    provider: string,
    region: string,
    name: string,
  ): Promise<{ context: string; expiresAt: string | null }>
  atlasListAwsAccounts(teamId: string): Promise<AwsAccount[]>
  atlasListGcpProjects(teamId: string): Promise<GcpProject[]>
}

import type { SessionConfigPick } from './session-config-types.ts'
import type { LarkBindInput } from '../types/messaging.ts'
import type {
  AgentProvider,
  ExternalRuntimeProviderProbe,
  PairExternalRuntimeInput,
  RegisterExternalRuntimeInput,
  RuntimeQuotaHistoryRange,
  UpdateRuntimeInput,
} from '../types/runtime'
import type {
  AgentStatsQuery,
  HomeLayout,
  SidebarFavoriteCloudEntry,
  TeamActivityRange,
  TeamRole,
} from '../types/team.ts'
import type { TeamUsageQuery } from '../types/usage.ts'

export const teamApi = {
  atlasPreviewTeamImport: () => window.api.atlasPreviewTeamImport(),
  atlasConfirmTeamImport: (token: string, sourceMember?: string) =>
    window.api.atlasConfirmTeamImport(token, sourceMember),
  atlasExportTeam: (teamId: string) => window.api.atlasExportTeam(teamId),
  atlasGetTeamGoogleClient: (teamId: string) => window.api.atlasGetTeamGoogleClient(teamId),
  atlasSetTeamGoogleClient: (teamId: string, clientId: string, clientSecret: string) =>
    window.api.atlasSetTeamGoogleClient(teamId, clientId, clientSecret),
  atlasDeleteTeamGoogleClient: (teamId: string) => window.api.atlasDeleteTeamGoogleClient(teamId),
  atlasReadRuntimeFile: (teamId: string, runtimeId: string, sessionId: string, path: string) =>
    window.api.atlasReadRuntimeFile(teamId, runtimeId, sessionId, path),
  atlasReadLinkedFile: (teamId: string, runtimeId: string, sessionId: string, path: string) =>
    window.api.atlasReadLinkedFile(teamId, runtimeId, sessionId, path),
  atlasTransferLinkedFile: (teamId: string, runtimeId: string, sessionId: string, path: string) =>
    window.api.atlasTransferLinkedFile(teamId, runtimeId, sessionId, path),
  atlasOpenHtmlFile: (
    local: boolean,
    teamId: string,
    runtimeId: string,
    sessionId: string,
    path: string,
  ) => window.api.atlasOpenHtmlFile(local, teamId, runtimeId, sessionId, path),
  atlasTransferRuntimeFile: (teamId: string, runtimeId: string, sessionId: string, path: string) =>
    window.api.atlasTransferRuntimeFile(teamId, runtimeId, sessionId, path),
  atlasListRuntimeFiles: (teamId: string, runtimeId: string, sessionId: string, path: string) =>
    window.api.atlasListRuntimeFiles(teamId, runtimeId, sessionId, path),
  atlasStartRuntimeLogin: (teamId: string, runtimeId: string) =>
    window.api.atlasStartRuntimeLogin(teamId, runtimeId),
  atlasGetRuntimeLogin: (teamId: string, runtimeId: string) =>
    window.api.atlasGetRuntimeLogin(teamId, runtimeId),
  atlasCancelRuntimeLogin: (teamId: string, runtimeId: string, attemptId: string) =>
    window.api.atlasCancelRuntimeLogin(teamId, runtimeId, attemptId),
  atlasSubmitRuntimeLoginCode: (
    teamId: string,
    runtimeId: string,
    attemptId: string,
    code: string,
  ) => window.api.atlasSubmitRuntimeLoginCode(teamId, runtimeId, attemptId, code),
  atlasListRuntimeInstances: (teamId: string) => window.api.atlasListRuntimeInstances(teamId),
  atlasListRuntimeQuotas: (teamId: string) => window.api.atlasListRuntimeQuotas(teamId),
  atlasGetRuntimeQuotaHistory: (teamId: string, range: RuntimeQuotaHistoryRange) =>
    window.api.atlasGetRuntimeQuotaHistory(teamId, range),
  atlasProbeExternalRuntimeProvider: (
    teamId: string,
    url: string,
    password: string,
  ): Promise<ExternalRuntimeProviderProbe> =>
    window.api.atlasProbeExternalRuntimeProvider(teamId, url, password),
  atlasRegisterExternalRuntime: (teamId: string, input: RegisterExternalRuntimeInput) =>
    window.api.atlasRegisterExternalRuntime(teamId, input),
  atlasPairExternalRuntime: (teamId: string, input: PairExternalRuntimeInput) =>
    window.api.atlasPairExternalRuntime(teamId, input),
  atlasUpdateRuntimeInstance: (teamId: string, runtimeId: string, input: UpdateRuntimeInput) =>
    window.api.atlasUpdateRuntimeInstance(teamId, runtimeId, input),
  atlasRemoveRuntimeInstance: (teamId: string, runtimeId: string) =>
    window.api.atlasRemoveRuntimeInstance(teamId, runtimeId),
  atlasGetRuntimeModelConfig: (teamId: string, runtimeId: string, pick: SessionConfigPick) =>
    window.api.atlasGetRuntimeModelConfig(teamId, runtimeId, pick),
  atlasRequestRuntimeUpdate: (teamId: string, runtimeId: string) =>
    window.api.atlasRequestRuntimeUpdate(teamId, runtimeId),
  atlasGetRuntimeInstanceStatus: (teamId: string, runtimeId: string, wake?: boolean) =>
    window.api.atlasGetRuntimeInstanceStatus(teamId, runtimeId, wake),
  atlasGetRuntimeInstanceMetrics: (teamId: string, runtimeId: string, hours: number) =>
    window.api.atlasGetRuntimeInstanceMetrics(teamId, runtimeId, hours),

  atlasGetSidebarFavorites: (teamId: string) => window.api.atlasGetSidebarFavorites(teamId),
  atlasPutSidebarFavorites: (
    teamId: string,
    entries: SidebarFavoriteCloudEntry[],
    expectedRevision: number,
  ) => window.api.atlasPutSidebarFavorites(teamId, entries, expectedRevision),
  atlasGetHomeLayout: (teamId: string) => window.api.atlasGetHomeLayout(teamId),
  atlasGetRuntimeFallback: (teamId: string) => window.api.atlasGetRuntimeFallback(teamId),
  atlasPutRuntimeFallback: (teamId: string, runtimeId: string, fallbackRuntimeId: string | null) =>
    window.api.atlasPutRuntimeFallback(teamId, runtimeId, fallbackRuntimeId),
  atlasGetTeamActivity: (teamId: string, range: TeamActivityRange) =>
    window.api.atlasGetTeamActivity(teamId, range),
  atlasGetAgentStats: (teamId: string, query: AgentStatsQuery) =>
    window.api.atlasGetAgentStats(teamId, query),
  atlasQueryTeamUsage: (teamId: string, query: TeamUsageQuery) =>
    window.api.atlasQueryTeamUsage(teamId, query),
  atlasPutHomeLayout: (teamId: string, scope: 'personal' | 'team', layout: HomeLayout | null) =>
    window.api.atlasPutHomeLayout(teamId, scope, layout),
  atlasCreateTeam: (name: string) => window.api.atlasCreateTeam(name),
  atlasUpdateTeam: (teamId: string, input: { name: string }) =>
    window.api.atlasUpdateTeam(teamId, input),
  atlasSetTeamAvatar: (teamId: string, image: Uint8Array | null) =>
    window.api.atlasSetTeamAvatar(teamId, image),
  atlasSetTeamEmailDomainDiscovery: (teamId: string, enabled: boolean) =>
    window.api.atlasSetTeamEmailDomainDiscovery(teamId, enabled),
  atlasSetTeamBlockedCodexModels: (teamId: string, models: string[]) =>
    window.api.atlasSetTeamBlockedCodexModels(teamId, models),
  atlasSetTeamAgentRuntime: (teamId: string, runtime: AgentProvider) =>
    window.api.atlasSetTeamAgentRuntime(teamId, runtime),
  atlasListDiscoverableTeams: () => window.api.atlasListDiscoverableTeams(),
  atlasJoinDiscoverableTeam: (teamId: string) => window.api.atlasJoinDiscoverableTeam(teamId),
  atlasListTeamMembers: (teamId: string, includeRemoved?: boolean) =>
    window.api.atlasListTeamMembers(teamId, includeRemoved),
  atlasListTeamInvitations: (teamId: string) => window.api.atlasListTeamInvitations(teamId),
  atlasCancelTeamInvitation: (teamId: string, invitationId: string) =>
    window.api.atlasCancelTeamInvitation(teamId, invitationId),
  atlasRemoveTeamMember: (teamId: string, memberId: string) =>
    window.api.atlasRemoveTeamMember(teamId, memberId),
  atlasDeleteTeam: (teamId: string) => window.api.atlasDeleteTeam(teamId),
  atlasLeaveTeam: (teamId: string) => window.api.atlasLeaveTeam(teamId),
  atlasUpdateTeamMemberRole: (teamId: string, memberId: string, role: TeamRole) =>
    window.api.atlasUpdateTeamMemberRole(teamId, memberId, role),
  atlasListMyInvitations: () => window.api.atlasListMyInvitations(),
  atlasInviteTeamMember: (teamId: string, inviteeEmail: string, role?: TeamRole) =>
    window.api.atlasInviteTeamMember(teamId, inviteeEmail, role),
  atlasResendTeamInvitation: (teamId: string, invitationId: string) =>
    window.api.atlasResendTeamInvitation(teamId, invitationId),
  atlasAcceptInvitation: (invitationId: string) => window.api.atlasAcceptInvitation(invitationId),
  atlasRejectInvitation: (invitationId: string) => window.api.atlasRejectInvitation(invitationId),
  atlasListSlackChannelMappings: (teamId: string) =>
    window.api.atlasListSlackChannelMappings(teamId),
  atlasSetSlackChannelBot: (
    teamId: string,
    channel: { slackWorkspaceId: string; slackChannelId: string },
    botSessionId: string,
    answers: boolean,
  ) => window.api.atlasSetSlackChannelBot(teamId, channel, botSessionId, answers),
  atlasGetSlackConnectionStatus: (teamId: string) =>
    window.api.atlasGetSlackConnectionStatus(teamId),
  atlasGetSlackInstallation: (teamId: string) => window.api.atlasGetSlackInstallation(teamId),
  atlasStartSlackInstall: (teamId: string) => window.api.atlasStartSlackInstall(teamId),
  atlasGetDiscordConnection: (teamId: string) => window.api.atlasGetDiscordConnection(teamId),
  atlasDisconnectDiscord: (teamId: string) => window.api.atlasDisconnectDiscord(teamId),
  atlasStartDiscordInstall: (teamId: string) => window.api.atlasStartDiscordInstall(teamId),
  atlasStartDiscordLink: (teamId: string) => window.api.atlasStartDiscordLink(teamId),
  atlasCancelSlackOAuth: (teamId: string) => window.api.atlasCancelSlackOAuth(teamId),
  atlasDisconnectSlack: (teamId: string) => window.api.atlasDisconnectSlack(teamId),
  atlasListSlackChannels: (teamId: string) => window.api.atlasListSlackChannels(teamId),
  atlasGetMySlackUserMapping: (teamId: string) => window.api.atlasGetMySlackUserMapping(teamId),
  atlasLinkMySlackUser: (
    teamId: string,
    input: { slackWorkspaceId: string; slackUserId: string },
  ) => window.api.atlasLinkMySlackUser(teamId, input),
  atlasUpsertSlackChannelMapping: (
    teamId: string,
    input: { slackWorkspaceId: string; slackChannelId: string; enabled?: boolean },
  ) => window.api.atlasUpsertSlackChannelMapping(teamId, input),
  atlasDeleteSlackChannelMapping: (
    teamId: string,
    slackWorkspaceId: string,
    slackChannelId: string,
  ) => window.api.atlasDeleteSlackChannelMapping(teamId, slackWorkspaceId, slackChannelId),
  atlasUpsertSlackUserMapping: (
    teamId: string,
    input: {
      slackWorkspaceId: string
      slackUserId: string
      nuphosUserId: string
      enabled?: boolean
    },
  ) => window.api.atlasUpsertSlackUserMapping(teamId, input),
  atlasDeleteSlackUserMapping: (teamId: string, slackWorkspaceId: string, slackUserId: string) =>
    window.api.atlasDeleteSlackUserMapping(teamId, slackWorkspaceId, slackUserId),
  atlasGetLarkInstallation: (teamId: string) => window.api.atlasGetLarkInstallation(teamId),
  atlasGetLarkConnectionStatus: (teamId: string) => window.api.atlasGetLarkConnectionStatus(teamId),
  atlasBindLark: (teamId: string, input: LarkBindInput) => window.api.atlasBindLark(teamId, input),
  atlasDisconnectLark: (teamId: string) => window.api.atlasDisconnectLark(teamId),
  atlasListLarkChatMappings: (teamId: string) => window.api.atlasListLarkChatMappings(teamId),
  atlasListLarkAvailableChats: (teamId: string) => window.api.atlasListLarkAvailableChats(teamId),
  atlasUpsertLarkChatMapping: (
    teamId: string,
    input: { chatId: string; enabled?: boolean; name?: string },
  ) => window.api.atlasUpsertLarkChatMapping(teamId, input),
  atlasDeleteLarkChatMapping: (teamId: string, chatId: string) =>
    window.api.atlasDeleteLarkChatMapping(teamId, chatId),
  atlasListLarkUserMappings: (teamId: string) => window.api.atlasListLarkUserMappings(teamId),
  atlasDeleteLarkUserMapping: (teamId: string, openId: string) =>
    window.api.atlasDeleteLarkUserMapping(teamId, openId),
  atlasCreateLarkPairCode: (teamId: string) => window.api.atlasCreateLarkPairCode(teamId),
  atlasGetApiUrl: () => window.api.atlasGetApiUrl(),
  atlasListClusters: (teamId: string) => window.api.atlasListClusters(teamId),
  atlasUseCluster: (teamId: string, provider: string, region: string, name: string) =>
    window.api.atlasUseCluster(teamId, provider, region, name),
  atlasListAwsAccounts: (teamId: string) => window.api.atlasListAwsAccounts(teamId),
  atlasListGcpProjects: (teamId: string) => window.api.atlasListGcpProjects(teamId),
}

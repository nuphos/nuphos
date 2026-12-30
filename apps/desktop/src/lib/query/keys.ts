/** Every query key starts with its scope, so one `invalidateQueries` on a prefix refreshes all
 *  of it. Build keys here, never inline. */
export const queryKeys = {
  /** The public Bot template catalog: the same for every team. */
  botTemplates: () => ['bot-templates'] as const,
  team: (teamId: string) => ['team', teamId] as const,
  /** The people and Bots a chat can bring in. Under the team, so a Bot made public refreshes it. */
  teamDirectory: (teamId: string) => [...queryKeys.team(teamId), 'directory'] as const,
  /** The Boards pinned to a Bot's details. */
  botPinnedBoards: (teamId: string, botId: string) =>
    [...queryKeys.team(teamId), 'bot-pinned-boards', botId] as const,
  /** The chats teammates brought one of the viewer's Bots into without them. */
  botGuestChats: (teamId: string, botId: string) =>
    [...queryKeys.team(teamId), 'bot-guest-chats', botId] as const,
  /** Under `botGuestChats`, so refreshing the list refreshes what was read from its chats. */
  botGuestChat: (teamId: string, botId: string, chatId: string) =>
    [...queryKeys.botGuestChats(teamId, botId), chatId] as const,
  teamMembers: (teamId: string) => [...queryKeys.team(teamId), 'members'] as const,
  /** Under `teamMembers`, so refreshing the members refreshes this too. */
  teamMembersWithRemoved: (teamId: string) =>
    [...queryKeys.teamMembers(teamId), 'with-removed'] as const,
  /** The Chats the sidebar lists: the viewer's agents and the channels they joined. */
  agentSessions: (teamId: string) => [...queryKeys.team(teamId), 'agent-sessions'] as const,
  /** The people in one chat. */
  participants: (teamId: string, sessionId: string) =>
    [...queryKeys.team(teamId), 'participants', sessionId] as const,
  inbox: (teamId: string) => [...queryKeys.team(teamId), 'inbox'] as const,
  channelMentions: (teamId: string) => [...queryKeys.team(teamId), 'channel-mentions'] as const,
  credentialOptions: (teamId: string) => [...queryKeys.team(teamId), 'credential-options'] as const,
  channel: (teamId: string, channelId: string) =>
    [...queryKeys.team(teamId), 'channel', channelId] as const,
  /** What the objects posts point to are now (#6602), each read once for every post naming it. */
  entityRefs: (teamId: string) => [...queryKeys.team(teamId), 'entity-ref'] as const,
  entityRef: (teamId: string, kind: string, id: string) =>
    [...queryKeys.entityRefs(teamId), kind, id] as const,
  /** A Task's transcript as last read, so it opens without a read first. */
  task: (teamId: string, sessionId: string) =>
    [...queryKeys.team(teamId), 'task', sessionId] as const,
  /** The computers in a team the viewer manages: they sign those computers' agents in. */
  managedComputers: (teamId: string) => [...queryKeys.team(teamId), 'managed-computers'] as const,
  runtimeInstances: (teamId: string) => [...queryKeys.team(teamId), 'runtime-instances'] as const,
  /** Under `runtimeInstances`, so a computer added or removed reads its team's list again too. */
  teamComputers: (teamId: string) =>
    [...queryKeys.runtimeInstances(teamId), 'team-computers'] as const,
  runtimeQuotas: (teamId: string) => [...queryKeys.team(teamId), 'runtime-quotas'] as const,
  voiceUsage: (teamId: string) => [...queryKeys.team(teamId), 'voice-usage'] as const,
  runtimeQuotaHistory: (teamId: string, range: string) =>
    [...queryKeys.team(teamId), 'runtime-quota-history', range] as const,
  teamUsage: (teamId: string, query: object) =>
    [...queryKeys.team(teamId), 'team-usage', query] as const,
  /** Under `runtimeInstances`, so a change to the agents reads their status again too. */
  runtimeStatus: (teamId: string, runtimeId: string) =>
    [...queryKeys.runtimeInstances(teamId), runtimeId, 'status'] as const,
  /** The model a runtime answers with by default. Under `runtimeInstances`, like its status. */
  runtimeModel: (teamId: string, runtimeId: string) =>
    [...queryKeys.runtimeInstances(teamId), runtimeId, 'model'] as const,
  runtimeMetrics: (teamId: string, runtimeId: string, hours: number) =>
    [...queryKeys.team(teamId), 'runtime-metrics', runtimeId, hours] as const,
  runtimeFallback: (teamId: string) => [...queryKeys.team(teamId), 'runtime-fallback'] as const,
  iamPermissions: (teamId: string, provider: string, id: string, principal = '') =>
    [...queryKeys.team(teamId), 'iam', provider, id, principal] as const,
  audit: (teamId: string, ...filters: (string | boolean)[]) =>
    [...queryKeys.team(teamId), 'audit', ...filters] as const,
  memoryScope: (teamId: string, scope: string) =>
    [...queryKeys.team(teamId), 'memories', scope] as const,
  /** Under `memoryScope`, so a change marks both the live and the removed list. */
  memories: (teamId: string, scope: string, state = 'live') =>
    [...queryKeys.memoryScope(teamId, scope), state] as const,
  /** The team's Boards (#5413); a board and its items sit under it. */
  teamBoards: (teamId: string) => [...queryKeys.team(teamId), 'boards'] as const,
  teamBoard: (teamId: string, boardId: string) =>
    [...queryKeys.teamBoards(teamId), boardId] as const,
  teamBoardWake: (teamId: string, boardId: string, requestId: string) =>
    [...queryKeys.teamBoard(teamId, boardId), 'wake', requestId] as const,
  teamBoardItems: (teamId: string, boardId: string) =>
    [...queryKeys.teamBoard(teamId, boardId), 'items'] as const,
  teamBoardRunners: (teamId: string, boardId: string) =>
    [...queryKeys.teamBoard(teamId, boardId), 'runners'] as const,
  webhooks: (teamId: string) => [...queryKeys.team(teamId), 'webhooks'] as const,
  mcpServers: (teamId: string) => [...queryKeys.team(teamId), 'mcp-servers'] as const,
  mcpOAuthCallback: (teamId: string) => [...queryKeys.team(teamId), 'mcp-oauth-callback'] as const,
  mcpConnectionCheck: (teamId: string, serverId: string, savedAt: string) =>
    [...queryKeys.team(teamId), 'mcp-connection-check', serverId, savedAt] as const,
  grafanaInstances: (teamId: string) => [...queryKeys.team(teamId), 'grafana'] as const,
  /** Under `grafanaInstances`, so refreshing the bindings refreshes what was read through them. */
  grafana: (teamId: string, instanceId: string, ...rest: string[]) =>
    [...queryKeys.grafanaInstances(teamId), instanceId, ...rest] as const,
  /** A Cloudflare account's resources, e.g. `cloudflare(teamId, accountId, 'pages', name)`. */
  cloudflare: (teamId: string, accountId: string, ...resource: string[]) =>
    [...queryKeys.team(teamId), 'cloudflare', accountId, ...resource] as const,
  betterStack: (teamId: string, integrationId: string, ...resource: string[]) =>
    [...queryKeys.team(teamId), 'betterstack', integrationId, ...resource] as const,
  /** The signed-in user's vault: its devices, and its item names. */
  vault: (userId: string) => ['user', userId, 'vault'] as const,
  vaultItems: (userId: string) => [...queryKeys.vault(userId), 'items'] as const,
  /** Who holds the team key of end-to-end encryption, and whether it is backed up. */
  teamKey: (teamId: string) => [...queryKeys.team(teamId), 'team-key'] as const,
  teamGoogleClient: (teamId: string) => [...queryKeys.team(teamId), 'google-client'] as const,
  /** The signed-in member's own data. Leaving an account reloads every window, so it is not
   *  keyed by member. */
  me: () => ['me'] as const,
  personalCredentials: () => [...queryKeys.me(), 'personal-credentials'] as const,
  signInSessions: () => [...queryKeys.me(), 'sign-in-sessions'] as const,
  /** What agents ran on this computer. */
  deviceAudit: () => ['device', 'audit'] as const,
  /** A cloud resource list, by its `withResourceListCache` key. */
  resourceList: (cacheKey: string) => ['resource-list', cacheKey] as const,
  /** A bucket's objects, scoped by the bucket list's key, which names the team, account and role. */
  s3Bucket: (scope: string, bucket: string) => ['aws-s3', scope, bucket] as const,
  s3Objects: (scope: string, bucket: string, prefix: string) =>
    [...queryKeys.s3Bucket(scope, bucket), 'objects', prefix] as const,
  s3Object: (scope: string, bucket: string, key: string, part: 'preview' | 'download-url') =>
    [...queryKeys.s3Bucket(scope, bucket), part, key] as const,
  /** One Lambda function's reads, scoped like `s3Bucket`. */
  lambda: (scope: string, region: string, name: string, ...part: (string | number)[]) =>
    ['aws-lambda', scope, region, name, ...part] as const,
  cloudWatchAlarm: (scope: string, arn: string, ...part: (string | number)[]) =>
    ['aws-cloudwatch-alarm', scope, arn, ...part] as const,
  /** CloudWatch metrics for one region, scoped like `s3Bucket`. */
  cloudWatchMetrics: (scope: string, region: string, ...part: (string | number)[]) =>
    ['aws-cloudwatch-metrics', scope, region, ...part] as const,
  complianceTests: (teamId: string, provider: string, integrationId: string) =>
    [...queryKeys.team(teamId), 'compliance-tests', provider, integrationId] as const,
}

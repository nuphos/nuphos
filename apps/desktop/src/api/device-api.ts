import type {
  AgentDeviceListOptions,
  BoxAccess,
  CustomProviderAgent,
  CustomAgentInput,
  CustomProviderInput,
  LocalAgentProvider,
  LocalRuntimeState,
  LocalShareInput,
  SleepPreferences,
  ShareTrustDuration,
  VaultRef,
} from './device-types.ts'
import type { LocalEnvironmentReport } from './local-environment.ts'

export const deviceApi = {
  deviceGetIdentity: () => window.api.deviceGetIdentity(),
  deviceSetLabel: (label: string) => window.api.deviceSetLabel(label),
  /** Ends a phone watching this dock tab (`dock-tabs.ts`). */
  stopDockTabWatch: (tabId: string) => window.api.stopDockTabWatch(tabId),
  /** The person came to an agent's dock tab, or left it; leaving one it was shown wakes the agent. */
  agentTabOnScreen: (tabId: string, shown: boolean) => window.api.agentTabOnScreen(tabId, shown),
  deviceListAudit: (before?: string) => window.api.deviceListAudit(before),
  localRuntimeApplyApiKey: (provider: 'claude-code' | 'codex', key: string | null) =>
    window.api.localRuntimeApplyApiKey(provider, key),
  localRuntimeSetCustomProvider: (
    provider: CustomProviderAgent,
    value: CustomProviderInput | null,
    instanceId?: string,
  ) => window.api.localRuntimeSetCustomProvider(provider, value, instanceId),
  localRuntimeSetCustomAgent: (value: CustomAgentInput | null) =>
    window.api.localRuntimeSetCustomAgent(value),
  localRuntimeCheckCustomProvider: (
    provider: CustomProviderAgent,
    value: CustomProviderInput,
    instanceId?: string,
  ) => window.api.localRuntimeCheckCustomProvider(provider, value, instanceId),
  localRuntimeSubmitClaudeLoginCode: (code: string) =>
    window.api.localRuntimeSubmitClaudeLoginCode(code),
  localRuntimeStartClaudeLogin: () => window.api.localRuntimeStartClaudeLogin(),
  localRuntimeStartCodexLogin: () => window.api.localRuntimeStartCodexLogin(),
  localRuntimeCancelClaudeLogin: () => window.api.localRuntimeCancelClaudeLogin(),
  localRuntimeCancelCodexLogin: () => window.api.localRuntimeCancelCodexLogin(),
  localRuntimeSetSleepPreferences: (value: SleepPreferences) =>
    window.api.localRuntimeSetSleepPreferences(value),
  localRuntimeGetState: () => window.api.localRuntimeGetState(),
  onLocalRuntimeState: (cb: (state: LocalRuntimeState) => void) =>
    window.api.onLocalRuntimeState(cb),
  localRuntimeRefresh: () => window.api.localRuntimeRefresh(),
  localRuntimeAdopt: (provider: LocalAgentProvider) => window.api.localRuntimeAdopt(provider),
  localRuntimeFindInstalled: () => window.api.localRuntimeFindInstalled(),
  localRuntimeRefreshModels: (pickerOpened?: boolean) =>
    window.api.localRuntimeRefreshModels(pickerOpened),
  localRuntimeUpdateAgent: (provider: LocalAgentProvider) =>
    window.api.localRuntimeUpdateAgent(provider),
  localRuntimeInstallAgent: (provider: LocalAgentProvider) =>
    window.api.localRuntimeInstallAgent(provider),
  localRuntimeLatestAgentVersions: () => window.api.localRuntimeLatestAgentVersions(),
  localRuntimeOpenWorkspace: () => window.api.localRuntimeOpenWorkspace(),
  localRuntimeSetEnvironmentSessions: (
    teamId: string,
    sessions: { sessionId: string; rootDir: string }[],
  ) => window.api.localRuntimeSetEnvironmentSessions(teamId, sessions),
  localRuntimeEnvironments: () => window.api.localRuntimeEnvironments(),
  onLocalEnvironments: (cb: (reports: LocalEnvironmentReport[]) => void) =>
    window.api.onLocalEnvironments(cb),
  boxListDevices: (options?: AgentDeviceListOptions) => window.api.boxListDevices(options),
  boxCreate: (
    label?: string,
    teamId?: string,
    vcpus?: number,
    access?: BoxAccess,
    instaboxAccountId?: string,
  ) => window.api.boxCreate(label, teamId, vcpus, access, instaboxAccountId),
  instaboxAccounts: (teamId: string) => window.api.instaboxAccounts(teamId),
  bindInstaboxAccount: (teamId: string, label: string, apiKey: string) =>
    window.api.bindInstaboxAccount(teamId, label, apiKey),
  unbindInstaboxAccount: (teamId: string, accountId: string) =>
    window.api.unbindInstaboxAccount(teamId, accountId),
  replaceInstaboxKey: (teamId: string, accountId: string, apiKey: string) =>
    window.api.replaceInstaboxKey(teamId, accountId, apiKey),
  instaboxSizes: (teamId: string, accountId: string) => window.api.instaboxSizes(teamId, accountId),
  boxPause: (deviceId: string, teamId: string) => window.api.boxPause(deviceId, teamId),
  boxResume: (deviceId: string, teamId: string) => window.api.boxResume(deviceId, teamId),
  boxDelete: (deviceId: string, teamId: string) => window.api.boxDelete(deviceId, teamId),
  deviceRemove: (deviceId: string, teamId: string) => window.api.deviceRemove(deviceId, teamId),
  deviceAppUpdate: (deviceId: string, teamId: string) =>
    window.api.deviceAppUpdate(deviceId, teamId),
  boxClearCaches: (deviceId: string, teamId: string) => window.api.boxClearCaches(deviceId, teamId),
  deviceSetAutoInstall: (deviceId: string, teamId: string, enabled: boolean) =>
    window.api.deviceSetAutoInstall(deviceId, teamId, enabled),
  deviceSetMemoryProtection: (
    deviceId: string,
    teamId: string,
    prefs: { enabled: boolean; stopDocker: boolean },
  ) => window.api.deviceSetMemoryProtection(deviceId, teamId, prefs),
  boxJoinToken: () => window.api.boxJoinToken(),
  sshHosts: () => window.api.sshHosts(),
  sshJoin: (id: string, target: string) => window.api.sshJoin(id, target),
  sshJoinCancel: (id: string) => window.api.sshJoinCancel(id),
  onSshJoinOutput: (cb: (id: string, text: string) => void) => window.api.onSshJoinOutput(cb),
  openSessionDesktop: (teamId: string, sessionId: string) =>
    window.api.openSessionDesktop(teamId, sessionId),
  boxCreateAgent: (
    deviceId: string,
    teamId: string,
    provider: LocalAgentProvider,
    label?: string,
  ) => window.api.boxCreateAgent(deviceId, teamId, provider, label),
  boxRemoveAgent: (deviceId: string, teamId: string, instanceId: string, offline = false) =>
    window.api.boxRemoveAgent(deviceId, teamId, instanceId, offline),
  boxVaultTokens: (deviceId: string, teamId: string, instanceId?: string) =>
    window.api.boxVaultTokens(deviceId, teamId, instanceId),
  boxUseVaultToken: (
    deviceId: string,
    teamId: string,
    instanceId: string | undefined,
    token: VaultRef | null,
  ) => window.api.boxUseVaultToken(deviceId, teamId, instanceId, token),
  boxRenameAgent: (deviceId: string, teamId: string, agent: string, label: string) =>
    window.api.boxRenameAgent(deviceId, teamId, agent, label),
  boxRename: (deviceId: string, teamId: string, label: string) =>
    window.api.boxRename(deviceId, teamId, label),
  boxSetAccess: (deviceId: string, teamId: string, access: BoxAccess) =>
    window.api.boxSetAccess(deviceId, teamId, access),
  localShareGet: (deviceId: string, teamId: string) => window.api.localShareGet(deviceId, teamId),
  deviceAccessHistory: (deviceId: string, teamId: string, before?: string) =>
    window.api.deviceAccessHistory(deviceId, teamId, before),
  localShareSet: (deviceId: string, teamId: string, input: LocalShareInput) =>
    window.api.localShareSet(deviceId, teamId, input),
  localShareApprovals: (teamId: string) => window.api.localShareApprovals(teamId),
  localShareStatus: (sessionId: string) => window.api.localShareStatus(sessionId),
  localShareDecide: (approvalId: string, approve: boolean, trust?: ShareTrustDuration) =>
    window.api.localShareDecide(approvalId, approve, trust),
  localShareTrusts: (deviceId: string, teamId: string) =>
    window.api.localShareTrusts(deviceId, teamId),
  localShareUntrust: (deviceId: string, teamId: string, actorId: string) =>
    window.api.localShareUntrust(deviceId, teamId, actorId),
  localShareNotify: (approvalId: string, teamId: string, title: string, body: string) =>
    window.api.localShareNotify(approvalId, teamId, title, body),
  computerNotifyShared: (key: string, teamId: string, title: string, body: string) =>
    window.api.computerNotifyShared(key, teamId, title, body),
  runtimeSignInAsk: (teamId: string, runtimeId: string, sessionId: string) =>
    window.api.runtimeSignInAsk(teamId, runtimeId, sessionId),
  runtimeSignInSettle: (teamId: string, runtimeId: string) =>
    window.api.runtimeSignInSettle(teamId, runtimeId),
  boxUsage: (teamId: string) => window.api.boxUsage(teamId),
  boxUsageHistory: (teamId: string, range: '1d' | '7d' | '30d') =>
    window.api.boxUsageHistory(teamId, range),
  boxBillingPage: (teamId: string, vcpus?: number) => window.api.boxBillingPage(teamId, vcpus),
  boxBillingSummary: (teamId: string) => window.api.boxBillingSummary(teamId),
}

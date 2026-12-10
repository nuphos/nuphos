import type {
  AgentDevice,
  AgentDeviceList,
  AgentDeviceListOptions,
  BillingSummary,
  BoxAccess,
  BoxSize,
  BoxStatus,
  BoxUsage,
  BoxUsageHistory,
  CustomProviderAgent,
  CustomProviderCheck,
  CustomAgentInput,
  CustomProviderInput,
  DeviceAgentInstance,
  InstaboxAccount,
  VaultRef,
  VaultTokens,
  SleepPreferences,
  SshHost,
  SshJoinResult,
  SleepState,
  DeviceExecAuditPage,
  LocalAgentLoginState,
  LocalAgentProvider,
  DeviceIdentity,
  LocalRuntimeState,
  LocalAgentShareState,
  LocalShareApproval,
  LocalShareTrust,
  ShareApprovalStatus,
  LocalShareInput,
  ShareTrustDuration,
  SignInAsk,
} from './device-types.ts'
import type { LocalEnvironmentReport } from './local-environment.ts'

export type WindowDeviceApi = {
  onWindowFullScreenChanged?: (cb: (fullScreen: boolean) => void) => () => void
  deviceGetIdentity(): Promise<DeviceIdentity>
  deviceSetLabel(label: string): Promise<DeviceIdentity>
  stopDockTabWatch(tabId: string): void
  agentTabOnScreen(tabId: string, shown: boolean): void
  deviceListAudit(before?: string): Promise<DeviceExecAuditPage>
  localRuntimeStartCodexLogin(): Promise<LocalAgentLoginState>
  localRuntimeCancelCodexLogin(): Promise<void>
  /** Signs this computer's agent in with an API key; null removes the key. */
  localRuntimeApplyApiKey(provider: 'claude-code' | 'codex', key: string | null): Promise<void>
  localRuntimeSetCustomProvider(
    provider: CustomProviderAgent,
    value: CustomProviderInput | null,
    instanceId?: string,
  ): Promise<LocalRuntimeState>
  localRuntimeSetCustomAgent(value: CustomAgentInput | null): Promise<LocalRuntimeState>
  localRuntimeCheckCustomProvider(
    provider: CustomProviderAgent,
    value: CustomProviderInput,
    instanceId?: string,
  ): Promise<CustomProviderCheck>
  localRuntimeSubmitClaudeLoginCode(code: string): Promise<void>
  localRuntimeStartClaudeLogin(): Promise<LocalAgentLoginState>
  localRuntimeCancelClaudeLogin(): Promise<void>
  localRuntimeSetSleepPreferences(value: SleepPreferences): Promise<SleepState>
  localRuntimeGetState(): Promise<LocalRuntimeState>
  onLocalRuntimeState(cb: (state: LocalRuntimeState) => void): () => void
  localRuntimeRefresh(): Promise<LocalRuntimeState>
  /** Lists this computer's own agent of a provider again, with the sign-in its CLI has. */
  localRuntimeAdopt(provider: LocalAgentProvider): Promise<LocalRuntimeState>
  /** Read-only: the runtimes whose tools are on this computer; never starts or registers one. */
  localRuntimeFindInstalled(): Promise<LocalAgentProvider[]>
  /** Reads this computer's running agents' models again. */
  localRuntimeRefreshModels(pickerOpened?: boolean): Promise<void>
  localRuntimeUpdateAgent(provider: LocalAgentProvider): Promise<LocalRuntimeState>
  localRuntimeInstallAgent(provider: LocalAgentProvider): Promise<LocalRuntimeState>
  localRuntimeLatestAgentVersions(): Promise<Partial<Record<LocalAgentProvider, string>>>
  localRuntimeOpenWorkspace(): Promise<void>
  /** Conversation folders on this computer, so their servers and apps can be found. */
  localRuntimeSetEnvironmentSessions(
    teamId: string,
    sessions: { sessionId: string; rootDir: string }[],
  ): Promise<void>
  localRuntimeEnvironments(): Promise<LocalEnvironmentReport[]>
  onLocalEnvironments(cb: (reports: LocalEnvironmentReport[]) => void): () => void
  boxListDevices(options?: AgentDeviceListOptions): Promise<AgentDeviceList>
  boxCreate(
    label?: string,
    teamId?: string,
    vcpus?: number,
    access?: BoxAccess,
    instaboxAccountId?: string,
  ): Promise<AgentDevice>
  instaboxAccounts(teamId: string): Promise<InstaboxAccount[]>
  bindInstaboxAccount(teamId: string, label: string, apiKey: string): Promise<InstaboxAccount>
  unbindInstaboxAccount(teamId: string, accountId: string): Promise<void>
  replaceInstaboxKey(teamId: string, accountId: string, apiKey: string): Promise<void>
  instaboxSizes(teamId: string, accountId: string): Promise<BoxSize[]>
  boxPause(deviceId: string, teamId: string): Promise<{ box: BoxStatus }>
  boxResume(deviceId: string, teamId: string): Promise<{ box: BoxStatus }>
  boxDelete(deviceId: string, teamId: string): Promise<{ ok: true; machineLeft?: true }>
  deviceRemove(deviceId: string, teamId: string): Promise<{ ok: true }>
  deviceAppUpdate(deviceId: string, teamId: string): Promise<{ version: string }>
  boxClearCaches(deviceId: string, teamId: string): Promise<{ ok: true }>
  deviceSetAutoInstall(
    deviceId: string,
    teamId: string,
    enabled: boolean,
  ): Promise<{ enabled: boolean }>
  deviceSetMemoryProtection(
    deviceId: string,
    teamId: string,
    prefs: { enabled: boolean; stopDocker: boolean },
  ): Promise<{ enabled: boolean; stopDocker: boolean }>
  boxCreateAgent(
    deviceId: string,
    teamId: string,
    provider: LocalAgentProvider,
    label?: string,
  ): Promise<DeviceAgentInstance>
  /** `offline`: the computer is unreachable, so it deletes the agent when it is back. */
  boxRemoveAgent(
    deviceId: string,
    teamId: string,
    instanceId: string,
    offline?: boolean,
  ): Promise<void>
  boxVaultTokens(deviceId: string, teamId: string, instanceId?: string): Promise<VaultTokens>
  boxUseVaultToken(
    deviceId: string,
    teamId: string,
    instanceId: string | undefined,
    token: VaultRef | null,
  ): Promise<void>
  boxRenameAgent(
    deviceId: string,
    teamId: string,
    agent: string,
    label: string,
  ): Promise<{ ok: true }>
  boxRename(deviceId: string, teamId: string, label: string): Promise<{ ok: true }>
  boxSetAccess(deviceId: string, teamId: string, access: BoxAccess): Promise<unknown>
  localShareGet(deviceId: string, teamId: string): Promise<LocalAgentShareState>
  deviceAccessHistory(
    deviceId: string,
    teamId: string,
    before?: string,
  ): Promise<import('./device-access-types').AccessHistoryPage>
  localShareSet(
    deviceId: string,
    teamId: string,
    input: LocalShareInput,
  ): Promise<LocalAgentShareState>
  localShareApprovals(teamId: string): Promise<LocalShareApproval[]>
  localShareStatus(sessionId: string): Promise<ShareApprovalStatus>
  localShareDecide(
    approvalId: string,
    approve: boolean,
    trust?: ShareTrustDuration,
  ): Promise<{ id: string; status: string }>
  localShareTrusts(deviceId: string, teamId: string): Promise<LocalShareTrust[]>
  localShareUntrust(deviceId: string, teamId: string, actorId: string): Promise<void>
  /** Tells the owner about a new request in a system notification, once per request. */
  localShareNotify(approvalId: string, teamId: string, title: string, body: string): Promise<void>
  /** 'in-app' when the calling window is focused: it says it in a toast instead. */
  computerNotifyShared(
    key: string,
    teamId: string,
    title: string,
    body: string,
  ): Promise<'notification' | 'in-app' | 'duplicate'>
  runtimeSignInAsk(teamId: string, runtimeId: string, sessionId: string): Promise<SignInAsk>
  runtimeSignInSettle(teamId: string, runtimeId: string): Promise<void>
  openSessionDesktop(teamId: string, sessionId: string): Promise<{ display: number }>
  boxUsage(teamId: string): Promise<BoxUsage>
  boxUsageHistory(teamId: string, range: '1d' | '7d' | '30d'): Promise<BoxUsageHistory>
  boxBillingPage(teamId: string, vcpus?: number): Promise<{ url: string }>
  boxBillingSummary(teamId: string): Promise<BillingSummary>
  boxJoinToken(): Promise<{ token: string; expiresAt: string; apiUrl: string | null }>
  sshHosts(): Promise<SshHost[]>
  sshJoin(id: string, target: string): Promise<SshJoinResult>
  sshJoinCancel(id: string): Promise<void>
  onSshJoinOutput(cb: (id: string, text: string) => void): () => void
}

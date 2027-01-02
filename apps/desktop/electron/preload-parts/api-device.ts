import { ipcRenderer } from 'electron'

import type {
  AgentDeviceListOptions,
  BoxAccess,
  CustomAgentInput,
  LocalAgentProvider,
} from '../../src/api/device-types.ts'

export const deviceApi = {
  onWindowFullScreenChanged: (cb: (fullScreen: boolean) => void) => {
    const handler = (_event: unknown, fullScreen: boolean) => cb(fullScreen)

    ipcRenderer.on('app:fullScreenChanged', handler)

    return () => ipcRenderer.off('app:fullScreenChanged', handler)
  },
  deviceGetIdentity: () => ipcRenderer.invoke('device:getIdentity'),
  deviceSetLabel: (label: string) => ipcRenderer.invoke('device:setLabel', label),
  stopDockTabWatch: (tabId: string) => ipcRenderer.send('dock:stopWatch', tabId),
  agentTabOnScreen: (tabId: string, shown: boolean) =>
    ipcRenderer.send('browser:agentTabOnScreen', tabId, shown),
  deviceListAudit: (before?: string) => ipcRenderer.invoke('device:listAudit', before),
  localRuntimeSubmitClaudeLoginCode: (code: string) =>
    ipcRenderer.invoke('localRuntime:submitClaudeLoginCode', code),
  /** The key goes straight to the main process, which hands it only to the CLI's login. */
  localRuntimeApplyApiKey: (provider: 'claude-code' | 'codex', key: string | null) =>
    ipcRenderer.invoke('localRuntime:applyApiKey', provider, key),
  /** The key goes only to the main process, which keeps it in the OS credential store. */
  localRuntimeSetCustomProvider: (
    provider: 'claude-code' | 'codex' | 'opencode',
    value: { baseUrl: string; apiKey?: string; models: string[]; type?: 'azure' } | null,
    instanceId?: string,
  ) => ipcRenderer.invoke('localRuntime:setCustomProvider', provider, value, instanceId),
  /** Only this computer's owner sets it; it runs a program on this computer as the owner. */
  localRuntimeSetCustomAgent: (
    value: { command: string; args: string[]; env: Record<string, string> } | null,
  ) => ipcRenderer.invoke('localRuntime:setCustomAgent', value),
  localRuntimeAllowRemoteCustomAgent: (allowed: boolean) =>
    ipcRenderer.invoke('localRuntime:allowRemoteCustomAgent', allowed),
  localRuntimeCheckCustomProvider: (
    provider: 'claude-code' | 'codex' | 'opencode',
    value: { baseUrl: string; apiKey?: string; models: string[]; type?: 'azure' },
    instanceId?: string,
  ) => ipcRenderer.invoke('localRuntime:checkCustomProvider', provider, value, instanceId),
  localRuntimeStartClaudeLogin: () => ipcRenderer.invoke('localRuntime:startClaudeLogin'),
  localRuntimeStartCodexLogin: () => ipcRenderer.invoke('localRuntime:startCodexLogin'),
  localRuntimeCancelClaudeLogin: () => ipcRenderer.invoke('localRuntime:cancelClaudeLogin'),
  localRuntimeCancelCodexLogin: () => ipcRenderer.invoke('localRuntime:cancelCodexLogin'),
  localRuntimeSetSleepPreferences: (value: unknown) =>
    ipcRenderer.invoke('localRuntime:setSleepPreferences', value),
  localRuntimeGetState: () => ipcRenderer.invoke('localRuntime:getState'),
  onLocalRuntimeState: (cb: (state: unknown) => void) => {
    const handler = (_e: unknown, state: unknown) => cb(state)

    ipcRenderer.on('localRuntime:state', handler)

    return () => ipcRenderer.off('localRuntime:state', handler)
  },
  localRuntimeRefresh: () => ipcRenderer.invoke('localRuntime:refresh'),
  localRuntimeAntigravityLoginTerminal: (id: string, instanceId?: string) =>
    ipcRenderer.invoke('localRuntime:antigravityLoginTerminal', id, instanceId),
  localRuntimeAdopt: (provider: string) => ipcRenderer.invoke('localRuntime:adopt', provider),
  localRuntimeFindInstalled: () => ipcRenderer.invoke('localRuntime:findInstalled'),
  localRuntimeLocateAgent: (provider: string) =>
    ipcRenderer.invoke('localRuntime:locateAgent', provider),
  localRuntimeRefreshModels: (pickerOpened?: boolean) =>
    ipcRenderer.invoke('localRuntime:refreshModels', pickerOpened),
  localRuntimeUpdateAgent: (provider: string) =>
    ipcRenderer.invoke('localRuntime:updateAgent', provider),
  localRuntimeInstallAgent: (provider: string) =>
    ipcRenderer.invoke('localRuntime:installAgent', provider),
  localRuntimeLatestAgentVersions: () => ipcRenderer.invoke('localRuntime:latestAgentVersions'),
  localRuntimeOpenWorkspace: () => ipcRenderer.invoke('localRuntime:openWorkspace'),
  boxListDevices: (options?: AgentDeviceListOptions) =>
    ipcRenderer.invoke('box:listDevices', options),
  boxCreate: (
    label?: string,
    teamId?: string,
    vcpus?: number,
    access?: BoxAccess,
    instaboxAccountId?: string,
  ) => ipcRenderer.invoke('box:create', label, teamId, vcpus, access, instaboxAccountId),
  instaboxAccounts: (teamId: string) => ipcRenderer.invoke('box:instaboxAccounts', teamId),
  bindInstaboxAccount: (teamId: string, label: string, apiKey: string) =>
    ipcRenderer.invoke('box:bindInstaboxAccount', teamId, label, apiKey),
  unbindInstaboxAccount: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('box:unbindInstaboxAccount', teamId, accountId),
  replaceInstaboxKey: (teamId: string, accountId: string, apiKey: string) =>
    ipcRenderer.invoke('box:replaceInstaboxKey', teamId, accountId, apiKey),
  instaboxSizes: (teamId: string, accountId: string) =>
    ipcRenderer.invoke('box:instaboxSizes', teamId, accountId),
  boxPause: (deviceId: string, teamId: string) => ipcRenderer.invoke('box:pause', deviceId, teamId),
  boxResume: (deviceId: string, teamId: string) =>
    ipcRenderer.invoke('box:resume', deviceId, teamId),
  deviceRemove: (deviceId: string, teamId: string) =>
    ipcRenderer.invoke('box:removeDevice', deviceId, teamId),
  teamComputers: (teamId: string) => ipcRenderer.invoke('box:teamComputers', teamId),
  teamComputerRemove: (teamId: string, ownerUserId: string, deviceId: string) =>
    ipcRenderer.invoke('box:removeTeamComputer', teamId, ownerUserId, deviceId),
  deviceAppUpdate: (deviceId: string, teamId: string) =>
    ipcRenderer.invoke('box:appUpdate', deviceId, teamId),
  boxClearCaches: (deviceId: string, teamId: string) =>
    ipcRenderer.invoke('box:clearCaches', deviceId, teamId),
  deviceSetAutoInstall: (deviceId: string, teamId: string, enabled: boolean) =>
    ipcRenderer.invoke('box:autoInstall', deviceId, teamId, enabled),
  deviceSetMemoryProtection: (
    deviceId: string,
    teamId: string,
    prefs: { enabled: boolean; stopDocker: boolean },
  ) => ipcRenderer.invoke('box:memoryProtection', deviceId, teamId, prefs),
  boxJoinToken: () => ipcRenderer.invoke('box:join-token'),
  sshHosts: () => ipcRenderer.invoke('ssh:hosts'),
  sshJoin: (id: string, target: string) => ipcRenderer.invoke('ssh:join', id, target),
  sshJoinCancel: (id: string) => ipcRenderer.invoke('ssh:cancel', id),
  onSshJoinOutput: (cb: (id: string, text: string) => void) => {
    const handler = (_event: unknown, id: string, text: string) => cb(id, text)

    ipcRenderer.on('ssh-join:output', handler)

    return () => ipcRenderer.off('ssh-join:output', handler)
  },
  openSessionDesktop: (teamId: string, sessionId: string) =>
    ipcRenderer.invoke('box:openSessionDesktop', teamId, sessionId),
  boxCreateAgent: (
    deviceId: string,
    teamId: string,
    provider: LocalAgentProvider,
    label?: string,
  ) => ipcRenderer.invoke('box:createAgent', deviceId, teamId, provider, label),
  boxSetCustomAgent: (deviceId: string, teamId: string, agent: CustomAgentInput) =>
    ipcRenderer.invoke('box:setCustomAgent', deviceId, teamId, agent),
  boxRemoveAgent: (deviceId: string, teamId: string, instanceId: string, offline = false) =>
    ipcRenderer.invoke('box:removeAgent', deviceId, teamId, instanceId, offline),
  boxCustomProvider: (deviceId: string, teamId: string, agent: string) =>
    ipcRenderer.invoke('box:customProvider', deviceId, teamId, agent),
  boxSetCustomProvider: (deviceId: string, teamId: string, agent: string, value: unknown) =>
    ipcRenderer.invoke('box:setCustomProvider', deviceId, teamId, agent, value),
  boxCheckCustomProvider: (deviceId: string, teamId: string, agent: string, value: unknown) =>
    ipcRenderer.invoke('box:checkCustomProvider', deviceId, teamId, agent, value),
  boxVaultTokens: (deviceId: string, teamId: string, instanceId?: string) =>
    ipcRenderer.invoke('box:vaultTokens', deviceId, teamId, instanceId),
  boxUseVaultToken: (
    deviceId: string,
    teamId: string,
    instanceId: string | undefined,
    token: { owner: string; item: string } | null,
  ) => ipcRenderer.invoke('box:useVaultToken', deviceId, teamId, instanceId, token),
  boxRenameAgent: (deviceId: string, teamId: string, agent: string, label: string) =>
    ipcRenderer.invoke('box:renameAgent', deviceId, teamId, agent, label),
  boxRename: (deviceId: string, teamId: string, label: string) =>
    ipcRenderer.invoke('box:rename', deviceId, teamId, label),
  boxSetAccess: (
    deviceId: string,
    teamId: string,
    access: { everyone: boolean; userIds: string[] },
  ) => ipcRenderer.invoke('box:setAccess', deviceId, teamId, access),
  localShareGet: (deviceId: string, teamId: string) =>
    ipcRenderer.invoke('localShare:get', deviceId, teamId),
  deviceAccessHistory: (deviceId: string, teamId: string, before?: string) =>
    ipcRenderer.invoke('box:accessHistory', deviceId, teamId, before),
  localShareSet: (deviceId: string, teamId: string, input: unknown) =>
    ipcRenderer.invoke('localShare:set', deviceId, teamId, input),
  localShareTrusts: (deviceId: string, teamId: string) =>
    ipcRenderer.invoke('localShare:trusts', deviceId, teamId),
  localShareUntrust: (deviceId: string, teamId: string, actorId: string) =>
    ipcRenderer.invoke('localShare:untrust', deviceId, teamId, actorId),
  computerNotifyShared: (key: string, teamId: string, title: string, body: string) =>
    ipcRenderer.invoke('computers:notifyShared', key, teamId, title, body),
  runtimeSignInAsk: (teamId: string, runtimeId: string, sessionId: string) =>
    ipcRenderer.invoke('signIn:ask', teamId, runtimeId, sessionId),
  runtimeSignInSettle: (teamId: string, runtimeId: string) =>
    ipcRenderer.invoke('signIn:settle', teamId, runtimeId),
  boxUsage: (teamId: string) => ipcRenderer.invoke('box:usage', teamId),
  boxUsageHistory: (teamId: string, range: string) =>
    ipcRenderer.invoke('box:usageHistory', teamId, range),
  boxBillingPage: (teamId: string, vcpus?: number) =>
    ipcRenderer.invoke('box:billingPage', teamId, vcpus),
  boxPlans: (teamId: string, lang: string) => ipcRenderer.invoke('box:plans', teamId, lang),
  boxBillingSummary: (teamId: string) => ipcRenderer.invoke('box:billingSummary', teamId),
}

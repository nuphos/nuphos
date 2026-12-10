import {
  boxBillingPage,
  boxBillingSummary,
  boxJoinToken,
  openSessionDesktop,
  createBox,
  createDeviceAgent,
  removeDeviceAgent,
  deleteBox,
  removeDevice,
  updateDeviceApp,
  clearBoxCaches,
  getBoxUsage,
  getBoxUsageHistory,
  bindInstaboxAccount,
  instaboxAccountSizes,
  listInstaboxAccounts,
  replaceInstaboxKey,
  unbindInstaboxAccount,
  renameBox,
  setBoxAccess,
  renameDeviceAgent,
  listAgentDevices,
  pauseBox,
  resumeBox,
} from '../atlas/boxes.ts'
import { deviceVaultTokens, setDeviceVaultToken } from '../atlas/device-vault-tokens.ts'
import { setDeviceAutoInstall, setDeviceMemoryProtection } from '../atlas/computer-settings.ts'
import {
  askRuntimeSignIn,
  decideShareApproval,
  dropShareTrust,
  getDeviceAccessHistory,
  getDeviceShare,
  listShareApprovals,
  listShareTrusts,
  ownShareApprovalStatus,
  setDeviceShare,
  settleRuntimeSignIn,
} from '../atlas/local-share.ts'

import { LOCAL_AGENT_PROVIDERS } from './local-runtime/providers.ts'

import type { IpcMainInvokeEvent } from 'electron'
import type {
  AgentDeviceListOptions,
  BoxAccess,
  LocalAgentProvider,
  LocalShareInput,
} from '../../src/api/device-types.ts'

function string(value: unknown): string {
  if (typeof value !== 'string') throw new TypeError('Expected a string')

  return value
}
function agentProvider(value: unknown): LocalAgentProvider {
  const provider = LOCAL_AGENT_PROVIDERS.find((known) => known === value)

  if (!provider) throw new TypeError('Expected a runtime provider')

  return provider
}
function boxAccess(value: unknown): BoxAccess {
  const access = value as Partial<BoxAccess> | null

  if (
    typeof access?.everyone !== 'boolean' ||
    !Array.isArray(access.userIds) ||
    !access.userIds.every((id) => typeof id === 'string')
  )
    throw new TypeError('Expected a computer access list')

  return { everyone: access.everyone, userIds: access.userIds }
}

function historyRange(value: unknown): '1d' | '7d' | '30d' {
  if (value !== '1d' && value !== '7d' && value !== '30d') throw new TypeError('Expected a range')

  return value
}
/** A Vault item by reference, or null for none. */
function vaultRef(value: unknown): { owner: string; item: string } | null {
  if (value === null) return null
  const ref = value as { owner?: unknown; item?: unknown } | undefined

  return { owner: string(ref?.owner), item: string(ref?.item) }
}

function optionalString(value: unknown): string | undefined {
  return value === undefined ? undefined : string(value)
}

function localShare(value: unknown): LocalShareInput {
  const input = value as Partial<LocalShareInput> | null
  const level = (['off', 'approve', 'full'] as const).find((known) => known === input?.level)

  if (!level || !input) throw new TypeError('Expected a sharing level')
  const { managerIds } = input

  // Only the owner sends managers; a manager's save leaves them out, and the
  // server keeps the ones it has.
  if (managerIds === undefined) return { level, ...boxAccess(input) }
  if (!Array.isArray(managerIds) || !managerIds.every((id) => typeof id === 'string'))
    throw new TypeError('Expected a list of managers')

  return { level, ...boxAccess(input), managerIds }
}

export const boxChannels = {
  'box:usage': (_e: unknown, teamId: unknown) => getBoxUsage(string(teamId)),
  'box:usageHistory': (_e: unknown, teamId: unknown, range: unknown) =>
    getBoxUsageHistory(string(teamId), historyRange(range)),
  'box:billingPage': (_e: unknown, teamId: unknown, vcpus: unknown) =>
    boxBillingPage(string(teamId), typeof vcpus === 'number' ? vcpus : undefined),
  'box:billingSummary': (_e: unknown, teamId: unknown) => boxBillingSummary(string(teamId)),
  'box:listDevices': (_e?: unknown, options?: AgentDeviceListOptions) => listAgentDevices(options),
  'box:create': (
    _e: unknown,
    label?: unknown,
    teamId?: unknown,
    vcpus?: unknown,
    access?: unknown,
    instaboxAccountId?: unknown,
  ) =>
    createBox(
      optionalString(label),
      optionalString(teamId),
      typeof vcpus === 'number' ? vcpus : undefined,
      access === undefined ? undefined : boxAccess(access),
      optionalString(instaboxAccountId),
    ),
  'box:instaboxAccounts': (_e: unknown, teamId: unknown) => listInstaboxAccounts(string(teamId)),
  'box:bindInstaboxAccount': (_e: unknown, teamId: unknown, label: unknown, apiKey: unknown) =>
    bindInstaboxAccount(string(teamId), string(label), string(apiKey)),
  'box:unbindInstaboxAccount': (_e: unknown, teamId: unknown, accountId: unknown) =>
    unbindInstaboxAccount(string(teamId), string(accountId)),
  'box:replaceInstaboxKey': (_e: unknown, teamId: unknown, accountId: unknown, apiKey: unknown) =>
    replaceInstaboxKey(string(teamId), string(accountId), string(apiKey)),
  'box:instaboxSizes': (_e: unknown, teamId: unknown, accountId: unknown) =>
    instaboxAccountSizes(string(teamId), string(accountId)),
  'box:createAgent': (
    _e: unknown,
    deviceId: unknown,
    teamId: unknown,
    provider: unknown,
    label?: unknown,
  ) =>
    createDeviceAgent(
      string(deviceId),
      string(teamId),
      agentProvider(provider),
      optionalString(label),
    ),
  'box:removeAgent': (
    _e: unknown,
    deviceId: unknown,
    teamId: unknown,
    instanceId: unknown,
    offline?: unknown,
  ) => removeDeviceAgent(string(deviceId), string(teamId), string(instanceId), offline === true),
  'box:vaultTokens': (_e: unknown, deviceId: unknown, teamId: unknown, instanceId?: unknown) =>
    deviceVaultTokens(string(deviceId), string(teamId), optionalString(instanceId)),
  'box:useVaultToken': (
    _e: unknown,
    deviceId: unknown,
    teamId: unknown,
    instanceId: unknown,
    token: unknown,
  ) =>
    setDeviceVaultToken(
      string(deviceId),
      string(teamId),
      optionalString(instanceId),
      vaultRef(token),
    ),
  'box:renameAgent': (
    _e: unknown,
    deviceId: unknown,
    teamId: unknown,
    agent: unknown,
    label: unknown,
  ) => renameDeviceAgent(string(deviceId), string(teamId), string(agent), string(label)),
  'box:pause': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    pauseBox(string(deviceId), string(teamId)),
  'box:resume': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    resumeBox(string(deviceId), string(teamId)),
  'box:delete': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    deleteBox(string(deviceId), string(teamId)),
  'box:removeDevice': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    removeDevice(string(deviceId), string(teamId)),
  'box:appUpdate': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    updateDeviceApp(string(deviceId), string(teamId)),
  'box:clearCaches': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    clearBoxCaches(string(deviceId), string(teamId)),
  'box:autoInstall': (_e: unknown, deviceId: unknown, teamId: unknown, enabled: unknown) =>
    setDeviceAutoInstall(string(deviceId), string(teamId), enabled === true),
  'box:memoryProtection': (_e: unknown, deviceId: unknown, teamId: unknown, prefs: unknown) => {
    const raw = (prefs ?? {}) as { enabled?: unknown; stopDocker?: unknown }

    return setDeviceMemoryProtection(string(deviceId), string(teamId), {
      enabled: raw.enabled === true,
      stopDocker: raw.stopDocker === true,
    })
  },
  'box:join-token': () => boxJoinToken(),
  'box:setAccess': (_e: unknown, deviceId: unknown, teamId: unknown, access: unknown) =>
    setBoxAccess(string(deviceId), string(teamId), boxAccess(access)),
  'box:openSessionDesktop': (_e: unknown, teamId: unknown, sessionId: unknown) =>
    openSessionDesktop(string(teamId), string(sessionId)),
  'box:rename': (_e: unknown, deviceId: unknown, teamId: unknown, label: unknown) =>
    renameBox(string(deviceId), string(teamId), string(label)),
  'localShare:get': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    getDeviceShare(string(deviceId), string(teamId)),
  'box:accessHistory': (_e: unknown, deviceId: unknown, teamId: unknown, before: unknown) =>
    getDeviceAccessHistory(
      string(deviceId),
      string(teamId),
      before === undefined ? undefined : string(before),
    ),
  'localShare:set': (_e: unknown, deviceId: unknown, teamId: unknown, input: unknown) =>
    setDeviceShare(string(deviceId), string(teamId), localShare(input)),
  'localShare:approvals': (_e: unknown, teamId: unknown) => listShareApprovals(string(teamId)),
  'localShare:status': (_e: unknown, sessionId: unknown) =>
    ownShareApprovalStatus(string(sessionId)),
  'signIn:ask': (_e: unknown, teamId: unknown, runtimeId: unknown, sessionId: unknown) =>
    askRuntimeSignIn(string(teamId), string(runtimeId), string(sessionId)),
  'signIn:settle': (_e: unknown, teamId: unknown, runtimeId: unknown) =>
    settleRuntimeSignIn(string(teamId), string(runtimeId)),
  'localShare:decide': (_e: unknown, approvalId: unknown, approve: unknown, trust: unknown) => {
    if (typeof approve !== 'boolean') throw new TypeError('Expected a decision')
    if (trust !== undefined && trust !== '8h' && trust !== 'always')
      throw new TypeError('Expected a trust duration')

    return decideShareApproval(string(approvalId), approve, trust)
  },
  'localShare:trusts': (_e: unknown, deviceId: unknown, teamId: unknown) =>
    listShareTrusts(string(deviceId), string(teamId)),
  'localShare:untrust': (_e: unknown, deviceId: unknown, teamId: unknown, actorId: unknown) =>
    dropShareTrust(string(deviceId), string(teamId), string(actorId)),
  'computers:notifyShared': async (
    e: IpcMainInvokeEvent,
    key: unknown,
    teamId: unknown,
    title: unknown,
    body: unknown,
  ) => {
    // Loaded on use: it reaches into Electron, which this module's tests do not load.
    const [{ notifyComputerShared }, { BrowserWindow }] = await Promise.all([
      import('../agent/notify.ts'),
      import('electron'),
    ])

    return notifyComputerShared({
      key: string(key),
      teamId: string(teamId),
      title: string(title),
      body: string(body),
      parentWindow: BrowserWindow.fromWebContents(e.sender),
    })
  },
  'localShare:notify': async (
    _e: unknown,
    approvalId: unknown,
    teamId: unknown,
    title: unknown,
    body: unknown,
  ) => {
    // Loaded on use: both reach into Electron, which this module's tests do not load.
    const [{ notifyShareApproval }, { handleDeepLink }] = await Promise.all([
      import('../agent/notify.ts'),
      import('./deep-links.ts'),
    ])
    const inbox = encodeURIComponent(`/teams/${encodeURIComponent(string(teamId))}/inbox`)

    notifyShareApproval({
      approvalId: string(approvalId),
      title: string(title),
      body: string(body),
      openInbox: () => handleDeepLink(`nuphos://open?path=${inbox}`),
    })
  },
}

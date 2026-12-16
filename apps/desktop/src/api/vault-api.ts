import type { BindingShare } from '../lib/bindingShare'

export const vaultApi = {
  vaultStatus: () => window.api.vaultStatus(),
  vaultEnroll: () => window.api.vaultEnroll(),
  vaultApprove: (deviceId: string, fingerprint: string) =>
    window.api.vaultApprove(deviceId, fingerprint),
  vaultAddComputer: (deviceId: string, teamId: string) =>
    window.api.vaultAddComputer(deviceId, teamId),
  vaultRemoveDevice: (deviceId: string) => window.api.vaultRemoveDevice(deviceId),
  vaultItems: () => window.api.vaultItems(),
  vaultGet: (name: string) => window.api.vaultGet(name),
  vaultSet: (name: string, value: string, deviceIds: string[], updatedAt: string | null) =>
    window.api.vaultSet(name, value, deviceIds, updatedAt),
  vaultShare: (name: string, deviceIds: string[], updatedAt: string) =>
    window.api.vaultShare(name, deviceIds, updatedAt),
  vaultDelete: (name: string) => window.api.vaultDelete(name),
  vaultTeamStatus: (teamId: string) => window.api.vaultTeamStatus(teamId),
  vaultTeamJoin: (teamId: string, deviceId?: string) => window.api.vaultTeamJoin(teamId, deviceId),
  vaultTeamApprove: (teamId: string, recipientId: string, fingerprint: string) =>
    window.api.vaultTeamApprove(teamId, recipientId, fingerprint),
  vaultTeamApproveWithCode: (
    teamId: string,
    recipientId: string,
    fingerprint: string,
    code: string,
  ) => window.api.vaultTeamApproveWithCode(teamId, recipientId, fingerprint, code),
  vaultTeamRotate: (teamId: string) => window.api.vaultTeamRotate(teamId),
  vaultTeamRemove: (teamId: string, recipientId: string) =>
    window.api.vaultTeamRemove(teamId, recipientId),
  vaultTeamSetRecovery: (teamId: string) => window.api.vaultTeamSetRecovery(teamId),
  vaultTeamVerifyRecovery: (teamId: string, code: string) =>
    window.api.vaultTeamVerifyRecovery(teamId, code),
  atlasListMonidIntegrations: (teamId: string) => window.api.atlasListMonidIntegrations(teamId),
  atlasBindMonidIntegration: (
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: BindingShare,
  ) => window.api.atlasBindMonidIntegration(teamId, label, vaultItemName, share),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    window.api.atlasUnbindMonidIntegration(teamId, integrationId),
}

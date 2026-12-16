import { ipcRenderer } from 'electron'

import type {
  TeamKeyBackup,
  TeamKeyStatus,
  VaultDevice,
  VaultItemSummary,
  VaultStatus,
} from '../../src/types/vault'

export const vaultApi = {
  vaultStatus: (): Promise<VaultStatus> => ipcRenderer.invoke('vault:status'),
  vaultEnroll: (): Promise<VaultStatus> => ipcRenderer.invoke('vault:enroll'),
  vaultApprove: (deviceId: string, fingerprint: string): Promise<void> =>
    ipcRenderer.invoke('vault:approve', deviceId, fingerprint),
  vaultAddComputer: (deviceId: string, teamId: string): Promise<VaultDevice> =>
    ipcRenderer.invoke('vault:addComputer', deviceId, teamId),
  vaultRemoveDevice: (deviceId: string): Promise<void> =>
    ipcRenderer.invoke('vault:removeDevice', deviceId),
  vaultItems: (): Promise<VaultItemSummary[]> => ipcRenderer.invoke('vault:items'),
  vaultGet: (name: string): Promise<string> => ipcRenderer.invoke('vault:get', name),
  vaultSet: (
    name: string,
    value: string,
    deviceIds: string[],
    updatedAt: string | null,
  ): Promise<void> => ipcRenderer.invoke('vault:set', name, value, deviceIds, updatedAt),
  vaultShare: (name: string, deviceIds: string[], updatedAt: string): Promise<void> =>
    ipcRenderer.invoke('vault:share', name, deviceIds, updatedAt),
  vaultDelete: (name: string): Promise<void> => ipcRenderer.invoke('vault:delete', name),
  vaultTeamStatus: (teamId: string): Promise<TeamKeyStatus> =>
    ipcRenderer.invoke('vault:teamStatus', teamId),
  vaultTeamJoin: (teamId: string, deviceId?: string): Promise<void> =>
    ipcRenderer.invoke('vault:teamJoin', teamId, deviceId),
  vaultTeamApprove: (teamId: string, recipientId: string, fingerprint: string): Promise<void> =>
    ipcRenderer.invoke('vault:teamApprove', teamId, recipientId, fingerprint),
  vaultTeamApproveWithCode: (
    teamId: string,
    recipientId: string,
    fingerprint: string,
    code: string,
  ): Promise<void> =>
    ipcRenderer.invoke('vault:teamApproveWithCode', teamId, recipientId, fingerprint, code),
  vaultTeamRotate: (teamId: string): Promise<void> =>
    ipcRenderer.invoke('vault:teamRotate', teamId),
  vaultTeamRemove: (teamId: string, recipientId: string): Promise<void> =>
    ipcRenderer.invoke('vault:teamRemove', teamId, recipientId),
  vaultTeamSetRecovery: (teamId: string): Promise<string> =>
    ipcRenderer.invoke('vault:teamSetRecovery', teamId),
  vaultTeamVerifyRecovery: (teamId: string, code: string): Promise<TeamKeyBackup> =>
    ipcRenderer.invoke('vault:teamVerifyRecovery', teamId, code),
  atlasListMonidIntegrations: (teamId: string) =>
    ipcRenderer.invoke('atlas:listMonidIntegrations', teamId),
  atlasBindMonidIntegration: (
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: unknown,
  ) => ipcRenderer.invoke('atlas:bindMonidIntegration', teamId, label, vaultItemName, share),
  atlasUnbindMonidIntegration: (teamId: string, integrationId: string) =>
    ipcRenderer.invoke('atlas:unbindMonidIntegration', teamId, integrationId),
}

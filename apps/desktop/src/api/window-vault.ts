import type { BindingShare } from '../lib/bindingShare'
import type { MonidIntegration } from '../types'
import type {
  TeamKeyBackup,
  TeamKeyStatus,
  VaultDevice,
  VaultItemSummary,
  VaultStatus,
} from '../types/vault'

export type WindowVaultApi = {
  vaultStatus(): Promise<VaultStatus>
  vaultEnroll(): Promise<VaultStatus>
  vaultApprove(deviceId: string, fingerprint: string): Promise<void>
  vaultAddComputer(deviceId: string, teamId: string): Promise<VaultDevice>
  vaultRemoveDevice(deviceId: string): Promise<void>
  vaultItems(): Promise<VaultItemSummary[]>
  vaultGet(name: string): Promise<string>
  /** `updatedAt` is the item's as last read, or null for a new one; a changed item is refused. */
  vaultSet(
    name: string,
    value: string,
    deviceIds: string[],
    updatedAt: string | null,
  ): Promise<void>
  vaultShare(name: string, deviceIds: string[], updatedAt: string): Promise<void>
  vaultDelete(name: string): Promise<void>
  vaultTeamStatus(teamId: string): Promise<TeamKeyStatus>
  /** For this device, or for `deviceId`: a computer's Vault device this person manages. */
  vaultTeamJoin(teamId: string, deviceId?: string): Promise<void>
  /** `fingerprint` is the one the person compared; a key swapped since is refused. */
  vaultTeamApprove(teamId: string, recipientId: string, fingerprint: string): Promise<void>
  vaultTeamApproveWithCode(
    teamId: string,
    recipientId: string,
    fingerprint: string,
    code: string,
  ): Promise<void>
  /** Makes the first version or the next one. */
  vaultTeamRotate(teamId: string): Promise<void>
  vaultTeamRemove(teamId: string, recipientId: string): Promise<void>
  /** A new recovery code, returned once to show. */
  vaultTeamSetRecovery(teamId: string): Promise<string>
  vaultTeamVerifyRecovery(teamId: string, code: string): Promise<TeamKeyBackup>
  atlasListMonidIntegrations(teamId: string): Promise<MonidIntegration[]>
  atlasBindMonidIntegration(
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: BindingShare,
  ): Promise<MonidIntegration>
  atlasUnbindMonidIntegration(teamId: string, integrationId: string): Promise<void>
}

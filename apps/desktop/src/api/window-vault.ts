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
  /** `code` is the one the waiting device shows. */
  vaultTeamApprove(teamId: string, recipientId: string, code: string): Promise<void>
  /** Lets this waiting device in with the team's recovery code. */
  vaultTeamApproveWithCode(teamId: string, code: string): Promise<void>
  /** Makes the first version or the next one. */
  vaultTeamRotate(teamId: string): Promise<void>
  vaultTeamRemove(teamId: string, recipientId: string): Promise<void>
  /** After a removal from the team. Does nothing where this device does not hold the key. */
  vaultTeamMemberRemoved(teamId: string, userId: string): Promise<void>
  /** A new recovery code, returned once to show. */
  vaultTeamSetRecovery(teamId: string): Promise<string>
  vaultTeamVerifyRecovery(teamId: string, code: string): Promise<TeamKeyBackup>
}

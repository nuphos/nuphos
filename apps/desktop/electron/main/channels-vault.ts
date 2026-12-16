import * as atlas from '../atlas'
import * as team from '../vault/team'
import * as vault from '../vault/vault'

import type { BindingShare } from '../atlas'

export const vaultChannels = {
  'vault:status': () => vault.status(),
  'vault:enroll': () => vault.enroll(),
  'vault:approve': (_e: unknown, deviceId: string, fingerprint: string) =>
    vault.approve(deviceId, fingerprint),
  'vault:addComputer': (_e: unknown, deviceId: string, teamId: string) =>
    vault.addComputer(deviceId, teamId),
  'vault:removeDevice': (_e: unknown, deviceId: string) => vault.removeDevice(deviceId),
  'vault:items': () => vault.items(),
  'vault:get': (_e: unknown, name: string) => vault.getItem(name),
  'vault:set': (
    _e: unknown,
    name: string,
    value: string,
    deviceIds: string[],
    updatedAt: string | null,
  ) => vault.setItem(name, value, deviceIds, updatedAt),
  'vault:share': (_e: unknown, name: string, deviceIds: string[], updatedAt: string) =>
    vault.shareItem(name, deviceIds, updatedAt),
  'vault:delete': (_e: unknown, name: string) => vault.deleteItem(name),
  'vault:teamStatus': (_e: unknown, teamId: string) => team.teamStatus(teamId),
  'vault:teamJoin': (_e: unknown, teamId: string, deviceId?: string) =>
    team.teamJoin(teamId, deviceId),
  'vault:teamApprove': (_e: unknown, teamId: string, recipientId: string, fingerprint: string) =>
    team.teamApprove(teamId, recipientId, fingerprint),
  'vault:teamApproveWithCode': (
    _e: unknown,
    teamId: string,
    recipientId: string,
    fingerprint: string,
    code: string,
  ) => team.teamApproveWithCode(teamId, recipientId, fingerprint, code),
  'vault:teamRotate': (_e: unknown, teamId: string) => team.teamRotate(teamId),
  'vault:teamRemove': (_e: unknown, teamId: string, recipientId: string) =>
    team.teamRemove(teamId, recipientId),
  'vault:teamSetRecovery': (_e: unknown, teamId: string) => team.teamSetRecovery(teamId),
  'vault:teamVerifyRecovery': (_e: unknown, teamId: string, code: string) =>
    team.teamVerifyRecovery(teamId, code),
  'atlas:listMonidIntegrations': (_e: unknown, teamId: string) =>
    atlas.listMonidIntegrations(teamId),
  'atlas:bindMonidIntegration': (
    _e: unknown,
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: BindingShare,
  ) => atlas.bindMonidIntegration(teamId, label, vaultItemName, share),
  'atlas:unbindMonidIntegration': (_e: unknown, teamId: string, integrationId: string) =>
    atlas.unbindMonidIntegration(teamId, integrationId),
}

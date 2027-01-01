import { forgetKeys } from '../vault/conversation'
import * as team from '../vault/team'
import * as changes from '../vault/team-changes'
import * as vault from '../vault/vault'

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
  'vault:teamApprove': (_e: unknown, teamId: string, recipientId: string, code: string) =>
    changes.teamApprove(teamId, recipientId, code),
  'vault:teamApproveWithCode': (_e: unknown, teamId: string, code: string) =>
    changes.teamApproveWithCode(teamId, code),
  'vault:teamRotate': (_e: unknown, teamId: string) =>
    changes.teamRotate(teamId).finally(() => forgetKeys(teamId)),
  'vault:teamRemove': (_e: unknown, teamId: string, recipientId: string) =>
    changes.teamRemove(teamId, recipientId).finally(() => forgetKeys(teamId)),
  'vault:teamMemberRemoved': (_e: unknown, teamId: string, userId: string) =>
    changes.teamMemberRemoved(teamId, userId).finally(() => forgetKeys(teamId)),
  'vault:teamSetRecovery': (_e: unknown, teamId: string) =>
    changes.teamSetRecovery(teamId).finally(() => forgetKeys(teamId)),
  'vault:teamVerifyRecovery': (_e: unknown, teamId: string, code: string) =>
    changes.teamVerifyRecovery(teamId, code),
}

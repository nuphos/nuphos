import { canManage } from '../../../views/settings/agentPresentation.ts'
import { diskWarning } from '../../../views/settings/boxMetricsPresentation.ts'

import { creditRunningLow, creditUsedUp } from './creditNotice.ts'
import { creditSnoozed } from './creditSnooze.ts'
import { diskSnoozed } from './diskSnooze.ts'

import type { FreeCredit } from './creditNotice.ts'
import type { AgentDevice } from '../../../api/device-types.ts'

export type ComputerNotice =
  | { kind: 'outdated'; label: string }
  | { kind: 'disk'; label: string; percent: number; deviceId: string }
  | ({ kind: 'creditOut' | 'creditLow'; label: string; deviceId: string } & FreeCredit)

/**
 * What is wrong with the selected agent's computer that will fail a turn on it, most certain
 * first: a Nuphos too old to be supported; the Box's free model credit used up, which fails
 * every reply on the free model; a disk that is almost full, which may fail one; then free
 * credit running low, which fails nothing yet. All but the first are said only to those who
 * can act on the computer; everyone else sees them in the runtime picker. A disk or low-credit
 * warning they have put away stays away until it means something new (`noticeSnooze`); the
 * computer's own card and the usage bar go on saying it, so nothing is lost, only quieted.
 * `credit` is the free credit while the selected agent spends it (`freeCredit`).
 */
export function computerNotice(
  device:
    | Pick<AgentDevice, 'deviceId' | 'label' | 'outdated' | 'access' | 'metricsStatus' | 'metrics'>
    | undefined,
  credit: FreeCredit | null = null,
): ComputerNotice | null {
  if (!device) return null
  if (device.outdated) return { kind: 'outdated', label: device.label }
  if (!canManage(device)) return null
  const { deviceId, label } = device

  if (credit && creditUsedUp(credit)) return { kind: 'creditOut', label, deviceId, ...credit }
  const warning = diskWarning(device)

  if (warning && !diskSnoozed(deviceId, warning.percent))
    return { kind: 'disk', label, percent: warning.percent, deviceId }
  // A low warning put away never hides used up: that is said above, before any snooze.
  if (credit && creditRunningLow(credit) && !creditSnoozed(deviceId, credit.usedPercent))
    return { kind: 'creditLow', label, deviceId, ...credit }

  return null
}

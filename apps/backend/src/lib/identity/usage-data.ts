import { ObjectId } from 'mongodb'

import { AppError } from '@/lib/errors'
import { users } from '@/lib/identity/shared'

export const MAX_OFF_DEVICES = 100

/**
 * Records one installation's usage data setting. The account counts as off while any of its
 * installations has it off, so a second device left on does not undo the choice.
 */
export async function saveUsageData(userId: string, input: unknown) {
  const body = input as { deviceId?: unknown; send?: unknown } | null
  const deviceId = body?.deviceId
  const send = body?.send

  if (
    typeof deviceId !== 'string' ||
    !deviceId ||
    deviceId.length > 128 ||
    typeof send !== 'boolean'
  ) {
    throw new AppError(400, 'invalid_usage_data', 'deviceId and send are required')
  }
  const off = { $ifNull: ['$usageDataOffDevices', []] }
  const device = [{ $literal: deviceId }]
  const change = send ? { $setDifference: [off, device] } : { $setUnion: [off, device] }
  // A full list no longer changes, so an account that reached the limit stays off.
  const result = await users().updateOne(
    { _id: new ObjectId(userId), deletedAt: { $exists: false } },
    [
      {
        $set: {
          usageDataOffDevices: {
            $cond: [{ $gte: [{ $size: off }, MAX_OFF_DEVICES] }, off, change],
          },
        },
      },
    ],
  )

  if (!result.matchedCount)
    throw new AppError(401, 'unauthorized', 'Account is no longer available')

  return { send }
}

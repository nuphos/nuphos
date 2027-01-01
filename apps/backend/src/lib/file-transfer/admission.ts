import { MongoServerError } from 'mongodb'

import { AppError } from '@/lib/errors'
import { teamCapabilities } from '@/lib/team-encryption'
import { fileTransferAdmissions } from '@/models'

// Operational protection for the shared temporary store. Identical for every
// team: no paid tier, entitlement, wallet or upgrade path. Fixed UTC hours mean
// at most two windows can be consumed across an hour boundary. The only hourly
// limit is the transfer volume; the number of transfers is not limited.
export const TRANSFER_BYTES_PER_HOUR = 5 * 1024 * 1024 * 1024
const HOUR_MS = 60 * 60 * 1000

/** What one admitted transfer took, so a transfer that fails can give it back. */
export type AdmittedTransfer = { key: string; bytes: number }

/** Nothing seals a file or a screen yet, so an end-to-end encrypted team stores, delivers and shows none. */
export async function assertTakesFiles(
  teamId: string,
  otherwise = 'takes no files',
): Promise<void> {
  if (!(await teamCapabilities(teamId)).plaintextTurns)
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      `This team is end-to-end encrypted, so it ${otherwise} yet.`,
    )
}

export async function admitFileTransfer(
  teamId: string,
  bytes: number,
  now = Date.now(),
): Promise<AdmittedTransfer> {
  await assertTakesFiles(teamId)
  const hour = Math.floor(now / HOUR_MS)
  const key = `${teamId}:${String(hour)}`
  const counters = fileTransferAdmissions()

  try {
    await counters.updateOne(
      { _id: key },
      // `count` is unused; 0 keeps pods that still gate on `count < 60` from refusing during a rolling deploy.
      { $setOnInsert: { count: 0, bytes: 0, expiresAt: new Date((hour + 2) * HOUR_MS) } },
      { upsert: true },
    )
  } catch (error) {
    // Another replica may insert the same unique _id concurrently.
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error
  }
  const result = await counters.updateOne(
    { _id: key, bytes: { $lte: TRANSFER_BYTES_PER_HOUR - bytes } },
    { $inc: { bytes } },
  )

  if (result.modifiedCount !== 1) {
    const resetsAt = new Date((hour + 1) * HOUR_MS)
    const time = resetsAt.toISOString().slice(11, 16)

    throw new AppError(
      429,
      'file_transfer_rate_limited',
      `This team reached its hourly file transfer volume limit. Try again after ${time} UTC.`,
      { retryAfter: resetsAt.toISOString() },
    )
  }

  return { key, bytes }
}

/**
 * Gives back the bytes a transfer that never delivered its file took. The filter
 * keeps the counter from going below zero; the caller makes sure one transfer
 * is refunded at most once. The key, not the current hour, picks the counter, so
 * an upload that crosses an hour boundary refunds the hour that admitted it.
 */
export async function refundFileTransfer({ key, bytes }: AdmittedTransfer): Promise<void> {
  await fileTransferAdmissions().updateOne(
    { _id: key, bytes: { $gte: bytes } },
    { $inc: { bytes: -bytes } },
  )
}

import { noticeSnooze } from './noticeSnooze.ts'

/**
 * A low free-credit warning put away for the day, per Box. It comes back early once 10 more
 * points of the credit are spent (about $0.10 of the $1): fewer would nag every few cents.
 * Only the low warning is dismissed; used up is never put away.
 */
const credit = noticeSnooze('nuphos.creditSnooze', 10)

export const creditSnoozed = credit.snoozed
export const dismissCredit = credit.dismiss
export const subscribeCreditSnooze = credit.subscribe
export const creditSnoozeRevision = credit.revision

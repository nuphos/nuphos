import { db } from '@/lib/db'

import type { BindingAccess } from '@/models/common'
import type { ObjectId } from 'mongodb'

/**
 * A team's own Monid API key connection, backed by Nuphos Vault.
 * Only the Vault reference (`vaultOwnerUserId` + `vaultItemName`) is stored
 * here — the API key itself is encrypted end-to-end in Nuphos Vault and never
 * sent to or stored by the server.
 */
export type MonidIntegrationBinding = {
  id: ObjectId
  label: string
  vaultOwnerUserId: string
  vaultItemName: string
  createdAt: Date
  access?: BindingAccess
}

/** One team's Monid spend in one UTC calendar month, in micro-USD. */
export type MonidSpend = {
  /** `<teamId>:<YYYY-MM>` */
  _id: string
  teamId: string
  period: string
  /** Settled cost of finished runs. */
  spentMicroUsd: number
  /** Reserved for runs that have not reported their cost yet. */
  heldMicroUsd: number
  expiresAt: Date
}

/** A Monid run started with the included budget, until its cost is settled. */
export type MonidRun = {
  /** Monid's run id. */
  _id: string
  teamId: string
  /** The month whose budget the run was reserved from. */
  period: string
  heldMicroUsd: number
  costMicroUsd?: number
  settledAt?: Date
  createdAt: Date
  expiresAt: Date
}

export const monidSpend = () => db().collection<MonidSpend>('monid_spend')
export const monidRuns = () => db().collection<MonidRun>('monid_runs')

export async function ensureMonidIndexes() {
  await monidSpend().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
  await monidRuns().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
}

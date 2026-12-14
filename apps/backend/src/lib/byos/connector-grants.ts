import { randomBytes } from 'node:crypto'

import { sealers } from '@/lib/byos/secrets'
import { db } from '@/lib/db'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { Collection } from 'mongodb'

/**
 * What manage_connector may spend, one conversation at a time: a secret a
 * person typed into a masked card, sealed here instead of written to the
 * runtime, and an Admin's approval of one exact connector change. Each is
 * taken at most once, within 15 minutes, and only by the conversation, owner
 * and team it was made for.
 */

const TTL_MS = 15 * 60 * 1000

export const SEALED_PREFIX = 'nuphos-sealed:'
const HANDLE = /^nuphos-sealed:[\w-]{32}$/

export type GrantScope = { teamId: string; sessionId: string; userId: string }

/** What a request_user_decision card keeps for manage_connector. */
export type ConnectorCard = {
  /** Its one secret is sealed for manage_connector, never written to the runtime. */
  forConnector?: true
  /** The change an approval card the server wrote asks an Admin to approve. */
  connectorChange?: string
}

type GrantDoc = GrantScope & {
  _id: string
  secret?: EncryptedSecret
  change?: string
  expiresAt: Date
}

const grants = (): Collection<GrantDoc> => db().collection<GrantDoc>('connector_grants')

export async function setupConnectorGrantIndexes(): Promise<void> {
  await grants().createIndex(
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: 'connector_grants_ttl' },
  )
}

export const isSealedHandle = (value: unknown): value is string =>
  typeof value === 'string' && HANDLE.test(value)

/** Seals the value and returns the handle the agent passes instead of it. */
export async function sealConnectorSecret(scope: GrantScope, value: string): Promise<string> {
  const handle = `${SEALED_PREFIX}${randomBytes(24).toString('base64url')}`

  await grants().insertOne({
    _id: `secret:${handle}`,
    ...scopeOf(scope),
    secret: sealers.customMcp.seal(value),
    expiresAt: new Date(Date.now() + TTL_MS),
  })

  return handle
}

/** The sealed value, deleted as it is read; null when spent, expired or someone else's. */
export async function takeConnectorSecret(
  scope: GrantScope,
  handle: string,
): Promise<string | null> {
  if (!isSealedHandle(handle)) return null
  const doc = await grants().findOneAndDelete({
    _id: `secret:${handle}`,
    ...scopeOf(scope),
    expiresAt: { $gt: new Date() },
  })

  return doc?.secret ? sealers.customMcp.open(doc.secret) : null
}

/** Records an Admin's approval of one change, answered on its own card. */
export async function grantConnectorChange(
  scope: GrantScope,
  requestId: string,
  change: string,
): Promise<void> {
  await grants().updateOne(
    { _id: `change:${requestId}` },
    {
      $setOnInsert: { ...scopeOf(scope), change, expiresAt: new Date(Date.now() + TTL_MS) },
    },
    { upsert: true },
  )
}

export async function revokeConnectorChange(requestId: string): Promise<void> {
  await grants().deleteOne({ _id: `change:${requestId}` })
}

/** True once, for the exact change the card approved. */
export async function takeConnectorApproval(
  scope: GrantScope,
  requestId: string,
  change: string,
): Promise<boolean> {
  const doc = await grants().findOneAndDelete({
    _id: `change:${requestId}`,
    ...scopeOf(scope),
    change,
    expiresAt: { $gt: new Date() },
  })

  return doc !== null
}

// Copies only the scope, so a caller's extra fields never widen or replace it.
const scopeOf = ({ teamId, sessionId, userId }: GrantScope): GrantScope => ({
  teamId,
  sessionId,
  userId,
})

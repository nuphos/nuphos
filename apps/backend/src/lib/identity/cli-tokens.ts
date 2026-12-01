import { ObjectId } from 'mongodb'

import { db } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { getNuphosUserForCredential } from '@/lib/identity'
import { deleteUserAvatars, pruneAvatars, storeAvatar } from '@/lib/identity/avatar-upload'
import { generateOpaqueToken, hashToken } from '@/lib/oauth/tokens'
import { logEvent } from '@/lib/observability'

import type { NuphosUser } from '@/lib/identity/types'

/**
 * Stored bearer tokens for terminals and bots, unlike the stateless session
 * JWT, so each can be listed and revoked on its own.
 *
 *   - `personal`: a terminal signed in as its user (device login, "as me").
 *     Full user rights, except minting agent tokens and approving device
 *     codes, so a leaked terminal token cannot spread itself.
 *   - `agent`: a named bot acting for its user inside one team. Its messages
 *     are attributed to the bot "via" the user, and it cannot manage tokens,
 *     the account, team membership, or billing (see `cliTokenDenied`).
 *
 * Only the SHA-256 of the secret is stored. A password reset revokes these
 * too, as it does session tokens (`getNuphosUserForCredential`). A personal
 * token lapses after PERSONAL_TTL_MS without use; an agent token is a bot its
 * user made on purpose and lasts until revoked.
 */
export const CLI_TOKEN_PREFIX = 'nup_'

export type CliTokenKind = 'personal' | 'agent'

export type CliTokenDoc = {
  _id: ObjectId
  secretHash: string
  kind: CliTokenKind
  userId: string
  /** Agent tokens only: the one team they may reach. */
  teamId?: string
  name: string
  avatarUrl?: string
  createdAt: Date
  lastUsedAt?: Date
  /** Personal tokens only: pushed out on every use. */
  expiresAt?: Date
  createdIp?: string
}

/** What a request authenticated with a CLI token carries. */
export type CliTokenPrincipal = {
  id: string
  kind: CliTokenKind
  name: string
  teamId?: string
  avatarUrl?: string
  /** Personal tokens only. */
  expiresAt?: string
}

export const cliTokens = () => db().collection<CliTokenDoc>('cli_tokens')

export async function setupCliTokenIndexes(): Promise<void> {
  await Promise.all([
    cliTokens().createIndex({ secretHash: 1 }, { unique: true, name: 'cli_tokens_secret' }),
    cliTokens().createIndex({ userId: 1, createdAt: -1 }, { name: 'cli_tokens_user' }),
    // Agent tokens have no `expiresAt`, so the reaper never touches them.
    cliTokens().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'cli_tokens_ttl' }),
  ])
}

const LAST_USED_RESOLUTION_MS = 60_000
const PERSONAL_TTL_MS = 90 * 24 * 60 * 60 * 1000

const personalExpiry = (now: Date) => new Date(now.getTime() + PERSONAL_TTL_MS)

/**
 * Personal tokens made before they expired get the full lifetime from now
 * (deploy time) rather than lapsing at once. A no-op once all have one.
 */
export async function backfillPersonalTokenExpiry(): Promise<number> {
  const { modifiedCount } = await cliTokens().updateMany(
    { kind: 'personal', expiresAt: { $exists: false } },
    { $set: { expiresAt: personalExpiry(new Date()) } },
  )

  if (modifiedCount > 0) {
    logEvent('info', 'backend.migration.cli_token_expiry_backfilled', { tokens: modifiedCount })
  }

  return modifiedCount
}

export function isCliToken(token: string): boolean {
  return token.startsWith(CLI_TOKEN_PREFIX)
}

export async function mintCliToken(input: {
  kind: CliTokenKind
  userId: string
  teamId?: string
  name: string
  avatarUrl?: string
  createdIp?: string
}): Promise<{ token: string; principal: CliTokenPrincipal }> {
  if (input.kind === 'agent' && !input.teamId) {
    throw new AppError(400, 'invalid_request', 'An agent token needs a team')
  }
  const token = `${CLI_TOKEN_PREFIX}${generateOpaqueToken()}`
  const doc: CliTokenDoc = {
    _id: new ObjectId(),
    secretHash: hashToken(token),
    kind: input.kind,
    userId: input.userId,
    ...(input.kind === 'agent' ? { teamId: input.teamId } : {}),
    name: input.name,
    ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}),
    createdAt: new Date(),
    ...(input.kind === 'personal' ? { expiresAt: personalExpiry(new Date()) } : {}),
    ...(input.createdIp ? { createdIp: input.createdIp } : {}),
  }

  await cliTokens().insertOne(doc)

  return { token, principal: toPrincipal(doc) }
}

export async function authenticateCliToken(
  token: string,
): Promise<{ user: NuphosUser; cliToken: CliTokenPrincipal } | null> {
  const doc = await cliTokens().findOne({ secretHash: hashToken(token) })
  const now = new Date()

  // The TTL reaper runs about once a minute, so expiry is checked here too.
  if (!doc || (doc.expiresAt && doc.expiresAt <= now)) return null
  const user = await getNuphosUserForCredential(doc.userId, doc.createdAt)

  if (!user) return null

  if (!doc.lastUsedAt || now.getTime() - doc.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS) {
    // Best effort: a missed write only makes "last used" a minute staler.
    void cliTokens()
      .updateOne(
        { _id: doc._id },
        {
          $set: {
            lastUsedAt: now,
            ...(doc.kind === 'personal' ? { expiresAt: personalExpiry(now) } : {}),
          },
        },
      )
      .catch(() => {})
  }

  return { user, cliToken: toPrincipal(doc) }
}

export async function listCliTokens(userId: string) {
  const docs = await cliTokens().find({ userId }).sort({ createdAt: -1 }).limit(200).toArray()

  return docs.map((doc) => ({
    ...toPrincipal(doc),
    createdAt: doc.createdAt.toISOString(),
    lastUsedAt: doc.lastUsedAt?.toISOString() ?? null,
    expiresAt: doc.expiresAt?.toISOString() ?? null,
  }))
}

export async function revokeCliToken(userId: string, id: string): Promise<boolean> {
  if (!ObjectId.isValid(id)) return false
  const { deletedCount } = await cliTokens().deleteOne({ _id: new ObjectId(id), userId })

  if (deletedCount === 1) await deleteUserAvatars(id)

  return deletedCount === 1
}

/**
 * Ends every CLI token the user has, as a password reset does. They are
 * already refused (`sessionsInvalidBefore`); this also drops them from lists.
 */
export async function revokeAllCliTokens(userId: string): Promise<void> {
  const docs = await cliTokens()
    .find({ userId }, { projection: { _id: 1 } })
    .toArray()

  await cliTokens().deleteMany({ userId })
  await Promise.all(docs.map((doc) => deleteUserAvatars(doc._id.toHexString())))
}

/**
 * Renames an agent token or sets its avatar (`null` removes it). The filter is
 * the whole scope: this one agent token, owned by `userId`. Nothing else is
 * written, so neither the owner's account nor their other tokens are reachable.
 */
export async function updateAgentProfile(
  userId: string,
  tokenId: string,
  change: { name?: string; avatar?: Uint8Array | null },
): Promise<CliTokenPrincipal> {
  const notFound = new AppError(404, 'not_found', 'No such agent token')

  if (!ObjectId.isValid(tokenId)) throw notFound
  const filter = { _id: new ObjectId(tokenId), userId, kind: 'agent' as const }

  if (!(await cliTokens().findOne(filter, { projection: { _id: 1 } }))) throw notFound
  const avatarUrl = change.avatar ? await storeAvatar(tokenId, change.avatar) : undefined
  const $set = {
    ...(change.name !== undefined ? { name: change.name } : {}),
    ...(avatarUrl ? { avatarUrl } : {}),
  }
  const doc = await cliTokens().findOneAndUpdate(
    filter,
    {
      ...(Object.keys($set).length ? { $set } : {}),
      ...(change.avatar === null ? { $unset: { avatarUrl: '' as const } } : {}),
    },
    { returnDocument: 'after' },
  )

  if (!doc) throw notFound
  if (change.avatar !== undefined) await pruneAvatars(tokenId)

  return toPrincipal(doc)
}

function toPrincipal(doc: CliTokenDoc): CliTokenPrincipal {
  return {
    id: doc._id.toHexString(),
    kind: doc.kind,
    name: doc.name,
    ...(doc.teamId ? { teamId: doc.teamId } : {}),
    ...(doc.avatarUrl ? { avatarUrl: doc.avatarUrl } : {}),
    ...(doc.expiresAt ? { expiresAt: doc.expiresAt.toISOString() } : {}),
  }
}

/**
 * Both kinds, and agent runs too: minting credentials takes a real sign-in, so
 * a leaked CLI token or a run's short-lived JWT cannot outlive its own
 * revocation or expiry. That covers tokens, device-code approval
 * and device join tokens (redeemed into an independent device credential).
 */
const SESSION_ONLY: [RegExp, RegExp][] = [
  [/^POST$/, /^\/auth\/cli-tokens\/?$/],
  [/./, /^\/auth\/sessions(\/|$)/],
  [/./, /^\/auth\/mfa(\/|$)/],
  [/./, /^\/auth\/device\/approve\/?$/],
  [/^POST$/, /^\/agent\/devices\/join-tokens\/?$/],
  // Agents post with channel_post, which wakes the others once at turn end; a token
  // posting here would count as a person and wake every agent at once, itself too.
  [/^POST$/, /^\/agent\/conversations\/[^/]+\/channel-messages\/?$/],
]

/**
 * Bots (agent tokens) and tasks (agent runs) act as their user, but never on
 * the user's account, their tokens, their computers, the team's agents, team
 * membership or billing. Other teams are refused by `token-team-scope`, not here.
 */
const AGENT_DENIED: [RegExp, RegExp][] = [
  [/./, /^\/auth\/cli-tokens(\/|$)/],
  [/./, /^\/auth\/account-deletion/],
  [/^(PUT|PATCH|DELETE)$/, /^\/auth\/(me|ai-consent)(\/|$)/],
  [/./, /^\/push\//],
  [/./, /^\/agent\/devices(\/|$)/],
  // Restarting a computer's Nuphos Desktop ends every agent on it: its person only.
  [/./, /^\/teams\/[^/]+\/computers(\/|$)/],
  [/./, /^\/invitations(\/|$)/],
  [/./, /^\/personal-credentials(\/|$)/],
  [/^POST$/, /^\/teams\/?$/],
  [/^POST$/, /^\/teams\/discoverable\//],
  [/^(PUT|PATCH|DELETE)$/, /^\/teams\/[^/]+\/?$/],
  [/^(PUT|PATCH|DELETE)$/, /^\/teams\/[^/]+\/(agent-runtime|allowed-email-domains)\/?$/],
  // Every write to the team's agents and the user's agent fallback, except a
  // runtime's files, login and sign-in requests. A new write route is denied
  // until it is listed in the exception.
  [
    /^(POST|PUT|PATCH|DELETE)$/,
    /^\/teams\/[^/]+\/(runtime-fallback|(agent|claude-code|codex)-runtimes(?!\/[^/]+\/(files|login|sign-in-requests)(\/|$)))(\/|$)/,
  ],
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/teams\/[^/]+\/(members|invitations)(\/|$)/],
  [/./, /^\/teams\/[^/]+\/(leave|billing|transfer-ownership)(\/|$)/],
]

/** Why this CLI token or agent run may not make this request, or null when it may. */
export function cliTokenDenied(
  cliToken: { kind: CliTokenKind | 'run' },
  method: string,
  path: string,
): string | null {
  const hit = (rules: [RegExp, RegExp][]) => rules.some(([m, p]) => m.test(method) && p.test(path))

  if (hit(SESSION_ONLY)) return 'Sign in on nuphos.ai to do this; a CLI token or agent run cannot.'
  if (cliToken.kind !== 'personal' && hit(AGENT_DENIED)) {
    return 'A bot or task cannot manage the account, its tokens, computers, agents, team membership or billing.'
  }

  return null
}

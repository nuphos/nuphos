import { Hono } from 'hono'
import { z } from 'zod'

import { config } from '@/config'
import { encryptGoogleOAuthClientSecret } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { callbackUrl } from '@/lib/personal-credentials/exchange'
import { GOOGLE_PROVIDERS } from '@/lib/personal-credentials/google'
import {
  googleRevokeFailed,
  revokeConfirmed,
  revokeQuietly,
} from '@/lib/personal-credentials/revoke'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'
import { personalCredentials, teamByosBindings } from '@/models'

import type { TeamAuthVariables } from '@/middleware/auth'
import type { ObjectId } from 'mongodb'

// The team's own Google OAuth client, which its members' Gmail and Google
// Drive Personal Credentials connect and refresh through. Members can see
// whether one is set; only admins change it, and the secret is never returned.
const clientChanged = () =>
  new AppError(
    409,
    'google_oauth_client_conflict',
    'The Google OAuth client was changed by someone else. Reload and try again.',
  )

// Members keep connecting only so fast; past this the admin is asked to try again.
const MAX_CLEANUP_PASSES = 5

async function currentClientId(teamId: string): Promise<string | undefined> {
  const binding = await teamByosBindings().findOne(
    { _id: parseObjectId(teamId, 'teamId') },
    { projection: { 'googleOAuthClient.clientId': 1 } },
  )

  return binding?.googleOAuthClient?.clientId
}

// Refresh tokens belong to the client that issued them, so members' grants
// end with the client: revoked at Google first, then forgotten here, so no
// stored token outlives the client it could never be refreshed through.
// `unchanged` says whether the team's client is still the one this request read: once
// another admin changed it, the grants may be theirs, and this request stops with a conflict.
async function clearTeamGrants(
  teamId: string,
  unchanged: (clientId: string | undefined) => boolean,
): Promise<void> {
  const kept: ObjectId[] = []

  // A member can connect while Google answers. Each pass ends the grants found since the last,
  // so none issued by this client outlives it. A grant Google did not confirm keeps its token,
  // and the client stays as it was, so saving again retries the revoke.
  for (let pass = 0; ; pass++) {
    const docs = await personalCredentials()
      .find({ teamId, provider: { $in: [...GOOGLE_PROVIDERS] }, _id: { $nin: kept } })
      .toArray()

    if (!docs.length) break
    if (pass === MAX_CLEANUP_PASSES) throw googleRevokeFailed()
    const confirmed = new Map<string, boolean>()
    const ended: ObjectId[] = []
    let changed = false

    // One Google revoke ends that Google account's whole grant to the client,
    // covering every provider, so each of a member's Google accounts is revoked
    // once a pass. A member can connect several accounts, and each has its own grant. A
    // Composio connection is one account per provider: each is deleted, pausing its Triggers.
    for (const doc of docs) {
      const account = `${doc.userId}:${doc.providerUserId}`

      if (doc.composioAccountId || !confirmed.has(account)) {
        changed = !unchanged(await currentClientId(teamId))
        if (changed) break
      }
      if (doc.composioAccountId) {
        await revokeQuietly(doc)
        ended.push(doc._id)
        continue
      }
      if (!confirmed.has(account)) confirmed.set(account, await revokeConfirmed(doc))
      if (confirmed.get(account)) ended.push(doc._id)
      else kept.push(doc._id)
    }
    // What Google already ended is forgotten even when this request stops here.
    await personalCredentials().deleteMany({ _id: { $in: ended } })
    if (changed) throw clientChanged()
  }
  if (kept.length) throw googleRevokeFailed()
}

const isDuplicateKeyError = (error: unknown) => (error as { code?: number } | null)?.code === 11000

export const googleOAuthClientRoutes = new Hono<{ Variables: TeamAuthVariables }>()

const clientSchema = z
  .object({
    clientId: z
      .string()
      .trim()
      .regex(/^[\w.-]+\.apps\.googleusercontent\.com$/u, 'Expected a Google OAuth client ID'),
    clientSecret: z.string().trim().min(1).max(200),
  })
  .strict()

googleOAuthClientRoutes.get('/', async (c) => {
  const doc = await teamByosBindings().findOne(
    { _id: parseObjectId(c.get('teamId'), 'teamId') },
    { projection: { 'googleOAuthClient.clientId': 1 } },
  )

  const redirectUris = GOOGLE_PROVIDERS.map((provider) => callbackUrl(provider)).filter(
    (uri): uri is string => uri !== null,
  )

  // Without a client of its own, members can still connect through Composio when it is configured.
  return c.json({
    clientId: doc?.googleOAuthClient?.clientId ?? null,
    composio: Boolean(config.byos.composio.apiKey),
    redirectUris,
  })
})

googleOAuthClientRoutes.put(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', clientSchema),
  async (c) => {
    const { clientId, clientSecret } = c.req.valid('json')
    const teamId = c.get('teamId')
    const _id = parseObjectId(teamId, 'teamId')
    const before = await teamByosBindings().findOne(
      { _id },
      { projection: { 'googleOAuthClient.clientId': 1 } },
    )
    const now = new Date()

    // A new secret for the same client keeps the grants; a different client
    // cannot refresh them. Ended before the write, so a failure leaves the team
    // exactly as it was and saving again retries the whole change.
    const read = before?.googleOAuthClient?.clientId

    if (read && read !== clientId) await clearTeamGrants(teamId, (current) => current === read)

    // Written only over the client that was read, so a concurrent change is
    // never overwritten. Without one, an upsert into a binding that gained a
    // client meanwhile collides on _id.
    const { matchedCount, upsertedCount } = await teamByosBindings()
      .updateOne(
        read
          ? { _id, 'googleOAuthClient.clientId': read }
          : { _id, googleOAuthClient: { $exists: false } },
        {
          $set: {
            googleOAuthClient: {
              clientId,
              encryptedClientSecret: encryptGoogleOAuthClientSecret(clientSecret),
              updatedAt: now,
              updatedBy: c.get('userId'),
            },
            updatedAt: now,
          },
          $setOnInsert: {
            awsRoles: [],
            gcpServiceAccounts: [],
            grafanaInstances: [],
            githubInstallations: [],
            cloudflareAccounts: [],
            tailscaleClients: [],
            zeaburProviders: [],
          },
        },
        { upsert: !read },
      )
      .catch((error: unknown) => {
        if (isDuplicateKeyError(error)) throw clientChanged()
        throw error
      })

    if (!matchedCount && !upsertedCount) throw clientChanged()

    return c.json({ clientId })
  },
)

googleOAuthClientRoutes.delete('/', requireTeamRole('ADMINISTRATOR'), async (c) => {
  const teamId = c.get('teamId')
  const _id = parseObjectId(teamId, 'teamId')
  const before = await teamByosBindings().findOne(
    { _id },
    { projection: { 'googleOAuthClient.clientId': 1 } },
  )

  // Before the removal, for the same reason as a replacement.
  const read = before?.googleOAuthClient?.clientId

  // Another removal meanwhile is the outcome this one asked for.
  await clearTeamGrants(teamId, (current) => current === undefined || current === read)
  if (!before?.googleOAuthClient) return c.body(null, 204)
  // Only the client that was read is removed; one another admin set meanwhile stays.
  const { matchedCount } = await teamByosBindings().updateOne(
    { _id, 'googleOAuthClient.clientId': before.googleOAuthClient.clientId },
    { $unset: { googleOAuthClient: '' } },
  )

  if (!matchedCount) {
    const now = await teamByosBindings().findOne(
      { _id },
      { projection: { 'googleOAuthClient.clientId': 1 } },
    )

    // Another removal got there first, which is the outcome this one asked for.
    if (now?.googleOAuthClient) throw clientChanged()
  }

  return c.body(null, 204)
})

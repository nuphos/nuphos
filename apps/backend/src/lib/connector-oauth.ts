import { createHash, randomBytes } from 'node:crypto'

import { config } from '@/config'
import { canUseAllowList, isPrivateAccess } from '@/lib/byos/access'
import { initialBindingAccess } from '@/lib/byos/initial-access'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import { connectorOAuthReady } from '@/models'

import type { NuphosTeam } from '@/lib/identity/types'
import type { BindingAccess, BindingShareChoice, ConnectorOAuthReady } from '@/models'
import type { ObjectId } from 'mongodb'

/**
 * Writes a staged binding draft into the team and returns the deep-link params.
 * `access` is the member list a new binding starts with; a rebind keeps its own.
 */
export type ConnectorBindPersist<B> = (
  teamId: ObjectId,
  draft: B,
  access: BindingAccess,
) => Promise<Record<string, string>>

/**
 * A rebind replaces the binding's grant, so another member's private binding
 * may only be re-authorized by someone on its list: otherwise its owner would
 * be handed the requester's account, and the requester locked out of it.
 * `access` is the decided list, whose owner is the member re-authorizing.
 */
export function assertMayRebind(existing: { access?: BindingAccess }, access: BindingAccess): void {
  const requester = access.ownerUserId

  if (
    isPrivateAccess(existing.access) &&
    !(requester && canUseAllowList(existing.access?.memberAllowList, requester))
  ) {
    throw new AppError(
      403,
      'binding_private',
      "Only someone it is shared with can re-authorize another member's private connection",
    )
  }
}

/**
 * The list a rebound binding is written with: a rebind keeps what the binding
 * had, including no list at all, and only a new binding takes the decided one.
 */
export function reboundAccess(
  existing: { access?: BindingAccess } | null | undefined,
  access: BindingAccess,
): { access?: BindingAccess } {
  if (!existing) return { access }
  assertMayRebind(existing, access)

  return existing.access ? { access: existing.access } : {}
}

/**
 * OAuth connectors that stay private to the member who connects them whatever
 * the team default, like the cloud accounts.
 */
export const HIGH_PRIVILEGE_PROVIDERS: ReadonlySet<string> = new Set([
  'cloudflare',
  'trello',
  'figma',
  'supabase',
  'vercel',
  'canva',
])

const READY_TTL_MS = 10 * 60_000

/**
 * The browser callback's last step. Binding straight away trusts whoever
 * approved at the provider. Staging hands a one-time completion code only to
 * the client the provider redirected (the approver's), and complete-oauth needs
 * both that code and the requester's session: an authorize link someone else
 * approved never reaches the requester's client, so it binds nothing.
 */
export async function finishConnectorOAuth<B extends object>(input: {
  provider: string
  defer?: boolean
  state: string
  teamId: ObjectId
  requesterUserId: string
  /** What the requester chose when starting the flow. */
  share?: BindingShareChoice
  draft: B
  persist: ConnectorBindPersist<B>
}): Promise<Record<string, string>> {
  const membership = await getTeamMembership(input.requesterUserId, input.teamId.toHexString())
  const access = initialBindingAccess({
    userId: input.requesterUserId,
    team: membership?.team,
    share: input.share,
    highPrivilege: HIGH_PRIVILEGE_PROVIDERS.has(input.provider),
  })

  if (!(input.defer ?? config.byos.connectorOAuthDeferredBind)) {
    return { state: input.state, ...(await input.persist(input.teamId, input.draft, access)) }
  }
  const code = randomBytes(24).toString('base64url')

  await connectorOAuthReady().insertOne({
    _id: input.state,
    codeHash: sha256(code),
    provider: input.provider,
    teamId: input.teamId,
    requesterUserId: input.requesterUserId,
    binding: input.draft as Record<string, unknown>,
    access,
    expiresAt: new Date(Date.now() + READY_TTL_MS),
  })

  return { state: input.state, deferred: '1', code }
}

/** Takes a staged grant: needs the callback's code and the team and user that started it. */
export async function claimConnectorOAuth(input: {
  state: string
  code: string
  teamId: ObjectId
  userId: string
  /** Narrows which grants this caller may take, e.g. by the role they hold now. */
  scope?: Record<string, unknown>
}): Promise<ConnectorOAuthReady> {
  const ready = await connectorOAuthReady().findOneAndDelete({
    ...input.scope,
    _id: input.state,
    codeHash: sha256(input.code),
    teamId: input.teamId,
    requesterUserId: input.userId,
    expiresAt: { $gt: new Date() },
  })

  if (!ready) {
    throw new AppError(404, 'oauth_not_ready', 'No approved connection is waiting for this request')
  }

  return ready
}

/**
 * The list a staged grant is bound with. Grants staged before the access was
 * kept start private to the member who connected them.
 */
export function stagedGrantAccess(
  ready: Pick<ConnectorOAuthReady, 'access' | 'provider' | 'requesterUserId'>,
  team: Pick<NuphosTeam, 'bindingShareDefault'> | undefined,
): BindingAccess {
  return (
    ready.access ??
    initialBindingAccess({
      userId: ready.requesterUserId,
      team,
      highPrivilege: HIGH_PRIVILEGE_PROVIDERS.has(ready.provider),
    })
  )
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

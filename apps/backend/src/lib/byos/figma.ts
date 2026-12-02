import { z } from 'zod'

import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { FigmaIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Composio Figma toolkit (docs.composio.dev/toolkits/figma), pinned so a new
// toolkit release cannot change what an allowed tool does.
const VERSION = '20261101_00'

// A file or branch key from a figma.com/design/<key>/… URL. Composio also takes
// whole URLs; only keys are accepted so a call names exactly one file.
const fileKey = z.string().regex(/^[A-Za-z0-9]{10,64}$/u)
// Comma-separated node ids in API form (`12:345`, instance ids `I12:3;4:5`).
const nodeIds = z
  .string()
  .max(2000)
  .regex(/^[A-Za-z0-9:;-]+(?:,[A-Za-z0-9:;-]+)*$/u)
const depth = z.number().int().min(1).max(10)
const version = z.string().max(64)
// A comment id as Figma returns it. The format is opaque, so only a
// conservative shape is accepted.
const commentId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u)
// Figma documents no length limit for a comment. This is a sanity bound, so a
// runaway generation cannot post a megabyte into someone else's file.
const message = z.string().min(1).max(10_000)
// Where the pin lands. Figma also takes region variants; only the two point
// shapes are forwarded, which is all that anchoring a comment to a frame needs.
const clientMeta = z.union([
  z.object({ x: z.number(), y: z.number() }).strict(),
  z
    .object({
      node_id: z.string().regex(/^[A-Za-z0-9:;-]{1,100}$/u),
      node_offset: z.object({ x: z.number(), y: z.number() }).strict(),
    })
    .strict(),
])

// Only these tools are forwarded; the toolkit's other tools are refused.
const READ_TOOL_SCHEMAS = {
  FIGMA_GET_CURRENT_USER: z.object({}).strict(),
  FIGMA_GET_FILE_METADATA: z.object({ file_key: fileKey }).strict(),
  FIGMA_GET_FILE_JSON: z
    .object({
      file_key: fileKey,
      ids: nodeIds.optional(),
      depth: depth.default(2),
      version: version.optional(),
    })
    .strict(),
  FIGMA_GET_FILE_NODES: z
    .object({
      file_key: fileKey,
      ids: nodeIds,
      depth: depth.optional(),
      version: version.optional(),
    })
    .strict(),
  FIGMA_RENDER_IMAGES_OF_FILE_NODES: z
    .object({
      file_key: fileKey,
      ids: nodeIds,
      format: z.enum(['png', 'jpg', 'svg', 'pdf']).default('png'),
      scale: z.number().min(0.01).max(4).optional(),
      version: version.optional(),
    })
    .strict(),
  FIGMA_GET_COMMENTS_IN_A_FILE: z
    .object({ file_key: fileKey, as_md: z.boolean().default(true) })
    .strict(),
}

// The only writes forwarded: a file's comment thread, which Figma lets any plan
// use and keeps out of the design itself. The toolkit's other write tools stay
// refused — variables (Enterprise-only, and one call can drop a whole
// collection), webhooks (the endpoint URL would be the agent's to choose, which
// makes it an exfiltration channel) and dev resources. Figma's REST API cannot
// edit canvas content at all, so no allow-list here could reach a frame or a
// text layer; that needs Figma's own MCP server in a client it allows.
const WRITE_TOOL_SCHEMAS = {
  FIGMA_ADD_A_COMMENT_TO_A_FILE: z
    .object({
      file_key: fileKey,
      message,
      // A root comment to reply to. Figma refuses a reply to a reply.
      comment_id: commentId.optional(),
      client_meta: clientMeta.optional(),
    })
    .strict(),
  // Figma allows this only for a comment the connection's own account wrote.
  FIGMA_DELETE_A_COMMENT: z.object({ file_key: fileKey, comment_id: commentId }).strict(),
  // Adding a reaction takes an emoji-mart shortcode (`:heart:`, `:+1::skin-tone-2:`)…
  FIGMA_ADD_A_REACTION_TO_A_COMMENT: z
    .object({
      file_key: fileKey,
      comment_id: commentId,
      emoji: z.string().regex(/^(?::[a-z0-9_+-]{1,40}:){1,3}$/u),
    })
    .strict(),
  // …while removing one takes the literal character Figma stored, so the two
  // cannot share a schema.
  FIGMA_DELETE_A_REACTION: z
    .object({ file_key: fileKey, comment_id: commentId, emoji: z.string().min(1).max(16) })
    .strict(),
}

const TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  ...READ_TOOL_SCHEMAS,
  ...WRITE_TOOL_SCHEMAS,
}

export const FIGMA_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))
/** Forwarded tools that change something in Figma, for prompts and logs. */
export const FIGMA_WRITE_TOOLS = new Set(Object.keys(WRITE_TOOL_SCHEMAS))

export function figmaToolArguments(tool: string, args: Record<string, unknown>) {
  const parsed = TOOL_SCHEMAS[tool]?.safeParse(args)

  if (!parsed?.success)
    throw new AppError(400, 'figma_arguments_not_allowed', 'Unsupported Figma tool arguments')

  return parsed.data
}

function figmaAuthConfig(): Promise<string> {
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'figma_not_configured',
      'Figma connection is not configured on this server',
    )
  }

  return composioAuthConfigId('figma')
}

export async function figmaConnectLink(userId: string, callbackUrl: string) {
  const link = await composioRequest<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: await figmaAuthConfig(), user_id: userId, callback_url: callbackUrl },
  )

  if (
    typeof link.connected_account_id !== 'string' ||
    !/^ca_[A-Za-z0-9_-]+$/u.test(link.connected_account_id)
  )
    throw new AppError(502, 'figma_invalid_account', 'Invalid Figma connected account')
  let redirect: URL

  try {
    redirect = new URL(link.redirect_url)
  } catch {
    throw new AppError(502, 'figma_invalid_link', 'Invalid Figma connection link')
  }

  if (
    redirect.protocol !== 'https:' ||
    redirect.hostname !== 'connect.composio.dev' ||
    redirect.port ||
    redirect.username ||
    redirect.password
  ) {
    throw new AppError(502, 'figma_invalid_link', 'Invalid Figma connection link')
  }

  return { authorizeUrl: redirect.href, accountId: link.connected_account_id }
}

export async function verifyFigmaConnection(accountId: string, userId: string) {
  const account = await composioRequest<{
    user_id?: string
    status?: string
    toolkit?: { slug?: string }
    auth_config?: { id?: string }
  }>('GET', `/connected_accounts/${encodeURIComponent(accountId)}`)

  if (
    account.status !== 'ACTIVE' ||
    account.user_id !== userId ||
    account.toolkit?.slug !== 'figma' ||
    account.auth_config?.id !== (await figmaAuthConfig())
  ) {
    throw new AppError(
      403,
      'figma_reconnect_required',
      'Figma connection is inactive or does not match this authorization',
    )
  }
}

/** Composio's tool error for a revoked or expired token: `{"status":401,"err":"Invalid token"}`. */
export function figmaTokenRevoked(error: unknown): boolean {
  if (typeof error !== 'string') return false
  try {
    const parsed: unknown = JSON.parse(error)

    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as { status?: unknown }).status === 401
    )
  } catch {
    return false
  }
}

/**
 * Figma's refusal when the grant lacks `file_comments:write`, surfaced verbatim
 * by Composio. The auth config is Composio-managed, so the scopes come from
 * Composio's own Figma app and a connection made before it requested comment
 * access has to be reconnected rather than retried.
 */
export function figmaScopeMissing(error: unknown): boolean {
  if (typeof error !== 'string') return false
  try {
    const parsed: unknown = JSON.parse(error)

    if (typeof parsed !== 'object' || parsed === null) return false
    const body = parsed as { status?: unknown; err?: unknown }

    return body.status === 403 && typeof body.err === 'string' && /scope/iu.test(body.err)
  } catch {
    return false
  }
}

export async function executeFigmaTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
) {
  if (!FIGMA_TOOLS.has(tool))
    throw new AppError(400, 'figma_tool_not_allowed', 'Unsupported Figma tool')
  const toolArguments = figmaToolArguments(tool, args)

  await verifyFigmaConnection(accountId, userId)
  const result = await composioRequest<{
    successful: boolean
    data: unknown
    error?: unknown
    log_id?: unknown
  }>('POST', `/tools/execute/${tool}`, {
    connected_account_id: accountId,
    user_id: userId,
    arguments: toolArguments,
    version: VERSION,
  })

  // Figma keeps one token per app and user: approving the app again, even in an
  // attempt that was then cancelled, revokes the earlier token while Composio
  // still reports the account ACTIVE. Only reconnecting recovers from that.
  if (!result.successful && figmaTokenRevoked(result.error))
    throw new AppError(
      403,
      'figma_reconnect_required',
      'Figma no longer accepts this connection; reconnect Figma to continue',
    )
  if (!result.successful && figmaScopeMissing(result.error))
    throw new AppError(
      403,
      'figma_reconnect_required',
      'This Figma connection was authorized without comment access; reconnect Figma to continue',
    )
  if (!result.successful)
    throw new AppError(
      502,
      'figma_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      `Figma denied or could not complete this call (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
    )

  return { successful: true, data: result.data }
}

export async function findFigmaIntegration(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<FigmaIntegrationBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { figmaIntegrations: 1 } },
  )

  return (doc?.figmaIntegrations ?? []).find((b) => b.id.equals(bindingId)) ?? null
}

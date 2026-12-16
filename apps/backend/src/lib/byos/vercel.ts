import { z } from 'zod'

import { config } from '@/config'
import { composioAuthConfigId, composioRequest } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { VercelIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

// Composio Vercel toolkit (docs.composio.dev/toolkits/vercel), pinned so a new
// toolkit release cannot change what an allowed tool does.
const VERSION = '20261118_00'

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/u)
// A deployment id (dpl_…) or its *.vercel.app host name.
const idOrUrl = z.string().regex(/^[A-Za-z0-9_.-]{1,253}$/u)
const domainName = z.string().regex(/^[A-Za-z0-9.-]{1,253}$/u)
const ms = z.number().int().nonnegative()
const limit = z.number().int().min(1).max(100)
const scope = { teamId: id.optional(), slug: id.optional() }
const snakeScope = { team_id: id.optional(), slug: id.optional() }
const envTarget = z.enum(['production', 'preview', 'development'])
const envType = z.enum(['plain', 'encrypted', 'sensitive'])
const redirectCode = z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)])
const dnsRecordType = z.enum([
  'A',
  'AAAA',
  'ALIAS',
  'CAA',
  'CNAME',
  'HTTPS',
  'MX',
  'SRV',
  'TXT',
  'NS',
])
const shortText = z.string().max(256)
const commandText = z.string().max(1024)
const blobRegion = z.enum([
  'arn1',
  'bom1',
  'cdg1',
  'cle1',
  'cpt1',
  'dub1',
  'dxb1',
  'fra1',
  'gru1',
  'hkg1',
  'hnd1',
  'iad1',
  'icn1',
  'kix1',
  'lhr1',
  'pdx1',
  'sfo1',
  'sin1',
  'syd1',
  'yul1',
])

const deploymentFile = z
  .object({
    file: z.string().min(1).max(512),
    data: z.string().max(2_000_000).optional(),
    sha: z
      .string()
      .regex(/^[a-f0-9]{40}$/u)
      .optional(),
    size: z.number().int().nonnegative().optional(),
    encoding: z.enum(['utf-8', 'base64']).optional(),
  })
  .strict()

const gitSource = z
  .object({
    type: z.enum(['github', 'gitlab', 'bitbucket']),
    repoId: z.union([z.string().min(1).max(128), z.number().int().positive()]).optional(),
    projectId: z.union([z.string().min(1).max(128), z.number().int().positive()]).optional(),
    repoUuid: z.string().min(1).max(128).optional(),
    workspaceUuid: z.string().min(1).max(128).optional(),
    ref: z.string().min(1).max(250).optional(),
    sha: z
      .string()
      .regex(/^[a-f0-9]{7,40}$/u)
      .optional(),
  })
  .strict()

const projectSettings = z
  .object({
    buildCommand: commandText.nullable().optional(),
    devCommand: commandText.nullable().optional(),
    framework: z.string().max(64).nullable().optional(),
    installCommand: commandText.nullable().optional(),
    outputDirectory: shortText.nullable().optional(),
    rootDirectory: shortText.nullable().optional(),
    nodeVersion: z.string().max(16).optional(),
  })
  .strict()

const createProjectEnv = z
  .object({
    key: z.string().min(1).max(256),
    value: z.string().max(65_536),
    type: envType.optional(),
    target: z.union([envTarget, z.array(envTarget).min(1).max(3)]).optional(),
    gitBranch: z.string().max(250).optional(),
  })
  .strict()

// Curated read-only allow-list: safe on both legacy read-only bindings and
// newly authorized read/write bindings. Env-var read/pull tools, token tools,
// Edge Config data reads, log drains, and artifact downloads are excluded.
const READ_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  VERCEL_GET_AUTH_USER: z.object({}).strict(),
  VERCEL_LIST_TEAMS: z
    .object({ limit: limit.optional(), since: ms.optional(), until: ms.optional() })
    .strict(),
  VERCEL_LIST_PROJECTS: z
    .object({
      teamId: id.optional(),
      search: z.string().max(100).optional(),
      limit: limit.optional(),
      since: ms.optional(),
      until: ms.optional(),
    })
    .strict(),
  VERCEL_GET_PROJECT: z.object({ projectIdOrName: id, teamId: id.optional() }).strict(),
  VERCEL_GET_DEPLOYMENTS: z
    .object({
      ...scope,
      projectId: id.optional(),
      app: z.string().max(100).optional(),
      sha: z
        .string()
        .regex(/^[a-f0-9]{7,40}$/u)
        .optional(),
      branch: z.string().max(250).optional(),
      state: z.string().max(100).optional(),
      target: z.string().max(100).optional(),
      limit: limit.optional(),
      since: ms.optional(),
      until: ms.optional(),
    })
    .strict(),
  VERCEL_GET_DEPLOYMENT: z.object({ ...scope, idOrUrl }).strict(),
  VERCEL_GET_DEPLOYMENT_EVENTS2: z
    .object({
      ...scope,
      idOrUrl,
      direction: z.enum(['forward', 'backward']).optional(),
      limit: z.number().int().min(-1).max(1000).optional(),
      since: ms.optional(),
      until: ms.optional(),
      builds: z.union([z.literal(0), z.literal(1)]).optional(),
      statusCode: z.string().max(16).optional(),
    })
    .strict(),
  VERCEL_GET_RUNTIME_LOGS: z.object({ ...scope, projectId: id, deploymentId: id }).strict(),
  VERCEL_LIST_DOMAINS: z
    .object({ ...scope, limit: limit.optional(), since: ms.optional(), until: ms.optional() })
    .strict(),
  VERCEL_GET_PROJECT_DOMAINS: z
    .object({
      ...scope,
      idOrName: id,
      production: z.boolean().optional(),
      verified: z.boolean().optional(),
      limit: limit.optional(),
    })
    .strict(),
  VERCEL_GET_DOMAIN_CONFIG: z
    .object({
      ...scope,
      domain: domainName,
      strict: z.enum(['true', 'false']).optional(),
      projectIdOrName: id.optional(),
    })
    .strict(),
  VERCEL_LIST_DNS_RECORDS: z
    .object({
      ...scope,
      domain: domainName,
      limit: z
        .string()
        .regex(/^\d{1,3}$/u)
        .optional(),
      since: z
        .string()
        .regex(/^\d{1,16}$/u)
        .optional(),
      until: z
        .string()
        .regex(/^\d{1,16}$/u)
        .optional(),
    })
    .strict(),
  VERCEL_GET_STORAGE_STORE: z
    .object({
      id,
      'skip-metadata': z.boolean().optional(),
      'include-guides': z.boolean().optional(),
    })
    .strict(),
}

// Curated write allow-list: requires a binding authorized with `writeEnabled: true`.
// Fails closed by construction — excludes:
// - secret-reading / token / OAuth / protection-bypass / webhook / drain tools
// - sandbox command execution / session shell tools
// - team/project membership, access group, repository permission, and transfer tools
// - domain purchase/transfer, billing, and irreversible project/domain/store/user deletions
const WRITE_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  VERCEL_CREATE_PROJECT2: z
    .object({
      ...scope,
      name: z.string().min(1).max(100),
      framework: z.string().max(64).optional(),
      buildCommand: commandText.optional(),
      devCommand: commandText.optional(),
      installCommand: commandText.optional(),
      outputDirectory: shortText.optional(),
      rootDirectory: shortText.optional(),
      publicSource: z.boolean().optional(),
      serverlessFunctionRegion: z.string().max(32).optional(),
      gitRepository: z
        .object({
          type: z.enum(['github', 'gitlab', 'bitbucket']),
          repo: z.string().min(1).max(200),
        })
        .strict()
        .optional(),
      environmentVariables: z.array(createProjectEnv).max(50).optional(),
    })
    .strict(),
  VERCEL_UPDATE_PROJECT2: z
    .object({
      ...scope,
      idOrName: id,
      name: z.string().min(1).max(100).optional(),
      framework: z.string().max(64).optional(),
      nodeVersion: z.string().max(16).optional(),
      buildCommand: commandText.optional(),
      devCommand: commandText.optional(),
      installCommand: commandText.optional(),
      outputDirectory: shortText.optional(),
      rootDirectory: shortText.optional(),
      publicSource: z.boolean().optional(),
      serverlessFunctionRegion: z.string().max(32).optional(),
      autoAssignCustomDomains: z.boolean().optional(),
      previewDeploymentsDisabled: z.boolean().optional(),
    })
    .strict(),
  VERCEL_CREATE_NEW_DEPLOYMENT: z
    .object({
      ...scope,
      name: z.string().min(1).max(100),
      project: id.optional(),
      deploymentId: id.optional(),
      target: z.enum(['production', 'staging']).optional(),
      forceNew: z.enum(['0', '1']).optional(),
      skipAutoDetectionConfirmation: z.enum(['0', '1']).optional(),
      files: z.array(deploymentFile).max(200).optional(),
      gitSource: gitSource.optional(),
      meta: z.record(z.string().max(64), z.string().max(512)).optional(),
      projectSettings: projectSettings.optional(),
    })
    .strict(),
  VERCEL_CANCEL_DEPLOYMENT: z.object({ ...snakeScope, id }).strict(),
  VERCEL_REQUEST_PROMOTE: z.object({ ...scope, projectId: id, deploymentId: id }).strict(),
  VERCEL_REQUEST_ROLLBACK: z
    .object({
      ...snakeScope,
      project_id: id,
      deployment_id: id,
      description: z.string().max(500).optional(),
    })
    .strict(),
  VERCEL_ADD_PROJECT_DOMAIN: z
    .object({
      ...scope,
      idOrName: id,
      name: domainName,
      redirect: domainName.optional(),
      redirectStatusCode: redirectCode.optional(),
      gitBranch: z.string().max(250).optional(),
      customEnvironmentId: id.optional(),
    })
    .strict(),
  VERCEL_VERIFY_PROJECT_DOMAIN: z.object({ ...scope, idOrName: id, domain: domainName }).strict(),
  VERCEL_UPDATE_PROJECT_DOMAIN: z
    .object({
      ...scope,
      idOrName: id,
      domain: domainName,
      redirect: domainName.optional(),
      redirectStatusCode: redirectCode.optional(),
      gitBranch: z.string().max(250).optional(),
    })
    .strict(),
  VERCEL_REMOVE_PROJECT_DOMAIN: z
    .object({
      ...scope,
      idOrName: id,
      domain: domainName,
      removeRedirects: z.boolean().optional(),
    })
    .strict(),
  VERCEL_CREATE_DNS_RECORD: z
    .object({
      ...scope,
      domain: domainName,
      name: z.string().max(253),
      type: dnsRecordType,
      value: z.string().max(1024).optional(),
      ttl: z.number().int().min(60).max(2_147_483_647).optional(),
      mxPriority: z.number().int().min(0).max(65_535).optional(),
      comment: z.string().max(500).optional(),
    })
    .strict(),
  VERCEL_UPDATE_DNS_RECORD: z
    .object({
      ...scope,
      recordId: id,
      name: z.string().max(253).optional(),
      type: dnsRecordType.optional(),
      value: z.string().max(1024).optional(),
      ttl: z.number().int().min(60).max(2_147_483_647).optional(),
      mxPriority: z.number().int().min(0).max(65_535).optional(),
      comment: z.string().max(500).optional(),
    })
    .strict(),
  VERCEL_DELETE_DNS_RECORD: z.object({ ...scope, domain: domainName, recordId: id }).strict(),
  VERCEL_ADD_ENVIRONMENT_VARIABLE: z
    .object({
      ...scope,
      idOrName: id,
      key: z.string().min(1).max(256),
      value: z.string().max(65_536),
      type: envType,
      target: z.array(envTarget).min(1).max(3),
      upsert: z.boolean().optional(),
      comment: z.string().max(500).optional(),
      gitBranch: z.string().max(250).optional(),
      customEnvironmentIds: z.array(id).max(20).optional(),
    })
    .strict(),
  VERCEL_EDIT_PROJECT_ENV: z
    .object({
      ...scope,
      idOrName: id,
      id,
      key: z.string().min(1).max(256).optional(),
      value: z.string().max(65_536).optional(),
      type: envType.optional(),
      target: z.array(envTarget).min(1).max(3).optional(),
      comment: z.string().max(500).optional(),
      gitBranch: z.string().max(250).optional(),
      customEnvironmentIds: z.array(id).max(20).optional(),
    })
    .strict(),
  VERCEL_DELETE_PROJECT_ENV: z
    .object({
      ...scope,
      idOrName: id,
      id,
      customEnvironmentId: id.optional(),
    })
    .strict(),
  VERCEL_CREATE_BLOB_STORE: z
    .object({
      name: z.string().min(1).max(70),
      access: z.enum(['public', 'private']).optional(),
      region: blobRegion.optional(),
      projectId: id.optional(),
    })
    .strict(),
  VERCEL_CONNECT_BLOB_STORE: z
    .object({
      storeId: id,
      projectId: id,
      envVarPrefix: z
        .string()
        .regex(/^[A-Z0-9_]{1,64}$/u)
        .optional(),
      envVarEnvironments: z.array(envTarget).min(1).max(3).optional(),
    })
    .strict(),
}

const TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  ...READ_TOOL_SCHEMAS,
  ...WRITE_TOOL_SCHEMAS,
}

export const VERCEL_READ_TOOLS = new Set(Object.keys(READ_TOOL_SCHEMAS))
export const VERCEL_WRITE_TOOLS = new Set(Object.keys(WRITE_TOOL_SCHEMAS))
export const VERCEL_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))

export function vercelToolArguments(tool: string, args: Record<string, unknown>) {
  const parsed = TOOL_SCHEMAS[tool]?.safeParse(args)

  if (!parsed?.success)
    throw new AppError(400, 'vercel_arguments_not_allowed', 'Unsupported Vercel tool arguments')

  return parsed.data
}

function vercelAuthConfig(): Promise<string> {
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'vercel_not_configured',
      'Vercel connection is not configured on this server',
    )
  }

  return composioAuthConfigId('vercel', 'custom_oauth')
}

export async function vercelConnectLink(userId: string, callbackUrl: string) {
  const link = await composioRequest<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    { auth_config_id: await vercelAuthConfig(), user_id: userId, callback_url: callbackUrl },
  )

  if (
    typeof link.connected_account_id !== 'string' ||
    !/^ca_[A-Za-z0-9_-]+$/u.test(link.connected_account_id)
  )
    throw new AppError(502, 'vercel_invalid_account', 'Invalid Vercel connected account')
  let redirect: URL

  try {
    redirect = new URL(link.redirect_url)
  } catch {
    throw new AppError(502, 'vercel_invalid_link', 'Invalid Vercel connection link')
  }

  if (
    redirect.protocol !== 'https:' ||
    redirect.hostname !== 'connect.composio.dev' ||
    redirect.port ||
    redirect.username ||
    redirect.password
  ) {
    throw new AppError(502, 'vercel_invalid_link', 'Invalid Vercel connection link')
  }

  return { authorizeUrl: redirect.href, accountId: link.connected_account_id }
}

export async function verifyVercelConnection(accountId: string, userId: string) {
  const account = await composioRequest<{
    user_id?: string
    status?: string
    toolkit?: { slug?: string }
    auth_config?: { id?: string }
  }>('GET', `/connected_accounts/${encodeURIComponent(accountId)}`)

  if (
    account.status !== 'ACTIVE' ||
    account.user_id !== userId ||
    account.toolkit?.slug !== 'vercel' ||
    account.auth_config?.id !== (await vercelAuthConfig())
  ) {
    throw new AppError(
      403,
      'vercel_reconnect_required',
      'Vercel connection is inactive or does not match this authorization',
    )
  }
}

/** A tool error carrying HTTP 401: the upstream token was revoked or expired. */
export function vercelTokenRevoked(error: unknown): boolean {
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

export async function executeVercelTool(
  accountId: string,
  userId: string,
  tool: string,
  args: Record<string, unknown>,
  options?: { writeEnabled?: boolean },
) {
  if (!VERCEL_TOOLS.has(tool))
    throw new AppError(400, 'vercel_tool_not_allowed', 'Unsupported Vercel tool')
  if (VERCEL_WRITE_TOOLS.has(tool) && !options?.writeEnabled)
    throw new AppError(
      403,
      'vercel_write_not_enabled',
      'This Vercel connection is read-only. Reconnect Vercel to authorize write access.',
    )
  const toolArguments = vercelToolArguments(tool, args)

  await verifyVercelConnection(accountId, userId)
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

  // A revoked or expired Vercel token comes back as a 401 tool error while
  // Composio still reports the account ACTIVE. Only reconnecting recovers from that.
  if (!result.successful && vercelTokenRevoked(result.error))
    throw new AppError(
      403,
      'vercel_reconnect_required',
      'Vercel no longer accepts this connection; connect Vercel again and remove this one',
    )
  if (!result.successful)
    throw new AppError(
      502,
      'vercel_tool_failed',
      // The upstream error text can echo request URLs, so only Composio's log id goes out.
      `Vercel denied or could not complete this call (Composio log ${typeof result.log_id === 'string' ? result.log_id : 'unavailable'}).`,
    )

  return { successful: true, data: result.data }
}

export async function findVercelIntegration(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<VercelIntegrationBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { vercelIntegrations: 1 } },
  )

  return (doc?.vercelIntegrations ?? []).find((b) => b.id.equals(bindingId)) ?? null
}

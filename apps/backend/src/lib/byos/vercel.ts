import { VERCEL_READ_TOOL_SCHEMAS } from '@/lib/byos/vercel-read-tools'
import { vercelRestCall } from '@/lib/byos/vercel-rest'
import { VERCEL_WRITE_TOOL_SCHEMAS } from '@/lib/byos/vercel-write-tools'
import { AppError } from '@/lib/errors'
import { teamByosBindings } from '@/models'

import type { VercelIntegrationBinding } from '@/models'
import type { ObjectId } from 'mongodb'

const TOOL_SCHEMAS = {
  ...VERCEL_READ_TOOL_SCHEMAS,
  ...VERCEL_WRITE_TOOL_SCHEMAS,
}

export const VERCEL_READ_TOOLS = new Set(Object.keys(VERCEL_READ_TOOL_SCHEMAS))
export const VERCEL_WRITE_TOOLS = new Set(Object.keys(VERCEL_WRITE_TOOL_SCHEMAS))
export const VERCEL_TOOLS = new Set(Object.keys(TOOL_SCHEMAS))

const ENV_WRITE_TOOLS = new Set([
  'VERCEL_ADD_ENVIRONMENT_VARIABLE',
  'VERCEL_EDIT_PROJECT_ENV',
  'VERCEL_DELETE_PROJECT_ENV',
])
const PROJECT_RESPONSE_TOOLS = new Set([
  'VERCEL_GET_PROJECT',
  'VERCEL_LIST_PROJECTS',
  'VERCEL_CREATE_PROJECT2',
  'VERCEL_UPDATE_PROJECT2',
])
const ENV_SECRET_KEYS = new Set(['value', 'decrypted'])
const PROJECT_SECRET_KEYS = new Set(['protectionBypass', 'env'])

function omitKeys(value: unknown, blocked: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => omitKeys(item, blocked))
  if (!value || typeof value !== 'object') return value
  const cleaned: Record<string, unknown> = {}

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (blocked.has(key)) continue
    cleaned[key] = omitKeys(entry, blocked)
  }

  return cleaned
}

/**
 * Strips sensitive fields that upstream Vercel responses can include:
 * - `value` and `decrypted` on env-variable write responses
 * - `protectionBypass` and `env` on project read/write responses
 */
export function sanitizeVercelToolData(tool: string, data: unknown): unknown {
  if (ENV_WRITE_TOOLS.has(tool)) return omitKeys(data, ENV_SECRET_KEYS)
  if (PROJECT_RESPONSE_TOOLS.has(tool)) return omitKeys(data, PROJECT_SECRET_KEYS)

  return data
}

export function vercelToolArguments(tool: string, args: Record<string, unknown>) {
  const parsed = TOOL_SCHEMAS[tool]?.safeParse(args)

  if (!parsed?.success)
    throw new AppError(400, 'vercel_arguments_not_allowed', 'Unsupported Vercel tool arguments')

  return parsed.data
}

function checkedToolArguments(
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
      'This Vercel connection is read-only. Reconnect Vercel from the Desktop app to authorize write access.',
    )

  return vercelToolArguments(tool, args)
}

/** Runs a tool for a binding straight against Vercel; a binding without an installation predates that and must reconnect. */
export async function executeVercelBindingTool(
  binding: VercelIntegrationBinding,
  tool: string,
  args: Record<string, unknown>,
) {
  const toolArguments = checkedToolArguments(tool, args, {
    writeEnabled: Boolean(binding.writeEnabled),
  })

  if (!binding.installationId)
    throw new AppError(
      403,
      'vercel_reconnect_required',
      'Vercel no longer accepts this connection; connect Vercel again and remove this one',
    )
  const data = await vercelRestCall(binding.installationId, tool, toolArguments)

  return { successful: true, data: sanitizeVercelToolData(tool, data) }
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

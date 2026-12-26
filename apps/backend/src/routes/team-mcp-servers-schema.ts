import { z } from 'zod'

import { encryptCustomMcpSecret } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import {
  MCP_SERVER_NAME_PATTERN,
  mcpServerAuthType,
  mcpServerUrlReason,
  ownMcpServerName,
  reservedMcpServerName,
} from '@/lib/mcp/team-servers'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { TeamMcpServer, TeamMcpServerOAuthConfig } from '@/lib/mcp/team-servers'
import type { CustomMcpOAuthStatus } from '@/lib/personal-credentials/custom-mcp-oauth'

// Set by the HTTP client or the MCP transport, not by a stored credential.
const RESERVED_HEADER =
  /^(host|content-length|content-type|transfer-encoding|connection|user-agent|accept-encoding)$/i

const url = z
  .string()
  .max(2048)
  .superRefine((value, ctx) => {
    const reason = mcpServerUrlReason(value)

    if (reason) ctx.addIssue({ code: z.ZodIssueCode.custom, message: reason })
  })
const serverName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    MCP_SERVER_NAME_PATTERN,
    'Name must start with a letter or digit and use only letters, digits, hyphens, and underscores',
  )
  .refine((name) => !reservedMcpServerName(name), 'This name is reserved')
const headerName = z
  .string()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/, 'Invalid header name')
  .refine((name) => !RESERVED_HEADER.test(name), 'This header is set by Nuphos')
const headerValue = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\r\n\0]*$/, 'Invalid header value')
const uniqueNames = (headers: { name: string }[]) =>
  new Set(headers.map((header) => header.name.toLowerCase())).size === headers.length
const headerList = z
  .array(z.object({ name: headerName, value: headerValue }))
  .max(10)
  .refine(uniqueNames, 'Duplicate header')
const oauthInputSchema = z.object({
  clientId: z.string().trim().max(512).nullable().optional(),
  clientSecret: z.string().max(4096).nullable().optional(),
  scopes: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
})
const authTypeSchema = z.enum(['headers', 'oauth'])

export const createMcpServerSchema = z.object({
  name: serverName.refine((name) => !ownMcpServerName(name), 'This name is reserved'),
  url,
  authType: authTypeSchema.default('headers'),
  headers: headerList.default([]),
  oauth: oauthInputSchema.optional(),
})

export const updateMcpServerSchema = z.object({
  name: serverName.optional(),
  url: url.optional(),
  authType: authTypeSchema.optional(),
  /** The full list; a header without a value keeps its stored one. */
  headers: z
    .array(z.object({ name: headerName, value: headerValue.optional() }))
    .max(10)
    .refine(uniqueNames, 'Duplicate header')
    .optional(),
  oauth: oauthInputSchema.optional(),
})

export function mcpServerView(
  server: TeamMcpServer,
  options: { isAdmin: boolean; oauthStatus?: CustomMcpOAuthStatus },
) {
  const authType = mcpServerAuthType(server)

  return {
    id: server._id.toHexString(),
    name: server.name,
    url: server.url,
    authType,
    headers: authType === 'headers' ? server.headers.map((header) => header.name) : [],
    ...(authType === 'oauth'
      ? {
          oauthStatus: options.oauthStatus ?? 'not_signed_in',
          ...(options.isAdmin
            ? {
                oauth: {
                  clientId: server.oauth?.clientId ?? null,
                  hasClientSecret: Boolean(server.oauth?.encryptedClientSecret),
                  scopes: server.oauth?.scopes ?? [],
                },
              }
            : {}),
        }
      : {}),
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  }
}

export function sealMcpHeaders(
  stored: { name: string; value: EncryptedSecret }[],
  headers: { name: string; value?: string }[],
): { name: string; value: EncryptedSecret }[] {
  const previous = new Map(stored.map((header) => [header.name.toLowerCase(), header.value]))

  return headers.map((header) => {
    const value =
      header.value === undefined
        ? previous.get(header.name.toLowerCase())
        : encryptCustomMcpSecret(header.value)

    if (!value)
      throw new AppError(400, 'header_value_required', `Enter a value for ${header.name}.`)

    return { name: header.name, value }
  })
}

function resolveClientSecret(
  stored: EncryptedSecret | undefined,
  input: string | null | undefined,
  dropPrevious: boolean,
): EncryptedSecret | undefined {
  if (input === undefined) return dropPrevious ? undefined : stored

  return input ? encryptCustomMcpSecret(input) : undefined
}

export function sealMcpOAuthConfig(
  stored: TeamMcpServerOAuthConfig | undefined,
  input: z.infer<typeof oauthInputSchema> | undefined,
  dropPreviousSecret: boolean,
): TeamMcpServerOAuthConfig {
  const rawClientId = input?.clientId === undefined ? stored?.clientId : input.clientId?.trim()
  const clientId = rawClientId ?? undefined
  const encryptedClientSecret = resolveClientSecret(
    stored?.encryptedClientSecret,
    input?.clientSecret,
    dropPreviousSecret,
  )
  const scopes = input?.scopes ?? stored?.scopes

  return {
    ...(clientId ? { clientId } : {}),
    ...(encryptedClientSecret ? { encryptedClientSecret } : {}),
    ...(scopes?.length ? { scopes } : {}),
  }
}

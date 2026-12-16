import { z } from 'zod'

export const vercelId = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/u)
export const vercelDomainName = z.string().regex(/^[A-Za-z0-9.-]{1,253}$/u)
export const vercelScope = { teamId: vercelId.optional(), slug: vercelId.optional() }

const idOrUrl = z.string().regex(/^[A-Za-z0-9_.-]{1,253}$/u)
const ms = z.number().int().nonnegative()
const limit = z.number().int().min(1).max(100)

// Curated read-only allow-list: safe on both legacy read-only bindings and
// newly authorized read/write bindings. Env-var read/pull tools, token tools,
// Edge Config data reads, log drains, and artifact downloads are excluded.
export const VERCEL_READ_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  VERCEL_GET_AUTH_USER: z.object({}).strict(),
  VERCEL_LIST_TEAMS: z
    .object({ limit: limit.optional(), since: ms.optional(), until: ms.optional() })
    .strict(),
  VERCEL_LIST_PROJECTS: z
    .object({
      teamId: vercelId.optional(),
      search: z.string().max(100).optional(),
      limit: limit.optional(),
      since: ms.optional(),
      until: ms.optional(),
    })
    .strict(),
  VERCEL_GET_PROJECT: z.object({ projectIdOrName: vercelId, teamId: vercelId.optional() }).strict(),
  VERCEL_GET_DEPLOYMENTS: z
    .object({
      ...vercelScope,
      projectId: vercelId.optional(),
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
  VERCEL_GET_DEPLOYMENT: z.object({ ...vercelScope, idOrUrl }).strict(),
  VERCEL_GET_DEPLOYMENT_EVENTS2: z
    .object({
      ...vercelScope,
      idOrUrl,
      direction: z.enum(['forward', 'backward']).optional(),
      limit: z.number().int().min(-1).max(1000).optional(),
      since: ms.optional(),
      until: ms.optional(),
      builds: z.union([z.literal(0), z.literal(1)]).optional(),
      statusCode: z.string().max(16).optional(),
    })
    .strict(),
  VERCEL_GET_RUNTIME_LOGS: z
    .object({ ...vercelScope, projectId: vercelId, deploymentId: vercelId })
    .strict(),
  VERCEL_LIST_DOMAINS: z
    .object({ ...vercelScope, limit: limit.optional(), since: ms.optional(), until: ms.optional() })
    .strict(),
  VERCEL_GET_PROJECT_DOMAINS: z
    .object({
      ...vercelScope,
      idOrName: vercelId,
      production: z.boolean().optional(),
      verified: z.boolean().optional(),
      limit: limit.optional(),
    })
    .strict(),
  VERCEL_GET_DOMAIN_CONFIG: z
    .object({
      ...vercelScope,
      domain: vercelDomainName,
      strict: z.enum(['true', 'false']).optional(),
      projectIdOrName: vercelId.optional(),
    })
    .strict(),
  VERCEL_LIST_DNS_RECORDS: z
    .object({
      ...vercelScope,
      domain: vercelDomainName,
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
      id: vercelId,
      'skip-metadata': z.boolean().optional(),
      'include-guides': z.boolean().optional(),
    })
    .strict(),
}

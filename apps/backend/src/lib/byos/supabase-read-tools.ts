import { z } from 'zod'

// A project ref: 20 lowercase letters or digits (Supabase project refs are 20 lowercase letters).
export const supabaseRef = z.string().regex(/^[a-z0-9]{20}$/u)
export const schemaName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/u)
export const isoTime = z.string().datetime({ offset: true })
export const functionSlug = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u)
const migrationVersion = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u)

// Read tools allowed on every Supabase binding, including legacy read-only bindings.
// Tools that return API keys, signing keys, pgsodium root keys, Auth provider secrets,
// or project secret values remain excluded.
export const SUPABASE_READ_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  SUPABASE_LIST_ALL_ORGANIZATIONS: z.object({}).strict(),
  SUPABASE_LIST_ALL_PROJECTS: z.object({}).strict(),
  SUPABASE_GET_PROJECT: z.object({ ref: supabaseRef }).strict(),
  SUPABASE_GETS_PROJECT_S_SERVICE_HEALTH_STATUS: z
    .object({ ref: supabaseRef, services: z.array(z.string().max(32)).max(16).optional() })
    .strict(),
  SUPABASE_LIST_TABLES: z
    .object({
      project_ref: supabaseRef,
      schemas: z.array(schemaName).max(32).optional(),
      include_views: z.boolean().optional(),
      include_metadata: z.boolean().optional(),
      include_system_schemas: z.boolean().optional(),
    })
    .strict(),
  SUPABASE_GET_TABLE_SCHEMAS: z
    .object({
      project_ref: supabaseRef,
      table_names: z.array(z.string().max(128)).min(1).max(50),
      include_indexes: z.boolean().optional(),
      include_relationships: z.boolean().optional(),
      exclude_null_values: z.boolean().optional(),
    })
    .strict(),
  SUPABASE_RUN_READ_ONLY_QUERY: z
    .object({
      ref: supabaseRef,
      query: z.string().min(1).max(20_000),
      parameters: z.array(z.unknown()).max(100).optional(),
    })
    .strict(),
  SUPABASE_GET_PROJECT_LOGS: z
    .object({
      ref: supabaseRef,
      sql: z.string().max(10_000).optional(),
      iso_timestamp_start: isoTime.optional(),
      iso_timestamp_end: isoTime.optional(),
    })
    .strict(),
  SUPABASE_LIST_FUNCTIONS: z.object({ ref: supabaseRef }).strict(),
  SUPABASE_GET_FUNCTION: z.object({ ref: supabaseRef, function_slug: functionSlug }).strict(),
  SUPABASE_GET_FUNCTION_BODY: z.object({ ref: supabaseRef, function_slug: functionSlug }).strict(),
  SUPABASE_LIST_MIGRATION_HISTORY: z.object({ ref: supabaseRef }).strict(),
  SUPABASE_GET_MIGRATION: z.object({ ref: supabaseRef, version: migrationVersion }).strict(),
  SUPABASE_LIST_BUCKETS: z.object({ ref: supabaseRef }).strict(),
  SUPABASE_GET_STORAGE_CONFIG: z.object({ ref: supabaseRef }).strict(),
  SUPABASE_GET_PROJECT_POSTGREST_CONFIG: z.object({ ref: supabaseRef }).strict(),
  SUPABASE_GENERATE_TYPESCRIPT_TYPES: z
    .object({
      ref: supabaseRef,
      included_schemas: z
        .string()
        .min(1)
        .max(256)
        .refine((value) => value.split(',').every((part) => schemaName.safeParse(part).success))
        .optional(),
    })
    .strict(),
  SUPABASE_LIST_BRANCHES: z
    .object({
      ref: supabaseRef,
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(10_000).optional(),
    })
    .strict(),
  SUPABASE_GET_SECURITY_ADVISORS: z
    .object({ ref: supabaseRef, lint_type: z.string().max(64).optional() })
    .strict(),
  SUPABASE_GET_PERFORMANCE_ADVISORS: z.object({ ref: supabaseRef }).strict(),
}

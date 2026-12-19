import { z } from 'zod'

import { functionSlug, supabaseRef } from './supabase-read-tools'

const bucketId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/u)
const objectPath = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => !v.startsWith('/') && !v.includes('..'))
const relativeFilePath = z
  .string()
  .min(1)
  .max(256)
  .refine((v) => !v.startsWith('/') && !v.includes('..'))
const secretName = z
  .string()
  .regex(/^[A-Za-z_]\w{0,127}$/u)
  .refine((v) => !v.startsWith('SUPABASE_'))
const safeUrl = z
  .string()
  .url()
  .max(2048)
  .refine((v) => v.startsWith('https://') || v.startsWith('http://'))
const mimeTypes = z.array(z.string().min(1).max(128)).max(50)
const storageSizeLimit = z.union([
  z.number().int().min(0).max(53_687_091_200),
  z.string().max(32),
  z.null(),
])

const safeAuthConfigFields = {
  site_url: safeUrl.optional(),
  uri_allow_list: z.string().max(4096).optional(),
  disable_signup: z.boolean().optional(),
  mailer_autoconfirm: z.boolean().optional(),
  jwt_exp: z.number().int().min(60).max(604_800).optional(),
  mailer_otp_exp: z.number().int().min(60).max(86_400).optional(),
  mailer_otp_length: z.number().int().min(6).max(10).optional(),
  password_min_length: z.number().int().min(6).max(128).optional(),
  password_hibp_enabled: z.boolean().optional(),
  mfa_totp_enroll_enabled: z.boolean().optional(),
  mfa_totp_verify_enabled: z.boolean().optional(),
  external_email_enabled: z.boolean().optional(),
  external_phone_enabled: z.boolean().optional(),
  external_github_enabled: z.boolean().optional(),
  external_google_enabled: z.boolean().optional(),
  external_apple_enabled: z.boolean().optional(),
  external_azure_enabled: z.boolean().optional(),
  refresh_token_rotation_enabled: z.boolean().optional(),
  security_refresh_token_reuse_interval: z.number().int().min(0).max(3600).optional(),
  sessions_single_per_user: z.boolean().optional(),
  sessions_timebox: z.number().int().min(0).max(31_536_000).optional(),
  sessions_inactivity_timeout: z.number().int().min(0).max(31_536_000).optional(),
}

export const SUPABASE_SAFE_AUTH_CONFIG_KEYS = new Set(Object.keys(safeAuthConfigFields))

// Curated write tools gated behind per-binding write consent (`writeEnabled: true`).
// Project/organization creation or deletion, API/signing/pgsodium keys, database password
// rotation, bucket deletion/emptying, PITR restore, billing addons, JIT/login roles,
// SSO/OAuth providers, network restrictions and database webhooks stay excluded.
export const SUPABASE_WRITE_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  SUPABASE_BETA_RUN_SQL_QUERY: z
    .object({
      ref: supabaseRef,
      query: z.string().min(1).max(100_000),
      read_only: z.boolean().optional(),
    })
    .strict(),
  SUPABASE_APPLY_A_MIGRATION: z
    .object({
      ref: supabaseRef,
      query: z.string().min(1).max(200_000),
      name: z.string().trim().min(1).max(128).optional(),
      rollback: z.string().max(200_000).optional(),
      idempotency_key: z.string().min(1).max(128).optional(),
    })
    .strict(),
  SUPABASE_CREATE_FUNCTION: z
    .object({
      ref: supabaseRef,
      body: z.string().min(1).max(500_000),
      name: z.string().trim().min(1).max(128),
      slug: functionSlug,
      import_map: z.boolean().optional(),
      verify_jwt: z.boolean().optional(),
      entrypoint_path: relativeFilePath.optional(),
      import_map_path: relativeFilePath.optional(),
    })
    .strict(),
  // Inline source only: external `file_url` fetching is intentionally omitted.
  SUPABASE_DEPLOY_FUNCTION: z
    .object({
      ref: supabaseRef,
      slug: functionSlug.optional(),
      file_content: z.string().min(1).max(500_000),
      bundleOnly: z.boolean().optional(),
    })
    .strict(),
  SUPABASE_UPDATE_A_FUNCTION: z
    .object({
      ref: supabaseRef,
      function_slug: functionSlug,
      body: z.string().min(1).max(500_000).optional(),
      name: z.string().trim().min(1).max(128).optional(),
      slug: functionSlug.optional(),
      import_map: z.boolean().optional(),
      verify_jwt: z.boolean().optional(),
      entrypoint_path: relativeFilePath.optional(),
      import_map_path: relativeFilePath.optional(),
    })
    .strict(),
  SUPABASE_DELETE_FUNCTION: z.object({ ref: supabaseRef, function_slug: functionSlug }).strict(),
  SUPABASE_CREATE_BULK_SECRETS: z
    .object({
      ref: supabaseRef,
      secrets: z
        .array(z.object({ name: secretName, value: z.string().max(16_384) }).strict())
        .min(1)
        .max(50),
    })
    .strict(),
  SUPABASE_DELETE_SECRETS: z
    .object({
      ref: supabaseRef,
      secret_names: z.array(secretName).min(1).max(50),
    })
    .strict(),
  SUPABASE_CREATE_STORAGE_BUCKET: z
    .object({
      project_ref: supabaseRef,
      body: z
        .object({
          name: bucketId,
          id: bucketId.optional(),
          public: z.boolean().optional(),
          file_size_limit: storageSizeLimit.optional(),
          allowed_mime_types: mimeTypes.nullable().optional(),
        })
        .strict(),
    })
    .strict(),
  SUPABASE_UPDATE_STORAGE_BUCKET: z
    .object({
      project_ref: supabaseRef,
      bucket_id: bucketId,
      body: z
        .object({
          public: z.boolean().optional(),
          file_size_limit: storageSizeLimit.optional(),
          allowed_mime_types: mimeTypes.nullable().optional(),
        })
        .strict(),
    })
    .strict(),
  // Storage data-plane object listing uses a privileged project key, so it stays gated on writeEnabled.
  SUPABASE_LIST_STORAGE_OBJECTS: z
    .object({
      project_ref: supabaseRef,
      bucket_name: bucketId,
      body: z
        .object({
          prefix: z.string().max(1024).optional(),
          limit: z.number().int().min(1).max(1000).optional(),
          offset: z.number().int().min(0).max(100_000).optional(),
          search: z.string().max(256).optional(),
          sortBy: z
            .object({
              column: z.enum(['name', 'updated_at', 'created_at', 'last_accessed_at']),
              order: z.enum(['asc', 'desc']).optional(),
            })
            .strict()
            .optional(),
        })
        .strict(),
    })
    .strict(),
  SUPABASE_DELETE_STORAGE_OBJECT: z
    .object({
      project_ref: supabaseRef,
      bucket_name: bucketId,
      object_path: objectPath,
      version_id: z.string().max(128).optional(),
    })
    .strict(),
  SUPABASE_UPDATE_STORAGE_CONFIG: z
    .object({
      ref: supabaseRef,
      body: z
        .object({
          fileSizeLimit: z.number().int().min(0).max(53_687_091_200).optional(),
          features: z
            .object({
              imageTransformation: z.object({ enabled: z.boolean() }).strict().optional(),
              s3Protocol: z.object({ enabled: z.boolean() }).strict().optional(),
            })
            .strict()
            .optional(),
        })
        .strict(),
    })
    .strict(),
  SUPABASE_UPDATE_PROJECT: z
    .object({ ref: supabaseRef, name: z.string().trim().min(1).max(256) })
    .strict(),
  SUPABASE_UPDATE_PROJECT_POSTGREST_CONFIG: z
    .object({
      ref: supabaseRef,
      db_pool: z.number().int().min(1).max(10_000).nullable().optional(),
      max_rows: z.number().int().min(1).max(1_000_000).optional(),
      db_schema: z.string().max(1024).optional(),
      db_extra_search_path: z.string().max(1024).optional(),
    })
    .strict(),
  SUPABASE_UPDATE_PROJECT_AUTH_CONFIG: z
    .object({ ref: supabaseRef, ...safeAuthConfigFields })
    .strict(),
}

function pickSafeAuthFields(record: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(record)) {
    if (SUPABASE_SAFE_AUTH_CONFIG_KEYS.has(key)) safe[key] = value
  }

  return safe
}

/**
 * Scrubs responses from tools whose upstream schema can include secret values
 * (Auth provider secrets / SMTP passwords on PATCH auth config, or echoed secret payloads).
 */
export function sanitizeSupabaseToolData(tool: string, data: unknown): unknown {
  if (tool === 'SUPABASE_CREATE_BULK_SECRETS' || tool === 'SUPABASE_DELETE_SECRETS')
    return { updated: true }

  if (tool !== 'SUPABASE_UPDATE_PROJECT_AUTH_CONFIG') return data

  if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
  const record = data as Record<string, unknown>
  const nested = record.details

  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return { details: pickSafeAuthFields(nested as Record<string, unknown>) }
  }

  return pickSafeAuthFields(record)
}

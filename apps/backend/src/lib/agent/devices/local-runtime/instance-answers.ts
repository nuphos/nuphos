// What a computer answers a request about its agents with (instances.ts); never a secret.
import { z } from 'zod'

import { agentInstanceSchema } from './protocol'

/** The Claude Code tokens a computer found among the items shared with it; never a value. */
const vaultTokensSchema = z.object({
  /** Whose vaults the computer is in. */
  vaults: z.array(z.string().max(64)).max(100),
  tokens: z
    .array(
      z.object({
        owner: z.string().max(64),
        ownerName: z.string().max(200),
        item: z.string().max(128),
      }),
    )
    .max(200),
  /** The one the agent asked about signs in with now, if any. */
  current: z
    .object({ owner: z.string().max(64), item: z.string().max(128) })
    .nullable()
    .optional(),
})

export type VaultTokens = z.infer<typeof vaultTokensSchema>

/** Every item shared with a computer, by owner (id and name) and item name; never a value. */
const vaultSharedSchema = z.object({
  vaults: z.array(z.string().max(64)).max(100),
  items: z
    .array(
      z.object({
        userId: z.string().max(64),
        name: z.string().max(200),
        item: z.string().max(128),
      }),
    )
    .max(1000),
})

export type VaultShared = z.infer<typeof vaultSharedSchema>

/** A saved custom provider: its key stays on the computer, which says only whether it has one. */
const customProviderSchema = z.object({
  type: z.literal('azure').optional(),
  baseUrl: z.string().max(4096),
  models: z.array(z.string().max(200)).max(50),
  hasKey: z.boolean(),
})

export type CustomProviderView = z.infer<typeof customProviderSchema>

/** What one request from the computer to a provider found. */
const customProviderCheckSchema = z.discriminatedUnion('reached', [
  z.object({ host: z.string().max(4096), reached: z.literal(false) }),
  z.object({
    host: z.string().max(4096),
    reached: z.literal(true),
    ms: z.number().min(0),
    failure: z
      .object({ reason: z.enum(['key', 'api', 'redirect']), request: z.string().max(5000) })
      .optional(),
    models: z
      .object({ answered: z.number().int().min(0), total: z.number().int().min(0) })
      .optional(),
  }),
])

export type CustomProviderInput = {
  type?: 'azure'
  baseUrl: string
  models: string[]
  /** Left out, the computer keeps the one it has for that server. */
  apiKey?: string
}

/** Sealed on the sender's device for the computer, which alone opens it. */
export type SealedSettings = { sealed: string }

export type CustomProviderCheck = z.infer<typeof customProviderCheckSchema>

export const responseSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    instance: agentInstanceSchema.optional(),
    display: z.number().int().min(0).optional(),
    enabled: z.boolean().optional(),
    stopDocker: z.boolean().optional(),
    vault: vaultTokensSchema.optional(),
    shared: vaultSharedSchema.optional(),
    path: z.string().min(1).max(4096).optional(),
    customProvider: customProviderSchema.nullable().optional(),
    check: customProviderCheckSchema.optional(),
  }),
  z.object({
    ok: z.literal(false),
    error: z.string().max(500),
    code: z.string().max(100).optional(),
  }),
])

export type InstanceAnswer = Omit<Extract<z.infer<typeof responseSchema>, { ok: true }>, 'ok'>

/** The computer's refusals an app tells apart, and the status each answers with. */
export const REFUSALS: Partial<Record<string, 400 | 404 | 409>> = {
  custom_provider_invalid: 400,
  agent_not_found: 404,
  custom_provider_key_required: 409,
  custom_provider_not_saved: 409,
}

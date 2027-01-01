import { z } from 'zod'

import { PERSONAL_CREDENTIAL_PROVIDERS } from '@/models/personal-credentials'

/** The member's own credential, named as list_credentials names it: only its selection answers. */
export const PERSONAL_CREDENTIAL_REF = z
  .object({
    provider: z.literal('personal'),
    id: z.enum(PERSONAL_CREDENTIAL_PROVIDERS),
    another: z
      .literal(true)
      .optional()
      .describe(
        'Only to add one more account of a provider that is already connected, when the user wants another one.',
      ),
  })
  .strict()
  .refine(({ id, another }) => !another || id !== 'robinhood', {
    message: 'Robinhood takes one account.',
  })

/** A custom remote MCP server that uses per-user browser sign-in, named by its 24-hex id. */
export const CUSTOM_MCP_CREDENTIAL_REF = z
  .object({ provider: z.literal('mcp'), id: z.string().regex(/^[a-f0-9]{24}$/i) })
  .strict()

export const CREDENTIAL_REF = z.union([PERSONAL_CREDENTIAL_REF, CUSTOM_MCP_CREDENTIAL_REF])

export type PersonalCredentialRef = z.infer<typeof PERSONAL_CREDENTIAL_REF>
export type CustomMcpCredentialRef = z.infer<typeof CUSTOM_MCP_CREDENTIAL_REF>
export type CredentialRef = z.infer<typeof CREDENTIAL_REF>

export function isPersonalCredentialRef(value: unknown): value is PersonalCredentialRef {
  return PERSONAL_CREDENTIAL_REF.safeParse(value).success
}

export function isCredentialRef(value: unknown): value is CredentialRef {
  return CREDENTIAL_REF.safeParse(value).success
}

/**
 * Why an integration request names its target wrongly: `credentials` takes only
 * the member's own credential or a browser sign-in MCP server, and never
 * together with `providers`, which asks for any access of a kind.
 */
export function integrationTargetProblem(input: {
  providers?: unknown
  credentials?: unknown
}): string | null {
  if (input.credentials === undefined) return null
  if (!Array.isArray(input.credentials) || !input.credentials.every(isCredentialRef)) {
    return "`credentials` names only the member's own credential ({provider: 'personal', id}) or a custom remote MCP server that uses browser sign-in ({provider: 'mcp', id}); ask for team access with `providers`."
  }
  if (input.providers !== undefined) {
    return "Pass either `providers` (any access of that kind, a team binding included) or `credentials` (only the member's own), not both: ask one question per target."
  }

  return null
}

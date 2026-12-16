// No imports: the API schemas read this list without loading the database.
export const PERSONAL_CREDENTIAL_PROVIDERS = [
  'github',
  'linear',
  'gmail',
  'google-drive',
  'google-calendar',
  'google-sheets',
  'google-docs',
  'google-slides',
  'outlook',
  'outlook-calendar',
  'onedrive',
  'microsoft-teams',
  'robinhood',
] as const

export type PersonalCredentialProvider = (typeof PERSONAL_CREDENTIAL_PROVIDERS)[number]

/** Personal credentials that require explicit per-conversation opt-in (never covered by "All"). */
export const EXPLICIT_OPT_IN_PERSONAL_PROVIDERS = ['robinhood'] as const

export type ExplicitOptInPersonalProvider = (typeof EXPLICIT_OPT_IN_PERSONAL_PROVIDERS)[number]

export function isExplicitOptInPersonalProvider(
  provider: string,
): provider is ExplicitOptInPersonalProvider {
  return (EXPLICIT_OPT_IN_PERSONAL_PROVIDERS as readonly string[]).includes(provider)
}

/** Built-in personal OAuth 2.1 MCP providers delivered through the backend personal MCP proxy. */
export const PERSONAL_MCP_PROVIDERS = ['robinhood'] as const

export type PersonalMcpProvider = (typeof PERSONAL_MCP_PROVIDERS)[number]

export function isPersonalMcpProvider(provider: string): provider is PersonalMcpProvider {
  return (PERSONAL_MCP_PROVIDERS as readonly string[]).includes(provider)
}

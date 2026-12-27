/** Google grants are per team and have no team binding to act as the member. */
export const GOOGLE_PROVIDERS = [
  'gmail',
  'google-drive',
  'google-calendar',
  'google-sheets',
  'google-docs',
  'google-slides',
] as const

/** Microsoft accounts are per team too, and connect only through Composio. */
export const MICROSOFT_PROVIDERS = [
  'outlook',
  'outlook-calendar',
  'onedrive',
  'microsoft-teams',
] as const

/** Every Personal Credential, as `personalCredentialIds` and a question's `credentials` name it. */
export const PERSONAL_CREDENTIAL_PROVIDERS = [
  'github',
  'linear',
  ...GOOGLE_PROVIDERS,
  ...MICROSOFT_PROVIDERS,
  'robinhood',
] as const

/** Personal credentials that require explicit per-conversation opt-in (never covered by "All"). */
export const EXPLICIT_OPT_IN_PERSONAL_PROVIDERS: readonly PersonalCredentialProvider[] = [
  'robinhood',
]

export const isExplicitOptInPersonal = (provider: PersonalCredentialProvider) =>
  EXPLICIT_OPT_IN_PERSONAL_PROVIDERS.includes(provider)

export type PersonalCredentialProvider = (typeof PERSONAL_CREDENTIAL_PROVIDERS)[number]

/** Providers with an own row of their own in the composer: GitHub and Linear are drawn with their team binding. */
export const TEAM_SCOPED_PROVIDERS: readonly PersonalCredentialProvider[] = [
  ...GOOGLE_PROVIDERS,
  ...MICROSOFT_PROVIDERS,
]

/** Providers drawn as standalone own-credential rows in the composer picker. */
export const OWN_ROW_PROVIDERS: readonly PersonalCredentialProvider[] = [
  ...TEAM_SCOPED_PROVIDERS,
  'robinhood',
]

export const isGoogle = (provider: PersonalCredentialProvider) =>
  (GOOGLE_PROVIDERS as readonly string[]).includes(provider)

/** Google and Microsoft accounts belong to the team they were connected through. */
export const isTeamScoped = (provider: PersonalCredentialProvider) =>
  TEAM_SCOPED_PROVIDERS.includes(provider)

export type PersonalCredential = {
  /** The connection's own id: a member can connect several accounts of one provider. */
  id: string
  provider: PersonalCredentialProvider
  login: string
  workspaceName: string | null
  /** Google and Microsoft accounts: the team they were connected through. */
  teamId?: string | null
  connectedAt: string
  /** `reconnect_required` once the provider refused a refresh. Older backends omit it. */
  status?: 'connected' | 'reconnect_required'
}

export const CUSTOM_MCP_DEEP_LINK_PROVIDER = 'custom-mcp' as const

export type PersonalCredentialDeepLinkProvider =
  PersonalCredentialProvider | typeof CUSTOM_MCP_DEEP_LINK_PROVIDER

/** Outcome of a nuphos://personal-credential deep link, claimed by the main process. */
export type PersonalCredentialDeepLinkPayload = {
  provider: PersonalCredentialDeepLinkProvider
  login?: string
  serverId?: string
  teamId?: string
  error?: string
  /** Why the claim failed, when the backend said so. */
  reason?: string
}

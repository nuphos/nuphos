import { db } from '@/lib/db'

import type { PersonalCredentialProvider } from './personal-credential-providers'
import type { EncryptedSecret } from '@/lib/byos/secrets/shared'
import type { OAuth21TokenAuthMethod } from '@/lib/personal-credentials/oauth21'
import type { Collection, ObjectId } from 'mongodb'

export {
  EXPLICIT_OPT_IN_PERSONAL_PROVIDERS,
  isExplicitOptInPersonalProvider,
  isPersonalMcpProvider,
  PERSONAL_CREDENTIAL_PROVIDERS,
  PERSONAL_MCP_PROVIDERS,
  type ExplicitOptInPersonalProvider,
  type PersonalCredentialProvider,
  type PersonalMcpProvider,
} from './personal-credential-providers'

/** Internal provider key for per-user OAuth 2.1 grants tied to a team custom MCP server. */
export const CUSTOM_MCP_PROVIDER = 'custom-mcp' as const

export type StoredPersonalCredentialProvider =
  PersonalCredentialProvider | typeof CUSTOM_MCP_PROVIDER

/** Discovered/registered OAuth 2.1 metadata stored alongside a personal MCP grant for refresh and revoke. */
export type PersonalOAuth21Metadata = {
  issuer?: string
  /** DCR-registered client ID (manual client ID / secret live on the server document). */
  clientId: string
  tokenEndpoint: string
  revocationEndpoint?: string
  registrationEndpoint?: string
  tokenEndpointAuthMethod?: OAuth21TokenAuthMethod
  resource?: string
  scopes?: string[]
}

/**
 * A member's own GitHub (user-to-server), Linear (actor=user), Google, Microsoft,
 * or OAuth 2.1 MCP grant. Never shared across teammates.
 */
export type PersonalCredential = {
  _id: ObjectId
  userId: string
  provider: StoredPersonalCredentialProvider
  providerUserId: string
  login: string
  /** Linear only: the organization this grant belongs to. */
  workspaceId?: string
  /** Linear: the organization's name. Gmail / Google Drive: the Nuphos team's name. */
  workspaceName?: string
  /** Team-scoped grants (Google, Microsoft, or custom-mcp): the team this grant belongs to. */
  teamId?: string
  /** Custom OAuth 2.1 MCP grant: the `team_mcp_servers` document ID and URL it was issued for. */
  customMcpServerId?: string
  customMcpServerUrl?: string
  /** OAuth 2.1 metadata used to refresh or revoke a personal MCP grant. */
  oauth?: PersonalOAuth21Metadata
  /**
   * Gmail / Google Drive through Composio: its connected account, which holds
   * the Google grant. Such a credential has no tokens of its own.
   */
  composioAccountId?: string
  /** New with each sign-in to an account the provider does not identify; see `accountKeyOf`. */
  signInId?: string
  encryptedAccessToken?: EncryptedSecret
  encryptedRefreshToken: EncryptedSecret | null
  accessTokenExpiresAt: Date | null
  /** Set when the provider refused the refresh token: only reconnecting replaces the grant. */
  reconnectRequiredAt?: Date
  /** Google: set while the member's disconnect waits for Google to confirm the revoke. */
  revokeStartedAt?: Date
  createdAt: Date
  updatedAt: Date
}

export const personalCredentials = (): Collection<PersonalCredential> =>
  db().collection<PersonalCredential>('personal_credentials')

export type PersonalCredentialPendingOAuth = {
  // The state token echoed back by the provider.
  _id: string
  userId: string
  provider: StoredPersonalCredentialProvider
  /** Team-scoped flows (Google, Microsoft, or custom-mcp). */
  teamId?: string
  /** Custom OAuth 2.1 MCP flow: target server ID and URL snapshot checked at callback time. */
  customMcpServerId?: string
  customMcpServerUrl?: string
  /** OAuth 2.1 metadata carried from start to callback exchange. */
  oauthPending?: PersonalOAuth21Metadata & { redirectUri: string }
  /** Composio: the connected account its Connect Link creates, known from the start. */
  composioAccountId?: string
  /** PKCE verifier, sealed with the provider's key. */
  encryptedCodeVerifier?: EncryptedSecret
  /** After the callback: the exchanged grant, waiting for its starter to claim it with the code. */
  staged?: Omit<PersonalCredential, '_id' | 'userId' | 'provider' | 'createdAt' | 'updatedAt'>
  codeHash?: string
  // Mongo TTL index removes expired pending records once expiresAt passes.
  expiresAt: Date
}

export const personalCredentialPendingOAuth = (): Collection<PersonalCredentialPendingOAuth> =>
  db().collection<PersonalCredentialPendingOAuth>('personal_credential_oauth_pending')

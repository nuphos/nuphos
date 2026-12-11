import { z } from 'zod'

import {
  agentCredentialAccessSchema,
  agentCredentialOptionsSchema,
  agentCredentialSelectionSchema,
} from './agent-schemas'
import { objectIdStringSchema } from './paths'

export const agentCredentialOptionsQuerySchema = z.object({
  teamId: objectIdStringSchema.optional(),
})

export const agentConversationCredentialsPathSchema = z.object({
  sessionId: z.string().min(1).describe('Agent conversation/session id.'),
})

export const agentConversationCredentialsBodySchema = agentCredentialOptionsQuerySchema.extend({
  credentialAccess: agentCredentialSelectionSchema,
})

export const agentConversationCredentialsResponseSchema = z.object({
  credentialAccess: agentCredentialAccessSchema,
  options: agentCredentialOptionsSchema,
})

export const agentSessionIdentitySchema = z.object({
  sessionId: z.string(),
  userId: objectIdStringSchema,
  subjectId: z.string(),
})

export const awsCredentialsSchema = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  sessionToken: z.string().min(1),
  expiresAt: z.string().datetime(),
})

export const gcpCredentialsSchema = z.object({
  accessToken: z.string().min(1),
  projectId: z.string().min(1),
  serviceAccountEmail: z.string().email(),
  expiresAt: z.string().datetime(),
})

export const cloudflareCredentialsSchema = z.object({
  accountId: z.string().min(1),
  accountName: z.string().nullable(),
  apiKey: z.string().min(1),
  authType: z.literal('api_token'),
})

export const tailscaleCredentialsSchema = z.object({
  clientId: objectIdStringSchema,
  label: z.string().min(1),
  oauthClientId: z.string().min(1).describe('Tailscale OAuth client ID used to mint this token.'),
  accessToken: z.string().min(1),
  tokenType: z.string().min(1),
  expiresAt: z.string().datetime(),
  scope: z.string().nullable(),
  tailnet: z
    .literal('-')
    .describe('Tailscale OAuth tokens use "-" to represent the current tailnet.'),
  authType: z.literal('oauth_access_token').optional(),
})

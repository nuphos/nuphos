import { z } from 'zod'

import { objectIdStringSchema } from './paths'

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

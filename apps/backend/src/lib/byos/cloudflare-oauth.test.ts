import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useModels } from '@/lib/test/doubles/models'

import {
  CloudflareOAuthError,
  getCloudflareOAuthAccessToken,
  invalidateCloudflareAccessToken,
  resolveCloudflareScopeParam,
} from './cloudflare-oauth'

import type { CloudflareAccountBinding, EncryptedEnvelope } from '@/models'

describe('resolveCloudflareScopeParam', () => {
  test('drops metadata_read scopes Cloudflare does not offer OAuth clients', () => {
    expect(
      resolveCloudflareScopeParam([
        'd1.metadata_read',
        'd1.read',
        'workers-r2.metadata_read',
        'workers-scripts.metadata_read',
        'workers_ai.metadata_read',
      ]),
    ).toBe('d1.read workers-scripts.metadata_read offline_access analytics.read')
  })

  test('always requests analytics.read for zone analytics', () => {
    expect(resolveCloudflareScopeParam(['zone.read']).split(' ')).toContain('analytics.read')
    expect(resolveCloudflareScopeParam().split(' ')).toContain('analytics.read')
  })
})

const TEAM_ID = new ObjectId('64b5f1c2e4b0a1d2c3e4f5a6')
const BINDING_ID = new ObjectId('6a7ec8a37dd630cea5e4002c')

const envelope = (ciphertext: string): EncryptedEnvelope => ({
  v: 1,
  alg: 'A256GCM',
  keyId: 'test',
  iv: 'iv',
  authTag: 'tag',
  ciphertext,
})

useByosSecrets({
  decryptCloudflareApiKey: (env) => env.ciphertext,
  encryptCloudflareApiKey: (plain) => envelope(plain),
})

let writes: unknown[] = []

useModels({
  teamByosBindings: () => ({
    updateOne: async (_filter: unknown, update: unknown) => {
      writes.push(update)

      return { matchedCount: 1, modifiedCount: 1 }
    },
  }),
})

const expiredBinding = (): CloudflareAccountBinding => ({
  id: BINDING_ID,
  accountId: 'a'.repeat(32),
  accountName: 'Example',
  authType: 'oauth',
  oauth: {
    clientId: 'client',
    scope: 'zone.read offline_access',
    encryptedAccessToken: envelope('stale-access'),
    encryptedRefreshToken: envelope('refresh-1'),
    accessTokenExpiresAt: new Date(Date.now() - 60_000),
  },
  createdAt: new Date(0),
})

let tokenReply: { status: number; body: unknown } | null = null
const realFetch = globalThis.fetch
const realClient = { ...config.byos.cloudflare.oauth }

describe('getCloudflareOAuthAccessToken', () => {
  beforeAll(() => {
    config.byos.cloudflare.oauth.clientId = 'client'
    config.byos.cloudflare.oauth.clientSecret = 'secret'
  })

  afterAll(() => {
    config.byos.cloudflare.oauth.clientId = realClient.clientId
    config.byos.cloudflare.oauth.clientSecret = realClient.clientSecret
  })

  beforeEach(() => {
    invalidateCloudflareAccessToken(TEAM_ID, BINDING_ID)
    writes = []
    tokenReply = null
    globalThis.fetch = (async () => {
      if (!tokenReply) throw new Error('unexpected Cloudflare token request')

      return new Response(JSON.stringify(tokenReply.body), { status: tokenReply.status })
    }) as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  test('asks for a reconnect when Cloudflare rejects the refresh token', async () => {
    tokenReply = {
      status: 400,
      body: { error: 'invalid_grant', error_description: 'The refresh token has expired.' },
    }

    const error = await getCloudflareOAuthAccessToken(TEAM_ID, expiredBinding()).catch(
      (e: unknown) => e,
    )

    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ status: 409, code: 'cloudflare_reconnect_required' })
    expect(writes).toHaveLength(0)
  })

  test('keeps other token endpoint failures as server errors', async () => {
    tokenReply = { status: 500, body: { error: 'server_error' } }

    const error = await getCloudflareOAuthAccessToken(TEAM_ID, expiredBinding()).catch(
      (e: unknown) => e,
    )

    expect(error).toBeInstanceOf(CloudflareOAuthError)
  })
})

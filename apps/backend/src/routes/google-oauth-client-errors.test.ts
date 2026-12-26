import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { teamGoogleClient } from '@/lib/personal-credentials/google'
import { useModels } from '@/lib/test/doubles/models'

import { googleOAuthClientRoutes } from './google-oauth-client'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

const TEAM = new ObjectId().toHexString()
const KEY = '11'.repeat(32)
const OTHER_KEY = '22'.repeat(32)
const ORIGINAL_KEY = process.env.LINEAR_TOKEN_ENCRYPTION_KEY
const ORIGINAL_PREV = process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS

let doc: Record<string, unknown> | null = null

useModels({
  teamByosBindings: () =>
    ({
      findOne: () => Promise.resolve(doc),
      updateOne: (_filter: unknown, update: { $set: Record<string, unknown> }) => {
        const matchedCount = doc ? 1 : 0

        doc = { ...doc, ...update.$set }

        return Promise.resolve({ matchedCount, upsertedCount: 1 - matchedCount })
      },
    }) as never,
})

const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('userId', 'admin-1')
  c.set('teamId', TEAM as VerifiedTeamId)
  c.set('teamRole', 'ADMINISTRATOR' as never)
  await next()
})
app.route('/', googleOAuthClientRoutes)

const CLIENT = { clientId: 'team.apps.googleusercontent.com', clientSecret: 'GOCSPX-secret' }

function putClient() {
  return app.request('/', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(CLIENT),
  })
}

beforeEach(() => {
  doc = null
})

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY
  else process.env.LINEAR_TOKEN_ENCRYPTION_KEY = ORIGINAL_KEY

  if (ORIGINAL_PREV === undefined) delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS
  else process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS = ORIGINAL_PREV
})

describe('team Google OAuth client sealer errors (unmocked)', () => {
  test('PUT reports Google OAuth client secret rather than Linear credentials when key is missing', async () => {
    delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY
    delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS

    const res = await putClient()
    const body = (await res.json()) as { error: { code: string; message: string } }

    expect(res.status).toBe(503)
    expect(body.error.code).toBe('credential_key_unavailable')
    expect(body.error.message).toContain('Google OAuth client secret')
    expect(body.error.message).toContain('LINEAR_TOKEN_ENCRYPTION_KEY')
    expect(body.error.message).not.toContain('Linear credentials')
  })

  test('teamGoogleClient reports Google OAuth client secret and Team settings on key mismatch', async () => {
    process.env.LINEAR_TOKEN_ENCRYPTION_KEY = KEY
    delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY_PREVIOUS

    const saved = await putClient()

    expect(saved.status).toBe(200)

    process.env.LINEAR_TOKEN_ENCRYPTION_KEY = OTHER_KEY

    let thrown: unknown

    try {
      await teamGoogleClient(TEAM)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toMatchObject({
      status: 422,
      code: 'credential_key_mismatch',
    })
    const message = (thrown as Error).message

    expect(message).toContain('Google OAuth client secret')
    expect(message).toContain('Re-enter the Google OAuth client in Team settings.')
    expect(message).not.toContain('Linear credentials')
  })
})

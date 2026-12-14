import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { publicView as grafanaInstanceView } from '@/routes/grafana-instances'
import { sonarqubePublicView } from '@/routes/sonarqube-integrations'

import type { Context } from 'hono'

// Run with: cd apps/backend && bun test src/routes/connector-url-views.test.ts

const SAVED = 'https://user:pass@metrics.example.com/base?token=t#k'

/** What each view shows as its URL to a conversation, or to the app. */
async function urls(conversation: boolean) {
  const app = new Hono()

  app.get('/', (c: Context) => {
    if (conversation)
      c.set('conversationAgent' as never, { userId: 'admin-1', sessionId: 'conv-1' } as never)

    return c.json({
      grafana: grafanaInstanceView(
        { id: new ObjectId(), name: 'Grafana', grafanaUrl: SAVED, createdAt: new Date(0) },
        c,
      ).grafanaUrl,
      sonarqube: sonarqubePublicView(
        {
          id: new ObjectId(),
          label: 'SonarQube',
          baseUrl: SAVED,
          encryptedToken: {} as never,
          version: null,
          createdAt: new Date(0),
        },
        c,
      ).baseUrl,
    })
  })

  return (await (await app.request('/')).json()) as Record<string, string>
}

describe('connector views with a URL', () => {
  test('an agent conversation reads it without user info, query or fragment', async () => {
    expect(await urls(true)).toEqual({
      grafana: 'https://metrics.example.com/base',
      sonarqube: 'https://metrics.example.com/base',
    })
  })

  test('the app reads it as saved', async () => {
    expect(await urls(false)).toEqual({ grafana: SAVED, sonarqube: SAVED })
  })
})

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import { openTrailer } from '@/lib/agent/session-trailer'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useAgentsIdentity } from '@/lib/test/doubles/agents-identity'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'
import { githubInstallationsRoutes } from '@/routes/github-installations'
import {
  dispatchConversationTeamApi,
  requireUserOrConversationAuth,
} from '@/routes/teams/conversation-auth'

const setup = join(import.meta.dir, 'skills/github/scripts/setup-credentials.sh')
const TEAM = '69e989027ab63e8d6a0ffcb6'
const USER = '64b000000000000000000001'
const SESSION = '11111111-2222-3333-4444-555555555555'
const INSTALLATION = '166381069'
const WEBHOOK_SECRET = 'test-github-webhook-secret'
const GITHUB_TOKEN = 'ghs_fixture_installation_token_do_not_leak'

useTokenRevocation({ isTokenRevoked: () => Promise.resolve(false), inheritRevocation: () => Promise.resolve(false) })
useAgentsIdentity({
  verifyAgentForActor: (userId, owner, sessionId) =>
    Promise.resolve({
      userId,
      sessionId,
      conversationOwnerUserId: owner,
    }),
})
const setAccess = useAgentSessionsShared({
  getAgentCredentialAccess: () => Promise.resolve({ githubInstallationIds: [INSTALLATION] }),
})

const originalWebhookSecret = config.byos.github.webhookSecret

beforeEach(() => {
  config.byos.github.webhookSecret = WEBHOOK_SECRET
})

afterEach(() => {
  config.byos.github.webhookSecret = originalWebhookSecret
})

async function runSetup(options: {
  backendUrl: string
  token: string
  installation?: string
  repo?: string
  branch?: string
  extraArgs?: string[]
}) {
  const root = mkdtempSync(join(tmpdir(), 'github-session-trailer-'))
  const bin = join(root, 'bin')
  const creds = join(root, 'creds')

  mkdirSync(bin)
  mkdirSync(creds)
  writeFileSync(join(creds, 'NUPHOS_TOKEN'), options.token)
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "gh version 2.0.0"; fi
exit 0
`,
  )
  chmodSync(join(bin, 'gh'), 0o755)
  try {
    const child = Bun.spawn(
      [
        'bash',
        setup,
        TEAM,
        options.installation ?? INSTALLATION,
        '--for-commit',
        '--repo',
        options.repo ?? 'acme/app',
        '--branch',
        options.branch ?? 'fix/trailer+1',
        ...(options.extraArgs ?? []),
      ],
      {
        env: {
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          HOME: root,
          GH_CONFIG_DIR: join(root, 'gh'),
          OPENAB_CREDENTIALS_DIR: creds,
          NUPHOS_BACKEND_URL: options.backendUrl,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])

    return { stdout, stderr, code }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function buildBackend(options?: {
  trailerOverride?: (req: Request) => Response
  onInstallationRequest?: () => void
}) {
  const app = new Hono()

  app.onError(errorHandler)
  app.use('/teams/:teamId/*', requireUserOrConversationAuth, dispatchConversationTeamApi)
  app.get(`/teams/${TEAM}/github-installations/${INSTALLATION}/token`, (c) => {
    return c.json({
      token: GITHUB_TOKEN,
      expiresAt: '2099-01-01T00:00:00Z',
      accountLogin: 'acme',
      actor: { kind: 'team' },
      commitCoAuthor: { name: 'Ada Lovelace', email: 'ada@example.com' },
    })
  })
  app.get(`/teams/${TEAM}/personal-credentials/github/token`, (c) =>
    c.json({
      token: GITHUB_TOKEN,
      expiresAt: '2099-01-01T00:00:00Z',
      accountLogin: 'ada',
      actor: { kind: 'personal', login: 'ada' },
      commitCoAuthor: { name: 'Ada Lovelace', email: 'ada@example.com' },
    }),
  )
  app.get(`/teams/${TEAM}/github-installations/${INSTALLATION}`, (c) => {
    options?.onInstallationRequest?.()

    return c.json({
      installationId: Number(INSTALLATION),
      accountLogin: 'acme',
      accountType: 'Organization',
      permissions: { contents: 'write' },
    })
  })
  if (options?.trailerOverride) {
    const override = options.trailerOverride

    app.get(`/teams/${TEAM}/github-installations/session-trailer`, (c) => override(c.req.raw))
  } else {
    app.route('/teams/:teamId/github-installations', githubInstallationsRoutes)
  }

  return Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch })
}

describe('github setup-credentials.sh session-trailer flow', () => {
  test('fetches a valid sealed Nuphos-Link trailer through conversation auth with a selected GitHub App', async () => {
    const server = buildBackend()

    try {
      const base = `http://127.0.0.1:${String(server.port)}`
      const token = await mintPreviewMcpToken({
        userId: USER,
        sessionId: SESSION,
        teamId: TEAM,
        apiOrigin: base,
      })
      const result = await runSetup({
        backendUrl: base,
        token,
        repo: 'acme/app',
        branch: 'fix/trailer+1#ok',
      })

      expect(result.code).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toContain('Co-authored-by: Ada Lovelace <ada@example.com>')
      expect(result.stdout).toMatch(/^Nuphos-Link: [\w-]+$/mu)
      expect(openTrailer(WEBHOOK_SECRET, result.stdout, 'acme/app', 'fix/trailer+1#ok')).toBe(
        SESSION,
      )
      expect(result.stdout).not.toContain(token)
      expect(result.stdout).not.toContain(GITHUB_TOKEN)
    } finally {
      await server.stop(true)
    }
  })

  test('also seals Nuphos-Link for a personal GitHub credential when no team installation is selected', async () => {
    setAccess({ getAgentCredentialAccess: () => Promise.resolve({ githubInstallationIds: [] }) })
    const server = buildBackend()

    try {
      const base = `http://127.0.0.1:${String(server.port)}`
      const token = await mintPreviewMcpToken({
        userId: USER,
        sessionId: SESSION,
        teamId: TEAM,
        apiOrigin: base,
      })
      const result = await runSetup({
        backendUrl: base,
        token,
        installation: 'personal',
        repo: 'acme/app',
        branch: 'feat/personal',
      })

      expect(result.code).toBe(0)
      expect(result.stderr).toBe('')
      expect(openTrailer(WEBHOOK_SECRET, result.stdout, 'acme/app', 'feat/personal')).toBe(SESSION)
    } finally {
      await server.stop(true)
    }
  })

  test('prints a readable error without JSONDecodeError or credential leakage on HTTP JSON failure', async () => {
    const server = buildBackend({
      trailerOverride: () =>
        Response.json(
          {
            error: {
              code: 'conversation_api_forbidden',
              message: 'Denied with Authorization: Bearer reflected-secret-value',
            },
          },
          { status: 403 },
        ),
    })

    try {
      const base = `http://127.0.0.1:${String(server.port)}`
      const token = await mintPreviewMcpToken({
        userId: USER,
        sessionId: SESSION,
        teamId: TEAM,
        apiOrigin: base,
      })
      const result = await runSetup({ backendUrl: base, token })

      expect(result.code).toBe(0)
      expect(result.stdout).toContain('Co-authored-by: Ada Lovelace <ada@example.com>')
      expect(result.stdout).not.toContain('Nuphos-Link:')
      expect(result.stderr).toContain('HTTP 403')
      expect(result.stderr).toContain('conversation_api_forbidden')
      expect(result.stderr).not.toContain('JSONDecodeError')
      expect(result.stderr).not.toContain('Traceback')
      expect(result.stderr).not.toContain(token)
      expect(result.stderr).not.toContain(GITHUB_TOKEN)
      expect(result.stderr).not.toContain('reflected-secret-value')
      expect(result.stderr).not.toContain('Authorization:')
    } finally {
      await server.stop(true)
    }
  })

  test('handles non-JSON HTTP errors and invalid 200 JSON without JSONDecodeError or raw body dumps', async () => {
    let mode: 'html502' | 'bad200' | 'null200' = 'html502'
    const server = buildBackend({
      trailerOverride: () => {
        if (mode === 'html502') {
          return new Response('<html>Bad Gateway secret-raw-body</html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
          })
        }
        if (mode === 'bad200') {
          return new Response('not-json', { status: 200 })
        }

        return Response.json({ trailer: null }, { status: 200 })
      },
    })

    try {
      const base = `http://127.0.0.1:${String(server.port)}`
      const token = await mintPreviewMcpToken({
        userId: USER,
        sessionId: SESSION,
        teamId: TEAM,
        apiOrigin: base,
      })

      const html502 = await runSetup({ backendUrl: base, token })

      expect(html502.code).toBe(0)
      expect(html502.stderr).toContain('HTTP 502')
      expect(html502.stderr).not.toContain('JSONDecodeError')
      expect(html502.stderr).not.toContain('secret-raw-body')
      expect(html502.stderr).not.toContain(token)

      mode = 'bad200'
      const bad200 = await runSetup({ backendUrl: base, token })

      expect(bad200.code).toBe(0)
      expect(bad200.stderr).toContain('HTTP 200')
      expect(bad200.stderr).toContain('invalid JSON')
      expect(bad200.stderr).not.toContain('JSONDecodeError')

      mode = 'null200'
      const null200 = await runSetup({ backendUrl: base, token })

      expect(null200.code).toBe(0)
      expect(null200.stderr).toBe('')
      expect(null200.stdout).not.toContain('Nuphos-Link:')
    } finally {
      await server.stop(true)
    }
  })

  test('reports transport failures cleanly when the trailer request cannot connect', async () => {
    const server = buildBackend({
      onInstallationRequest: () => {
        // Stop accepting new connections after the permissions check so the trailer call hits connection refused.
        void server.stop(false)
      },
    })
    const base = `http://127.0.0.1:${String(server.port)}`
    const token = await mintPreviewMcpToken({
      userId: USER,
      sessionId: SESSION,
      teamId: TEAM,
      apiOrigin: base,
    })

    try {
      const result = await runSetup({ backendUrl: base, token })

      expect(result.code).toBe(0)
      expect(result.stdout).toContain('Co-authored-by: Ada Lovelace <ada@example.com>')
      expect(result.stderr).toContain('curl exit')
      expect(result.stderr).not.toContain('JSONDecodeError')
      expect(result.stderr).not.toContain(token)
      expect(result.stderr).not.toContain(GITHUB_TOKEN)
    } finally {
      await server.stop(true)
    }
  })
})

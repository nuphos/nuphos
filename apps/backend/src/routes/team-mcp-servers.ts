import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { urlForReader } from '@/lib/byos/redact-url'
import { AppError } from '@/lib/errors'
import { checkMcpServerConnection } from '@/lib/mcp/connection-check'
import { canUseStaticHeaders } from '@/lib/mcp/server-headers'
import { mcpServerAuthType, ownMcpServerName, teamMcpServers } from '@/lib/mcp/team-servers'
import { parseObjectId } from '@/lib/objectid'
import {
  customMcpOAuthCallbackUrl,
  customMcpOAuthStatuses,
  disconnectCustomMcpOAuth,
  revokeAllGrantsForCustomMcpServer,
  startCustomMcpOAuth,
} from '@/lib/personal-credentials/custom-mcp-oauth'
import { zv } from '@/lib/validate'
import { requireTeamRole } from '@/middleware/auth'

import {
  createMcpServerSchema,
  mcpServerView,
  sealMcpHeaders,
  sealMcpOAuthConfig,
  updateMcpServerSchema,
} from './team-mcp-servers-schema'

import type { TeamMcpServer } from '@/lib/mcp/team-servers'
import type { CustomMcpOAuthStatus } from '@/lib/personal-credentials/custom-mcp-oauth'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { ConversationTeamAuthVariables } from '@/routes/teams/conversation-auth'

export const teamMcpServersRoutes = new Hono<{
  Variables: TeamAuthVariables & Pick<ConversationTeamAuthVariables, 'conversationAgent'>
}>()

const MAX_MCP_SERVERS = 20

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 11000
}

async function assertNameAvailable(
  teamId: string,
  name: string,
  excludeId?: ObjectId,
): Promise<void> {
  const existing = await teamMcpServers().find({ teamId }).toArray()
  const lower = name.toLowerCase()
  const taken = existing.some(
    (doc) => doc.name.toLowerCase() === lower && (!excludeId || !doc._id.equals(excludeId)),
  )

  if (taken) {
    throw new AppError(409, 'mcp_server_name_taken', 'An MCP server with this name already exists.')
  }
}

async function findServer(teamId: string, id: string): Promise<TeamMcpServer> {
  const server = await teamMcpServers().findOne({
    _id: parseObjectId(id, 'mcpServerId'),
    teamId,
  })

  if (!server) throw new AppError(404, 'mcp_server_not_found', 'MCP server not found.')

  return server
}

function resolvePatchHeaders(
  server: TeamMcpServer,
  headers: ReturnType<typeof updateMcpServerSchema.parse>['headers'],
  nextAuthType: 'headers' | 'oauth',
  resetHeaders: boolean,
) {
  if (nextAuthType === 'oauth') return []
  if (resetHeaders) return headers ? sealMcpHeaders([], headers) : []

  return headers ? sealMcpHeaders(server.headers, headers) : undefined
}

function buildServerPatch(
  server: TeamMcpServer,
  input: ReturnType<typeof updateMcpServerSchema.parse>,
) {
  const { headers, oauth, authType, ...rest } = input
  const prevAuthType = mcpServerAuthType(server)
  const nextAuthType = authType ?? prevAuthType
  const urlChanged = rest.url !== undefined && rest.url !== server.url
  const switchedToHeaders = prevAuthType === 'oauth' && nextAuthType === 'headers'
  const switchedToOAuth = prevAuthType === 'headers' && nextAuthType === 'oauth'
  const nextHeaders = resolvePatchHeaders(
    server,
    headers,
    nextAuthType,
    urlChanged || switchedToHeaders,
  )
  const nextOAuth =
    nextAuthType === 'oauth'
      ? sealMcpOAuthConfig(
          switchedToOAuth ? undefined : server.oauth,
          oauth,
          urlChanged || switchedToOAuth,
        )
      : undefined

  return {
    nextAuthType,
    shouldRevokeGrants:
      prevAuthType === 'oauth' &&
      (switchedToHeaders ||
        urlChanged ||
        (nextOAuth?.clientId ?? undefined) !== (server.oauth?.clientId ?? undefined)),
    update: {
      $set: {
        ...rest,
        authType: nextAuthType,
        ...(nextHeaders !== undefined ? { headers: nextHeaders } : {}),
        ...(nextOAuth !== undefined ? { oauth: nextOAuth } : {}),
        updatedAt: new Date(),
      },
      ...(switchedToHeaders ? { $unset: { oauth: '' as const } } : {}),
    },
  }
}

// The redirect URL a server with an allow list has to accept. Null without a public HTTPS backend URL.
teamMcpServersRoutes.get('/oauth-callback', (c) =>
  c.json({ redirectUri: customMcpOAuthCallbackUrl() }),
)

// Administrators see every server; members see only browser sign-in (OAuth) servers.
teamMcpServersRoutes.get('/', async (c) => {
  const isAdmin = c.get('teamRole') === 'ADMINISTRATOR'
  const teamId = c.get('teamId')
  const servers = (
    await teamMcpServers()
      .find(isAdmin ? { teamId } : { teamId, authType: 'oauth' })
      .sort({ createdAt: 1 })
      .toArray()
  ).filter((server) => isAdmin || mcpServerAuthType(server) === 'oauth')
  const oauthServers = servers
    .filter((server) => mcpServerAuthType(server) === 'oauth')
    .map((server) => ({ id: server._id.toHexString(), url: server.url }))
  const statuses = await customMcpOAuthStatuses(c.get('userId'), teamId, oauthServers)

  return c.json({
    mcpServers: servers.map((server) => ({
      ...mcpServerView(server, { isAdmin, oauthStatus: statuses.get(server._id.toHexString()) }),
      url: urlForReader(c, server.url),
    })),
  })
})

teamMcpServersRoutes.post(
  '/',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', createMcpServerSchema),
  async (c) => {
    const input = c.req.valid('json')
    const teamId = c.get('teamId')

    if ((await teamMcpServers().countDocuments({ teamId })) >= MAX_MCP_SERVERS) {
      throw new AppError(
        409,
        'mcp_server_limit',
        `A team can have up to ${String(MAX_MCP_SERVERS)} MCP servers.`,
      )
    }
    await assertNameAvailable(teamId, input.name)
    const now = new Date()
    const isOAuth = input.authType === 'oauth'
    const server: TeamMcpServer = {
      _id: new ObjectId(),
      teamId,
      name: input.name,
      url: input.url,
      authType: input.authType,
      headers: isOAuth ? [] : sealMcpHeaders([], input.headers),
      ...(isOAuth ? { oauth: sealMcpOAuthConfig(undefined, input.oauth, true) } : {}),
      createdBy: c.get('userId'),
      createdAt: now,
      updatedAt: now,
    }

    try {
      await teamMcpServers().insertOne(server)
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'mcp_server_name_taken',
          'An MCP server with this name already exists.',
        )
      }
      throw err
    }

    return c.json({ mcpServer: mcpServerView(server, { isAdmin: true }) }, 201)
  },
)

teamMcpServersRoutes.patch(
  '/:id',
  requireTeamRole('ADMINISTRATOR'),
  zv('json', updateMcpServerSchema),
  async (c) => {
    const input = c.req.valid('json')
    const server = await findServer(c.get('teamId'), c.req.param('id'))

    if (input.name !== undefined) {
      // The editor sends the name with every change, so one saved before the rule still passes.
      if (input.name !== server.name && ownMcpServerName(input.name))
        throw new AppError(400, 'mcp_server_name_reserved', 'This name is reserved')
      await assertNameAvailable(server.teamId, input.name, server._id)
    }
    const patch = buildServerPatch(server, input)
    let updated: TeamMcpServer | null

    try {
      updated = await teamMcpServers().findOneAndUpdate(
        { _id: server._id, teamId: server.teamId },
        patch.update,
        { returnDocument: 'after' },
      )
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'mcp_server_name_taken',
          'An MCP server with this name already exists.',
        )
      }
      throw err
    }
    if (patch.shouldRevokeGrants) {
      await revokeAllGrantsForCustomMcpServer(server.teamId, server._id.toHexString())
    }
    const finalServer = updated ?? server
    const statuses =
      patch.nextAuthType === 'oauth'
        ? await customMcpOAuthStatuses(c.get('userId'), server.teamId, [
            { id: server._id.toHexString(), url: finalServer.url },
          ])
        : new Map<string, CustomMcpOAuthStatus>()

    return c.json({
      mcpServer: mcpServerView(finalServer, {
        isAdmin: true,
        oauthStatus: statuses.get(server._id.toHexString()),
      }),
    })
  },
)

// Tries the saved static headers against the server. OAuth servers are checked by signing in.
teamMcpServersRoutes.post('/:id/test', requireTeamRole('ADMINISTRATOR'), async (c) => {
  const server = await findServer(c.get('teamId'), c.req.param('id'))

  if (mcpServerAuthType(server) === 'oauth') {
    throw new AppError(400, 'mcp_server_uses_sign_in', 'Sign in to check this MCP server.')
  }

  const allowed = await canUseStaticHeaders(c.get('teamId'), [c.get('userId')])

  return c.json(await checkMcpServerConnection(server, allowed))
})

teamMcpServersRoutes.delete('/:id', requireTeamRole('ADMINISTRATOR'), async (c) => {
  const server = await findServer(c.get('teamId'), c.req.param('id'))

  await teamMcpServers().deleteOne({ _id: server._id, teamId: server.teamId })
  if (mcpServerAuthType(server) === 'oauth') {
    await revokeAllGrantsForCustomMcpServer(server.teamId, server._id.toHexString())
  }

  return c.json({ ok: true })
})

teamMcpServersRoutes.post('/:id/oauth/start', async (c) => {
  if (c.get('conversationAgent')) {
    throw new AppError(403, 'forbidden', 'Only a signed-in member can start browser sign-in.')
  }

  return c.json(await startCustomMcpOAuth(c.get('userId'), c.get('teamId'), c.req.param('id')))
})

teamMcpServersRoutes.delete('/:id/oauth', async (c) => {
  if (c.get('conversationAgent')) {
    throw new AppError(403, 'forbidden', 'Only a signed-in member can disconnect browser sign-in.')
  }
  await disconnectCustomMcpOAuth(c.get('userId'), c.get('teamId'), c.req.param('id'))

  return c.body(null, 204)
})

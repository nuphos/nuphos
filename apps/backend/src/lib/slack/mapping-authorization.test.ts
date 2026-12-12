import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { AppError } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useSlackAgentBot } from '@/lib/test/doubles/slack-agent-bot'
import { useSlackApi } from '@/lib/test/doubles/slack-api'
import { useSlackInstallations } from '@/lib/test/doubles/slack-installations'

import type { ChannelMappingAuthorizationDependencies } from './mapping-authorization'

const teamId = new ObjectId().toHexString()
const ownerTeamId = new ObjectId().toHexString()

// Only the default wiring below reaches these; every other test passes its own
// dependencies. The caller typed in U-TYPED, a member of the channel, as their
// Slack account, while the workspace reports U-REAL for their email.
useSlackInstallations({
  getSlackBindingByWorkspaceId: async () =>
    ({ nuphosTeamId: new ObjectId(ownerTeamId), binding: {} }) as never,
  resolveInstalledWorkspaceBot: async () => ({ botToken: 'ws-token' }) as never,
})
useIdentity({
  getTeamMembership: async () => null,
  getNuphosUserById: async () => ({ id: 'user-1', email: ' Caller@Example.com ' }) as never,
})
useSlackAgentBot({
  getSlackUserMappingForNuphosUser: async () =>
    ({ slackUserId: 'U-TYPED', enabled: true, createdBy: 'user-1' }) as never,
})
let channelMembers = ['U-TYPED']
let lookedUpEmail: string | null = null

useSlackApi({
  slackApiGet: (async (_token: string, method: string, params: Record<string, unknown>) => {
    if (method === 'users.lookupByEmail') {
      lookedUpEmail = params.email as string

      return { ok: true, user: { id: 'U-REAL' } }
    }
    if (method === 'conversations.info') return { ok: true, channel: { id: 'C1', is_member: true } }
    if (method === 'conversations.members') return { ok: true, members: channelMembers }
    throw new Error(`unexpected Slack call ${method}`)
  }) as never,
})

const { assertChannelMappingCreationAllowed } = await import('./mapping-authorization')

const dependencies: ChannelMappingAuthorizationDependencies = {
  getInstallationTeamId: async () => ownerTeamId,
  resolveWorkspaceBot: async () => ({ botToken: 'ws-token' }),
  getMembership: async () => null,
  getVerifiedSlackUserId: async () => 'U-CALLER',
  assertBotInChannel: async () => ({ id: 'C1' }),
  isChannelMember: async () => true,
  legacyBotConfigured: () => false,
}

const input = {
  teamId,
  userId: 'user-1',
  slackWorkspaceId: 'T-HOST',
  slackChannelId: 'C1',
}

describe('channel mapping creation authorization', () => {
  test('allows mapping a channel of the workspace the team itself installed', async () => {
    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        getInstallationTeamId: async () => teamId,
        // Nothing channel-side should even be consulted.
        assertBotInChannel: async () => {
          throw new Error('unexpected')
        },
      }),
    ).resolves.toBeUndefined()
  })

  test('rejects a workspace with no installation unless the legacy bot era applies', async () => {
    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        getInstallationTeamId: async () => null,
      }),
    ).rejects.toMatchObject({ code: 'slack_workspace_not_installed' } satisfies Partial<AppError>)

    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        getInstallationTeamId: async () => null,
        legacyBotConfigured: () => true,
      }),
    ).resolves.toBeUndefined()
  })

  test('allows an administrator of the installing team to grant outward', async () => {
    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        getMembership: async (_userId, membershipTeamId) =>
          membershipTeamId === ownerTeamId ? { role: 'ADMINISTRATOR' } : null,
        assertBotInChannel: async () => {
          throw new Error('unexpected')
        },
      }),
    ).resolves.toBeUndefined()
  })

  test('allows a caller whose Slack account, as the workspace reports it, is in the channel', async () => {
    let membershipChecked: string | null = null
    let lookedUp: [string, string] | null = null

    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        getVerifiedSlackUserId: async (botToken, userId) => {
          lookedUp = [botToken, userId]

          return 'U-CALLER'
        },
        isChannelMember: async (_token, _channelId, slackUserId) => {
          membershipChecked = slackUserId

          return true
        },
      }),
    ).resolves.toBeUndefined()
    expect(membershipChecked as string | null).toBe('U-CALLER')
    // Asked of the installing workspace's own bot, for the caller.
    expect(lookedUp as [string, string] | null).toEqual(['ws-token', 'user-1'])
  })

  test('rejects cross-team mappings without channel-side proof', async () => {
    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        isChannelMember: async () => false,
      }),
    ).rejects.toMatchObject({
      code: 'slack_channel_membership_required',
    } satisfies Partial<AppError>)

    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        getVerifiedSlackUserId: async () => null,
      }),
    ).rejects.toMatchObject({
      code: 'slack_channel_membership_required',
    } satisfies Partial<AppError>)

    // The bot itself must be able to reach the channel to verify anything.
    await expect(
      assertChannelMappingCreationAllowed(input, {
        ...dependencies,
        assertBotInChannel: async () => {
          throw new AppError(400, 'slack_not_in_channel', 'Nuphos is not in that Slack channel')
        },
      }),
    ).rejects.toMatchObject({ code: 'slack_not_in_channel' } satisfies Partial<AppError>)
  })

  test('the Slack account comes from the workspace, never from a typed-in mapping', async () => {
    channelMembers = ['U-TYPED']
    await expect(assertChannelMappingCreationAllowed(input)).rejects.toMatchObject({
      code: 'slack_channel_membership_required',
    } satisfies Partial<AppError>)
    expect(lookedUpEmail as string | null).toBe('caller@example.com')

    channelMembers = ['U-TYPED', 'U-REAL']
    await expect(assertChannelMappingCreationAllowed(input)).resolves.toBeUndefined()
  })
})

import { config } from '@/config'
import { AppError } from '@/lib/errors'

import { getJoinedSlackChannel, isSlackChannelMember } from './destinations'
import { getSlackBindingByWorkspaceId, resolveInstalledWorkspaceBot } from './installations'
import { lookupSlackUserByEmail } from './self-mapping'

export type ChannelMappingAuthorizationDependencies = {
  getInstallationTeamId: (slackWorkspaceId: string) => Promise<string | null>
  resolveWorkspaceBot: (slackWorkspaceId: string) => Promise<{ botToken: string } | null>
  getMembership: (userId: string, teamId: string) => Promise<{ role?: string | null } | null>
  getVerifiedSlackUserId: (botToken: string, userId: string) => Promise<string | null>
  assertBotInChannel: (botToken: string, channelId: string) => Promise<unknown>
  isChannelMember: (botToken: string, channelId: string, slackUserId: string) => Promise<boolean>
  legacyBotConfigured: () => boolean
}

const defaultDependencies: ChannelMappingAuthorizationDependencies = {
  getInstallationTeamId: async (slackWorkspaceId) =>
    (await getSlackBindingByWorkspaceId(slackWorkspaceId))?.nuphosTeamId.toHexString() ?? null,
  resolveWorkspaceBot: resolveInstalledWorkspaceBot,
  getMembership: async (userId, teamId) => {
    const { getTeamMembership } = await import('@/lib/identity')

    return await getTeamMembership(userId, teamId)
  },
  getVerifiedSlackUserId: async (botToken, userId) => {
    const { getNuphosUserById } = await import('@/lib/identity')
    const email = (await getNuphosUserById(userId))?.email.trim().toLowerCase()

    return email ? await lookupSlackUserByEmail(botToken, email) : null
  },
  assertBotInChannel: getJoinedSlackChannel,
  isChannelMember: isSlackChannelMember,
  legacyBotConfigured: () => Boolean(config.slack.botToken),
}

/**
 * Two-sided consent for creating/updating a channel mapping. The caller is
 * already verified as an administrator of the TARGET team; this asserts
 * authority over the CHANNEL side. A mapping is the grant that routes the
 * channel's messages to the team AND lets the team post there with the
 * workspace's bot, so team-side admin rights alone must never be enough:
 *
 * - Workspace installed by the same team: nothing more to prove.
 * - Workspace installed by another team: the caller must be an administrator
 *   of the installing team, OR the Slack account the workspace reports for the
 *   caller's email (never a typed-in mapping) must be in that exact channel.
 * - Workspace not installed: rejected — except when only the legacy shared
 *   bot is configured, which predates per-workspace installations and keeps
 *   its historical (weaker) trust model.
 */
export async function assertChannelMappingCreationAllowed(
  input: {
    teamId: string
    userId: string
    slackWorkspaceId: string
    slackChannelId: string
  },
  dependencies: ChannelMappingAuthorizationDependencies = defaultDependencies,
): Promise<void> {
  const installationTeamId = await dependencies.getInstallationTeamId(input.slackWorkspaceId)

  if (!installationTeamId) {
    if (dependencies.legacyBotConfigured()) return
    throw new AppError(
      400,
      'slack_workspace_not_installed',
      'That Slack workspace has no Nuphos installation, so its channels cannot be linked',
    )
  }
  if (installationTeamId === input.teamId) return

  const ownerRole = (await dependencies.getMembership(input.userId, installationTeamId))?.role

  if (ownerRole === 'ADMINISTRATOR') return

  const bot = await dependencies.resolveWorkspaceBot(input.slackWorkspaceId)

  if (!bot) {
    throw new AppError(
      400,
      'slack_workspace_not_installed',
      'That Slack workspace has no Nuphos installation, so its channels cannot be linked',
    )
  }
  await dependencies.assertBotInChannel(bot.botToken, input.slackChannelId)
  const slackUserId = await dependencies.getVerifiedSlackUserId(bot.botToken, input.userId)

  if (
    !slackUserId ||
    !(await dependencies.isChannelMember(bot.botToken, input.slackChannelId, slackUserId))
  ) {
    throw new AppError(
      403,
      'slack_channel_membership_required',
      "Linking a channel served by another team's installation requires the Slack account with your Nuphos email to be a member of that channel, or being an administrator of the installing team",
    )
  }
}

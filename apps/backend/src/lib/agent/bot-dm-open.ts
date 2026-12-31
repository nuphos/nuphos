import { steerMembershipNotice } from './channel-membership-notice'
import { openBotDm } from './db/bot-dm'
import { addChannelAgent } from './db/bot-membership'

/**
 * The Bot DM of two Bots, opened if the pair has none, with both in it (#7440). `except` is
 * the agent making the call, which learns of the chat from its own tool's answer.
 */
export async function openBotDmOf(
  teamId: string,
  ownerId: string,
  pair: [string, string],
  title: string,
  except?: string,
) {
  const dm = await openBotDm(teamId, ownerId, pair, title)

  // One that already has both Bots in it has nothing new to tell them.
  if (dm.created)
    for (const id of pair) {
      const chat = await addChannelAgent(dm.sessionId, id, ownerId)

      if (chat && id !== except) await steerMembershipNotice(id, teamId, chat, true)
    }

  return dm.sessionId
}

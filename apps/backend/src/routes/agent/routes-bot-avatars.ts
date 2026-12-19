import { unavailableBotAvatars } from '@/lib/agent/bot-avatar-availability'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

// The built-in faces and backgrounds this team cannot pick right now, which the pickers
// hide. Empty unless the deployment sets NUPHOS_BOT_AVATAR_AVAILABILITY.
agent.get('/bot-avatars', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  return c.json({ unavailable: unavailableBotAvatars(teamId) })
})

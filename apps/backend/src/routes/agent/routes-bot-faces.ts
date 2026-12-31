import { pickableFaces } from '@/lib/agent/bot-faces'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

// The faces this team can see and pick, in catalog order, which the pickers list.
agent.get('/bot-faces', async (c) => {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  return c.json({ faces: await pickableFaces(teamId) })
})

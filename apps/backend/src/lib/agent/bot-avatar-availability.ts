import { config } from '@/config'

import type { BotAvatarAvailability } from '@/config/agent'

/**
 * The built-in faces and backgrounds a team cannot pick right now, by name. The
 * deployment's rules decide; anything without a rule is open to everyone.
 */
export function unavailableBotAvatars(
  teamId: string | null | undefined,
  now = new Date(),
  rules: BotAvatarAvailability = config.agent.botAvatarAvailability,
): string[] {
  return Object.entries(rules)
    .filter(
      ([, { teams, from, until }]) =>
        (teams !== undefined && !teams.includes(teamId ?? '')) ||
        (from !== undefined && now < new Date(from)) ||
        (until !== undefined && now >= new Date(until)),
    )
    .map(([name]) => name)
}

/** The first of these faces or backgrounds the team cannot pick right now, if any. */
export function unavailableBotAvatar(
  teamId: string | null | undefined,
  ...names: (string | null | undefined)[]
): string | undefined {
  const unavailable = unavailableBotAvatars(teamId)

  return names.find((name) => name && unavailable.includes(name)) ?? undefined
}

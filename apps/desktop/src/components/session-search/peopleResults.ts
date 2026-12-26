import type { TeamDirectoryBot, TeamDirectoryMember } from '../../api/bot-directory-types'

/** A row of ⌘K's People mode: a teammate, or one of their public Bots under them. */
export type PeopleResult =
  | { kind: 'person'; member: TeamDirectoryMember }
  | { kind: 'bot'; bot: TeamDirectoryBot; owner: TeamDirectoryMember }

const matches = (query: string, ...fields: string[]) =>
  fields.some((field) => field.toLocaleLowerCase().includes(query))

/**
 * The team directory as People mode lists it (#7475): each member followed by their
 * public Bots. A query keeps the members whose name or email matches, with all their
 * public Bots, and the members who own a matching public Bot, with only those, as the
 * backend's directory search does. A private Bot is never listed, not even its owner's.
 */
export function peopleResults(directory: TeamDirectoryMember[], query: string): PeopleResult[] {
  const wanted = query.trim().toLocaleLowerCase()

  return directory.flatMap((member) => {
    const bots = member.bots.filter((bot) => bot.public)
    const named = !wanted || matches(wanted, member.name, member.email)
    const shown = named ? bots : bots.filter((bot) => matches(wanted, bot.name))

    if (!named && shown.length === 0) return []

    return [
      { kind: 'person' as const, member },
      ...shown.map((bot) => ({ kind: 'bot' as const, bot, owner: member })),
    ]
  })
}

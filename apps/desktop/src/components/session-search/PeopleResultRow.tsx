import { t } from '../../i18n'
import { PersonFace } from '../agent/PersonFace'
import { Avatar } from '../Avatar'

import { SearchResultRow } from './SearchResultRow'

import type { PeopleResult } from './peopleResults'

/** A teammate, or one of their public Bots labeled with whose it is. */
export function PeopleResultRow({
  result,
  ...row
}: {
  result: PeopleResult
  id: string
  query: string
  selected: boolean
  onSelect: () => void
  onOpen: (beside: boolean) => void
}) {
  if (result.kind === 'bot') {
    const { bot, owner } = result

    return (
      <SearchResultRow
        {...row}
        title={bot.name}
        // Whose Bot it is, as the chat's people picker names a teammate's Bot.
        meta={owner.name || owner.email}
        avatar={
          <PersonFace
            person={{
              id: bot.sessionId,
              name: bot.name,
              email: owner.email,
              avatarURL: '',
              agent: { avatar: bot.avatar },
            }}
            size={24}
          />
        }
        action={t('Open')}
      />
    )
  }
  const person = result.member

  return (
    <SearchResultRow
      {...row}
      title={person.name || person.email}
      meta={person.email}
      avatar={
        <Avatar
          src={person.avatarURL}
          name={person.name || person.email}
          size={24}
          className="shrink-0 rounded-full"
        />
      }
      action={t('View Bots and tasks')}
    />
  )
}

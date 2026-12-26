import { t } from '../../i18n'

import type { Pickable } from './PersonFace'

/** Shown while a teammate's Bot is picked: its owner reads the chat without being a member (#8208). */
export function BotOwnerNote({
  picked,
  teammateBots,
}: {
  picked: Pickable[]
  teammateBots: Pickable[]
}) {
  const shown = picked.some((member) => teammateBots.some((bot) => bot.id === member.id))

  // A screen reader announces text put into a live region that was already there, so the empty
  // region stays mounted; `sr-only` keeps it out of the layout.
  return (
    <p
      role="status"
      aria-live="polite"
      className={shown ? 'px-1 text-[12px] text-tertiary' : 'sr-only'}
    >
      {shown && t('The Bot’s owner can view this chat.')}
    </p>
  )
}

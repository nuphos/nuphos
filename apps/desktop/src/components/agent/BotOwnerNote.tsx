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
  if (!picked.some((member) => teammateBots.some((bot) => bot.id === member.id))) return null

  return (
    <p className="px-1 text-[12px] text-tertiary">{t('The Bot’s owner can view this chat.')}</p>
  )
}

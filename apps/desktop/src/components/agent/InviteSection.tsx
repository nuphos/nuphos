import { Loader2 } from 'lucide-react'

import { t } from '../../i18n'
import { Button } from '../ui/button'

import { BotOwnerNote } from './BotOwnerNote'
import { TeammatePicker } from './TeammatePicker'

import type { Pickable } from './PersonFace'

function addLabel(count: number) {
  if (count === 0) return t('Add people')

  return count === 1 ? t('Add 1 person') : t('Add {n} people', { n: String(count) })
}

/** The picker and the button that adds whoever it picked. */
export function InviteSection({
  members,
  invitable,
  picked,
  teammateBots,
  onToggle,
  chat,
  pending,
  onInvite,
}: {
  members: Pickable[] | null
  invitable: Pickable[]
  picked: Pickable[]
  teammateBots: Pickable[]
  onToggle: (member: Pickable) => void
  chat: boolean
  pending: string | null
  onInvite: () => void
}) {
  // A teammate's Bot asks its own owner for approval, not whoever adds it.
  const ownBotPicked = picked.some(
    (member) => member.agent && !teammateBots.some((bot) => bot.id === member.id),
  )

  return (
    <>
      <TeammatePicker
        members={members}
        invitable={invitable}
        picked={picked}
        disabled={pending !== null}
        onToggle={onToggle}
      />
      <BotOwnerNote picked={picked} teammateBots={teammateBots} />
      <Button
        variant="neutral"
        size="sm"
        disabled={picked.length === 0 || pending !== null}
        onClick={onInvite}
      >
        {pending === 'invite' && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />}
        {pending === 'invite' ? t('Adding…') : addLabel(picked.length)}
      </Button>
      {/* A screen reader announces text put into a live region that was already there. */}
      {chat && (
        <div
          role="status"
          aria-live="polite"
          className={ownBotPicked ? 'px-1 text-[12px] leading-snug text-tertiary' : 'sr-only'}
        >
          {ownBotPicked &&
            t(
              'Adding your Bot lets everyone here talk to it. Anything that needs approval still waits for you in its own chat.',
            )}
        </div>
      )}
    </>
  )
}

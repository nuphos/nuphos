import { presenceLook } from './presenceReason'

import type { BotPresence } from '../../api/agent-types'

export function PresenceTag({ presence, note }: { presence: BotPresence; note?: string }) {
  const { color, label } = presenceLook(presence)

  return (
    <span className="flex items-center gap-1.5 px-1.5 text-[12px] text-tertiary" title={note}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${color}`} />
      {label}
    </span>
  )
}

import { useState } from 'react'

import { setBotDetailsOpen } from '../../lib/botDetailsPanel'

/** The Bot a group chat's post named, and how a post names one: its details open beside the chat. */
export function useNamedBot() {
  const [named, setNamed] = useState<string>()

  return [
    named,
    (bot: string) => {
      setNamed(bot)
      setBotDetailsOpen(bot, true)
    },
  ] as const
}

import { useState } from 'react'

import { setBotDetailsOpen } from '../../lib/botDetailsPanel'

/**
 * How a post names a Bot. In a Bot's own chat its panel is already mounted, so the details just
 * open; a group chat mounts the named Bot's, and each naming is a new value so naming the same Bot
 * again reopens it.
 */
export function useNamedBot(chatBot: string | undefined) {
  const [named, setNamed] = useState<{ bot: string }>()

  return [
    named,
    chatBot ? (bot: string) => setBotDetailsOpen(bot, true) : (bot: string) => setNamed({ bot }),
  ] as const
}

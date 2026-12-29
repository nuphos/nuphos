import { useQuery } from '@tanstack/react-query'

import { api } from '../../api'
import { isBotAvatarFile } from '../../lib/botAvatars'
import { queryKeys } from '../../lib/query/keys'

import type { BotTemplate } from '../../api/bot-import-types'
import type { BotAvatarFile } from '../../lib/botAvatars'

export { ipcErrorMessage } from '../../api/errors'

/** What a template card shows before a Bot is added, read from the nuphos/bot-templates catalog. */
export type BotTemplateCard = Omit<BotTemplate, 'avatar'> & { avatar: BotAvatarFile }

/** The catalog, featured templates first. A template whose avatar is no face file is left out. */
export function useBotTemplates() {
  return useQuery({
    queryKey: queryKeys.botTemplates(),
    queryFn: async () => {
      const templates = await api.agentListBotTemplates()

      return templates
        .filter((template): template is BotTemplateCard => isBotAvatarFile(template.avatar))
        .sort((a, b) => Number(b.featured) - Number(a.featured))
    },
    staleTime: 60_000,
    retry: 1,
  })
}

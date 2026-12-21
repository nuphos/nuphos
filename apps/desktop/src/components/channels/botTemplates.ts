import { useQuery } from '@tanstack/react-query'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { isBotAvatarFile } from '../../lib/botAvatars'
import { queryKeys } from '../../lib/query/keys'

import type { BotTemplate } from '../../api/bot-import-types'
import type { BotAvatarFile } from '../../lib/botAvatars'

/** What a template card shows before a Bot is added, read from the nuphos/bot-templates catalog. */
export type BotTemplateCard = Omit<BotTemplate, 'avatar'> & { avatar: BotAvatarFile }

// `ipcRenderer.invoke` rejections arrive as
// `Error invoking remote method 'agent:foo': Error: <message>`.
const IPC_WRAPPER = /^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/

/** The message a failed IPC call carried, without Electron's wrapper or the backend's
 *  structured error encoding (a failed apply or status call arrives encoded). */
export const ipcErrorMessage = (cause: unknown, fallback: string) => {
  const message =
    cause instanceof Error ? parseAtlasError(cause).message.replace(IPC_WRAPPER, '').trim() : ''

  return message || fallback
}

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

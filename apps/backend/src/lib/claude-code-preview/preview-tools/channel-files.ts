import { resolveChannelFiles } from '@/lib/agent/channel-attachments'

import { placeOnConversationRuntime } from '../session-execution-state'

import type { AgentConversation } from '@/lib/agent/db'
import type { readChannelMessages } from '@/lib/agent/db/channels'

const FILES_NOTE =
  'Files posted with a message are already on this runtime at the paths listed with it: open them with your own tools.'

/**
 * Puts the files posted with each message on this agent's runtime, as a
 * conversation's attachments are, and lists their local paths with it.
 */
export async function withFiles(
  channel: AgentConversation,
  self: AgentConversation,
  page: Awaited<ReturnType<typeof readChannelMessages>>,
) {
  if (!page.messages.some((message) => message.uploads)) return page
  const messages = await Promise.all(
    page.messages.map(async ({ uploads, ...message }) => {
      if (!uploads) return message
      try {
        const groups = await Promise.all(uploads.map((id) => resolveChannelFiles(channel, id)))
        const files = groups.flatMap((group) =>
          group.files.flatMap((file) =>
            file.downloadUrl && file.size != null
              ? [
                  {
                    name: file.fileName,
                    url: file.downloadUrl,
                    size: file.size,
                    ...(file.contentType ? { mimeType: file.contentType } : {}),
                  },
                ]
              : [],
          ),
        )
        const paths = await placeOnConversationRuntime(self, files, self.userId)

        return { ...message, files: files.map((file, i) => ({ name: file.name, path: paths[i] })) }
      } catch (error) {
        return { ...message, filesError: error instanceof Error ? error.message : String(error) }
      }
    }),
  )

  return { ...page, messages, note: page.note ? `${page.note} ${FILES_NOTE}` : FILES_NOTE }
}

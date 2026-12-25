import { useCallback } from 'react'

import {
  ATTACHMENT_HREF,
  linkAttachmentRefs,
  refCounts,
  uploadSources,
} from '../agent/panel/attachmentRefs'
import { AttachmentRefChip, AttachmentRefsProvider } from '../agent/panel/AttachmentRefViews'
import { parseMessageMetadata } from '../agent/panel/messageMetadata'

import { channelFiles } from './postFiles'

import type { AgentPersistedMessage } from '../../api'
import type { ReactNode } from 'react'

/** What a post's `[Image #N]` can point at. A person's own files only: an agent's references come later. */
export function usePostRefs(
  message: AgentPersistedMessage,
  text: string,
  fallback: (href: string, children: ReactNode) => ReactNode,
) {
  const fromAgent = parseMessageMetadata(message.metadata)?.sender.type === 'agent'
  const sources = fromAgent ? [] : uploadSources(channelFiles(message).uploads)
  // Stable, or the memoized response would rebuild its links on every render.
  const renderLink = useCallback(
    (href: string, children: ReactNode) =>
      href.startsWith(ATTACHMENT_HREF) ? (
        <AttachmentRefChip href={href} />
      ) : (
        fallback(href, children)
      ),
    [fallback],
  )

  return {
    renderLink,
    link: (markdown: string) => linkAttachmentRefs(markdown, refCounts(sources)),
    wrap: (post: ReactNode) => (
      <AttachmentRefsProvider sources={sources} text={text}>
        {post}
      </AttachmentRefsProvider>
    ),
  }
}

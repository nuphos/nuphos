import { Copy, CornerUpLeft } from 'lucide-react'

import { t } from '../../i18n'

import type { AgentMessageReply } from '../../api'
import type { ContextMenuItem } from '../ContextMenu'

const copy = (text: string) => void navigator.clipboard.writeText(text)

export type PostMenu = {
  selection: string
  text: string
  reply?: AgentMessageReply
  /** Set when the right-click landed on an image in the post. */
  copyImage?: () => void
}

/**
 * What the one Copy item copies, by what was right-clicked: the image under the pointer, else the
 * text selected in the post, else the whole post. Undefined when there is nothing to copy.
 */
function copyAction({ copyImage, selection, text }: PostMenu): (() => void) | undefined {
  if (copyImage) return copyImage
  if (selection) return () => copy(selection)
  if (text) return () => copy(text)
}

/** A single Copy item for what was right-clicked, then Reply; each only where it applies. */
export function postMenuItems(
  menu: PostMenu,
  onReply?: (reply: AgentMessageReply) => void,
): ContextMenuItem[] {
  const onCopy = copyAction(menu)
  const copying: ContextMenuItem[] = onCopy
    ? [{ key: 'copy', label: t('Copy'), icon: Copy, onSelect: onCopy }]
    : []
  const { reply } = menu
  const replying: ContextMenuItem[] =
    reply && onReply
      ? [{ key: 'reply', label: t('Reply'), icon: CornerUpLeft, onSelect: () => onReply(reply) }]
      : []

  return [
    ...copying,
    ...(copying.length > 0 && replying.length > 0
      ? [{ key: 'sep', separator: true as const }]
      : []),
    ...replying,
  ]
}

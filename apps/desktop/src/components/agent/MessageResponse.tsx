import clsx from 'clsx'
import { ExternalLink, Link2, PanelRight } from 'lucide-react'
import { isValidElement, memo, useContext, useMemo, useState } from 'react'
import { Streamdown } from 'streamdown'
import 'katex/dist/katex.min.css'
import 'streamdown/styles.css'

import { t } from '../../i18n'
import { linkClickMode } from '../../lib/linkClickMode'
import { isSynthesizedAutolink } from '../../lib/markdownAutolink'
import { markdownOnlyRehypePlugins, messageRehypePlugins } from '../../lib/messageRehypePlugins'
import { messageRemarkPlugins } from '../../lib/messageRemarkPlugins'
import { isMac } from '../../lib/platform'
import { ContextMenu } from '../ContextMenu'
import { INLINE_LINK } from '../ui/inline-link'

import { ChatLinkMenuContext, isChatMenuLink } from './chatLinkMenuContext'
import { standaloneLocalLink } from './localPreviewLink'
import { MarkdownTable } from './MarkdownTable'
import { basePlugins, visualizePlugins } from './messagePlugins'
import { MarkdownImage, ReplyImage } from './ReplyImage'

import type { ContextMenuItem } from '../ContextMenu'
import type { LinkRenderOptions } from './localPreviewLink'
import type { ComponentProps, MouseEvent, ReactNode } from 'react'

type StreamdownComponents = ComponentProps<typeof Streamdown>['components']

function extractText(node: ReactNode): string {
  if (node == null || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode } | undefined

    return extractText(props?.children)
  }

  return ''
}

export function ChatLink({
  link,
  onLinkClick,
  className = INLINE_LINK,
  title,
  'aria-label': ariaLabel,
  children,
}: {
  link: string | undefined
  onLinkClick?: (href: string, beside: boolean) => boolean
  className?: string
  title?: string
  'aria-label'?: string
  children: ReactNode
}) {
  const menuActions = useContext(ChatLinkMenuContext)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  // A surface that passes no handler opens links as the rest of the app does.
  const open = onLinkClick ?? menuActions?.open

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!link || !open) return
    // ⌘-click (Ctrl elsewhere) asks to open the link beside this pane; a
    // handler that declines leaves the browser default.
    const mode = linkClickMode(event, isMac)

    if (!mode) return
    if (open(link, mode === 'beside')) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const handleContextMenu = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!link || !menuActions || !isChatMenuLink(link)) return
    event.preventDefault()
    event.stopPropagation()
    setMenu({ x: event.clientX, y: event.clientY })
  }

  const items: ContextMenuItem[] =
    link && menuActions
      ? [
          {
            key: 'open-in-app',
            label: t('Open in Nuphos'),
            icon: PanelRight,
            onSelect: () => menuActions.openInApp(link),
          },
          {
            key: 'open-external',
            label: t('Open in external browser'),
            icon: ExternalLink,
            onSelect: () => menuActions.openExternal(link),
          },
          { key: 'sep', separator: true },
          {
            key: 'copy-link',
            label: t('Copy link'),
            icon: Link2,
            onSelect: () => menuActions.copyLink(link),
          },
        ]
      : []

  return (
    <>
      <a
        href={link}
        target="_blank"
        rel="noreferrer"
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        className={className}
        title={title}
        aria-label={ariaLabel}
      >
        {children}
      </a>
      {menu && items.length > 0 && (
        <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />
      )}
    </>
  )
}

const HEADING = 'mt-5 mb-2 font-semibold leading-6 text-main'

function createComponents(
  teamId?: string,
  onLinkClick?: (href: string, beside: boolean) => boolean,
  renderLink?: (href: string, children: ReactNode, options?: LinkRenderOptions) => ReactNode | null,
): StreamdownComponents {
  return {
    img: ({ src, alt, width, height }) => {
      const url = typeof src === 'string' ? src : undefined
      const groupId = /^https:\/\/nuphos\.ai\/_reply-images\/([a-f0-9]{24})$/.exec(url ?? '')?.[1]

      return groupId ? (
        <ReplyImage
          key={`${teamId ?? ''}:${groupId}`}
          groupId={groupId}
          teamId={teamId}
          alt={alt}
        />
      ) : (
        <MarkdownImage src={url} alt={alt} width={width} height={height} />
      )
    },
    p: ({ children }) => {
      const preview = standaloneLocalLink(children)
      const card = preview && renderLink?.(preview.href, preview.children, { standalone: true })

      return <p className="my-3 leading-6">{card ?? children}</p>
    },
    ul: ({ children }) => (
      <ul className="my-3 list-outside list-disc space-y-1.5 pl-5 marker:text-tertiary [&_ul]:list-[circle] [li>&]:mb-0 [li>&]:mt-1.5">
        {children}
      </ul>
    ),
    ol: ({ children, start }) => (
      <ol
        start={start}
        className="my-3 list-outside list-decimal space-y-1.5 pl-5 marker:text-tertiary [li>&]:mb-0 [li>&]:mt-1.5"
      >
        {children}
      </ol>
    ),
    li: ({ children }) => <li className="leading-6">{children}</li>,
    h1: ({ children }) => <h1 className={clsx(HEADING, 'text-[17px]')}>{children}</h1>,
    h2: ({ children }) => <h2 className={clsx(HEADING, 'text-[16px]')}>{children}</h2>,
    h3: ({ children }) => <h3 className={clsx(HEADING, 'text-[14px]')}>{children}</h3>,
    h4: ({ children }) => <h4 className={clsx(HEADING, 'text-[14px]')}>{children}</h4>,
    h5: ({ children }) => <h5 className={clsx(HEADING, 'text-[14px]')}>{children}</h5>,
    h6: ({ children }) => <h6 className={clsx(HEADING, 'text-[14px]')}>{children}</h6>,
    a: ({ children, href }) => {
      const link = href

      if (link && renderLink) {
        const custom = renderLink(link, children)

        if (custom != null) return <>{custom}</>
      }
      // Mention links above are matched on an explicit `https://nuphos.ai/`, so
      // they are never mistaken for a GFM-synthesized one.
      if (link && isSynthesizedAutolink(link, extractText(children))) {
        return <>{children}</>
      }

      // The sanitizer drops hrefs it rejects; nothing is left to click.
      if (!link) return <>{children}</>

      return (
        <ChatLink link={link} onLinkClick={onLinkClick}>
          {children}
        </ChatLink>
      )
    },
    blockquote: ({ children }) => <blockquote className="md-quote">{children}</blockquote>,
    // No rule, only 24px of space.
    hr: () => <hr className="h-6 border-0" />,
    table: ({ children }) => <MarkdownTable>{children}</MarkdownTable>,
    // Plain rows: Streamdown's defaults draw a rule between them.
    thead: ({ children }) => <thead>{children}</thead>,
    tbody: ({ children }) => <tbody>{children}</tbody>,
    tr: ({ children }) => <tr>{children}</tr>,
    th: ({ children, style }) => (
      <th style={style}>
        <div>{children}</div>
      </th>
    ),
    td: ({ children, style }) => (
      <td style={style}>
        <div>{children}</div>
      </td>
    ),
  }
}

// The code block's copy control is a word, not an icon.
const CODE_ICONS = {
  CopyIcon: () => <span>{t('Copy')}</span>,
  CheckIcon: () => <span>{t('Copied')}</span>,
}

type Props = {
  children: string
  className?: string
  streaming?: boolean
  disableRawHtml?: boolean
  /** Render ```nuphos-visualize fences live. Only for an agent's own replies. */
  visualize?: boolean
  teamId?: string
  currentUrl?: string
  onLinkClick?: (href: string, beside: boolean) => boolean
  /** Render a link as a custom node instead of the default anchor (return null to fall through). */
  renderLink?: (href: string, children: ReactNode, options?: LinkRenderOptions) => ReactNode | null
}

export const MessageResponse = memo(
  ({
    children,
    className,
    streaming = false,
    disableRawHtml = false,
    visualize = false,
    teamId,
    onLinkClick,
    renderLink,
  }: Props) => {
    const components = useMemo(
      () => createComponents(teamId, onLinkClick, renderLink),
      [teamId, onLinkClick, renderLink],
    )

    return (
      <div
        className={clsx(
          // break-words: a long unbroken token (an OAuth URL) wraps instead of
          // overflowing the column.
          'message-response min-w-0 break-words text-[14px] text-main [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
          streaming && 'agent-streaming-response',
          className,
        )}
      >
        <Streamdown
          mode={streaming ? 'streaming' : 'static'}
          isAnimating={streaming}
          // Swaps Streamdown's one gap for the spacing rules in index.css.
          className="md-flow space-y-0"
          icons={CODE_ICONS}
          controls={{ code: { copy: true, download: false }, table: false }}
          lineNumbers={false}
          // cjk: ends an autolink at CJK punctuation. Without it `https://…/ec2，然後`
          // swallows the rest of the sentence into the href.
          plugins={visualize ? visualizePlugins : basePlugins}
          remarkPlugins={messageRemarkPlugins}
          skipHtml={disableRawHtml}
          rehypePlugins={disableRawHtml ? markdownOnlyRehypePlugins : messageRehypePlugins}
          components={components}
        >
          {children}
        </Streamdown>
      </div>
    )
  },
  (prev, next) =>
    prev.children === next.children &&
    prev.className === next.className &&
    prev.teamId === next.teamId &&
    prev.streaming === next.streaming &&
    prev.disableRawHtml === next.disableRawHtml &&
    prev.visualize === next.visualize &&
    prev.onLinkClick === next.onLinkClick &&
    prev.renderLink === next.renderLink,
)

MessageResponse.displayName = 'MessageResponse'

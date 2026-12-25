import clsx from 'clsx'

import { hasVisualizeFence } from '../agent/visualize/visualizeSandbox'

import type { MarkdownSegment } from '../../lib/splitAtTables'
import type { ReactNode } from 'react'

const AGENT_BUBBLE =
  'agent-chat-bubble max-w-full rounded-2xl rounded-tl-md bg-state-selected px-3.5 py-2 break-words'

type Props = {
  segments: MarkdownSegment[]
  quote: ReactNode
  fresh: boolean | undefined
  wide: boolean
  /** The whole post's rendering, or for a post with tables, how to render a part of it. */
  children: ReactNode | ((markdown: string) => ReactNode)
}

/** An agent's post: prose stays in bubbles, each table takes the reading width. */
export function AgentBubbles({ segments, quote, fresh, wide, children }: Props) {
  if (typeof children !== 'function')
    return (
      <div className={clsx(AGENT_BUBBLE, wide && 'w-full', fresh && 't-bubble-in')}>
        {quote}
        {children}
      </div>
    )

  return (
    <div className={clsx('flex flex-col items-start gap-1', fresh && 't-bubble-in')}>
      {quote && <div className={AGENT_BUBBLE}>{quote}</div>}
      {segments.map((segment, index) =>
        segment.table ? (
          <div key={index} className="w-full min-w-0 [&_.md-table]:my-0">
            {children(segment.text)}
          </div>
        ) : (
          <div
            key={index}
            className={clsx(AGENT_BUBBLE, hasVisualizeFence(segment.text) && 'w-full')}
          >
            {children(segment.text)}
          </div>
        ),
      )}
    </div>
  )
}

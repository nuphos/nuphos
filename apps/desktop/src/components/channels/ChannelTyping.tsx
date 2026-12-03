import clsx from 'clsx'
import { useState } from 'react'

import { t } from '../../i18n'
import { useAgentRuntimeStates } from '../../lib/agentRuntimeStates'
import { chatTyping } from '../../lib/runtimeExecution'
import { AgentAvatar } from '../agent/AgentAvatar'
import { LoadingText } from '../agent/panel/partChrome'

import { heldWords } from './botWork'

import type { ChannelAgent } from '../../api'

/** iMessage's work dots, for a turn the agent has said nothing about. */
const dots = (
  <span className="flex items-center gap-1">
    {[0, 160, 320].map((delay) => (
      <span
        key={delay}
        className="t-typing-dot h-1.5 w-1.5 rounded-full bg-current"
        style={{ animationDelay: `${String(delay)}ms` }}
      />
    ))}
  </span>
)

/**
 * One agent's bubble under the chat while it works: what it is doing, in its own
 * words, or the work dots until it says anything.
 */
function Bubble({
  agent,
  channelId,
  isChatBot,
}: {
  agent: ChannelAgent
  channelId: string
  isChatBot: boolean
}) {
  const snapshot = useAgentRuntimeStates().get(agent.sessionId)
  const open = chatTyping(snapshot, channelId, isChatBot)
  // Kept across renders, so a step that says nothing leaves the last words standing.
  const [previous, setPrevious] = useState('')
  const words = heldWords(previous, snapshot, open)

  if (words !== previous) setPrevious(words)
  // Opens after a beat, so an agent that reads the post and has nothing to say
  // never flashes one.
  const transitionDelay = open ? '800ms' : '0ms'

  return (
    <div
      className="t-collapse"
      data-open={String(open)}
      style={{ transitionDelay }}
      aria-hidden={!open}
    >
      <div className="t-collapse-inner">
        <div
          className="t-panel-slide flex origin-bottom-left items-end gap-2.5 pt-3 pb-1.5 [--panel-translate-y:8px]"
          data-open={String(open)}
          style={{ transitionDelay }}
          role="status"
          // The words say it themselves; only the dots need telling.
          aria-label={words ? undefined : t('{name} is thinking', { name: agent.title })}
        >
          <AgentAvatar
            agentId={agent.sessionId}
            avatar={agent.avatar}
            avatarBackground={agent.avatarBackground}
            provider={agent.provider}
            size={33}
          />
          <div
            className={clsx(
              'flex min-w-0 max-w-[85%] items-center rounded-2xl rounded-bl-md bg-state-selected px-3.5 text-tertiary',
              words ? 'py-2' : 'py-3',
            )}
            // A step gives way to the next every few seconds: one line, cut where
            // it ends, rather than a bubble that grows a line and shifts the chat.
            title={words || undefined}
          >
            <LoadingText className="whitespace-nowrap" fallback={dots}>
              {words}
            </LoadingText>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Under the chat, one bubble per agent; closed ones take no room. */
export function Typing({
  agents,
  channelId,
  botId,
}: {
  agents: ChannelAgent[]
  channelId: string
  botId?: string
}) {
  return (
    <div className="-mt-3">
      {agents.map((agent) => (
        <Bubble
          key={agent.sessionId}
          agent={agent}
          channelId={channelId}
          isChatBot={agent.sessionId === botId}
        />
      ))}
    </div>
  )
}

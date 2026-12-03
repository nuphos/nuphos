import { useState } from 'react'

import { t } from '../../i18n'
import { useAgentRuntimeStates } from '../../lib/agentRuntimeStates'
import { runtimeTypingIn } from '../../lib/runtimeExecution'
import { AgentAvatar } from '../agent/AgentAvatar'
import { LoadingText } from '../agent/panel/partChrome'

import { heldWords } from './botWork'

import type { ChannelAgent } from '../../api'

/**
 * One agent's line under the chat while it works: its face, and what it is
 * doing in its own words. The same shimmering line the agent panel uses, so a
 * step gives way to the next in place rather than redrawing the chat.
 */
function Line({ agent, channelId }: { agent: ChannelAgent; channelId: string }) {
  const snapshot = useAgentRuntimeStates().get(agent.sessionId)
  // A turn held on a question or on a tool approval runs no step, whatever its
  // held call's status says: the card it put in the chat is what answers it.
  const open = runtimeTypingIn(snapshot, channelId) && !snapshot?.requests?.length
  // Kept across renders, so a step that describes nothing leaves the last words standing.
  const [previous, setPrevious] = useState('')
  const words = heldWords(previous, snapshot, open)

  if (words !== previous) setPrevious(words)
  // Opens after a beat, so an agent that reads the post and has nothing to say
  // never flashes a line.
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
          className="t-panel-slide flex origin-bottom-left items-center gap-2.5 pt-3 pb-1.5 [--panel-translate-y:8px]"
          data-open={String(open)}
          style={{ transitionDelay }}
          role="status"
          // Named for who is at work rather than for the step, and silent as it
          // changes: the steps pass every few seconds, and the role's own live
          // region would read every one of them over whatever is being read.
          aria-live="off"
          aria-label={t('{name} is thinking', { name: agent.title })}
        >
          <AgentAvatar
            agentId={agent.sessionId}
            avatar={agent.avatar}
            avatarBackground={agent.avatarBackground}
            provider={agent.provider}
            size={33}
          />
          {/* Until the agent says what it is at, the line says it is thinking. */}
          <LoadingText className="min-w-0">{words || t('Thinking…')}</LoadingText>
        </div>
      </div>
    </div>
  )
}

/** Under the chat, one line per agent; closed ones take no room. */
export function Typing({ agents, channelId }: { agents: ChannelAgent[]; channelId: string }) {
  return (
    <div className="-mt-3">
      {agents.map((agent) => (
        <Line key={agent.sessionId} agent={agent} channelId={channelId} />
      ))}
    </div>
  )
}

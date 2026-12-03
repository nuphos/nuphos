import { t } from '../../i18n'
import { useAgentRuntimeStates } from '../../lib/agentRuntimeStates'
import { runtimeTypingIn } from '../../lib/runtimeExecution'
import { AgentAvatar } from '../agent/AgentAvatar'

import { stepOf } from './botWork'

import type { ChannelAgent } from '../../api'
import type { RuntimeExecution } from '../../lib/runtimeExecution'

/**
 * What the agent is doing, for whoever hovers the dots. Seeing one step invites
 * reading the next, so its words answer a question rather than ask one. A turn
 * held on a question runs no step: the card it put in the chat says that.
 */
function hoverWords(snapshot: RuntimeExecution | undefined): string | undefined {
  if (snapshot?.requests?.length) return undefined
  const step = stepOf(snapshot)

  return step.kind === 'words' ? step.text : undefined
}

/**
 * iMessage-style work dots for the private Bot, or a group agent replying here.
 * Each agent's bubble opens and closes in place, after a beat, so an agent
 * that reads the post and has nothing to say never flashes them.
 */
export function Typing({ agents, channelId }: { agents: ChannelAgent[]; channelId: string }) {
  const states = useAgentRuntimeStates()

  // Closed rows take no room: each open one brings its own gap.
  return (
    <div className="-mt-3">
      {agents.map((agent) => {
        const snapshot = states.get(agent.sessionId)
        const open = String(runtimeTypingIn(snapshot, channelId))
        const transitionDelay = open === 'true' ? '800ms' : '0ms'

        return (
          <div
            key={agent.sessionId}
            className="t-collapse"
            data-open={open}
            style={{ transitionDelay }}
            aria-hidden={open !== 'true'}
          >
            <div className="t-collapse-inner">
              <div
                className="t-panel-slide flex origin-bottom-left items-end gap-2.5 pt-3 pb-1.5 [--panel-translate-y:8px]"
                data-open={open}
                style={{ transitionDelay }}
                role="status"
                aria-label={t('{name} is thinking', { name: agent.title })}
              >
                <AgentAvatar
                  agentId={agent.sessionId}
                  avatar={agent.avatar}
                  avatarBackground={agent.avatarBackground}
                  provider={agent.provider}
                  size={33}
                />
                <div
                  className="flex items-center gap-1 rounded-2xl rounded-bl-md bg-state-selected px-3.5 py-3 text-tertiary"
                  title={open === 'true' ? hoverWords(snapshot) : undefined}
                >
                  {[0, 160, 320].map((delay) => (
                    <span
                      key={delay}
                      className="t-typing-dot h-1.5 w-1.5 rounded-full bg-current"
                      style={{ animationDelay: `${String(delay)}ms` }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

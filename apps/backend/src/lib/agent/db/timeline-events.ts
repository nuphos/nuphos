import type { OpenAbProvider } from '@/lib/claude-code-preview/runtime-provider'

/** What set, changed or took away a conversation's face. */
export type BotChangeSource =
  | { via: 'make_bot' | 'avatar_route' | 'new_bot' | 'update_self' | 'bot_import' }
  /** `sessionId` is the conversation whose agent called the tool. */
  | { via: 'create_bot'; sessionId: string }

/** Why a fallback moved a conversation: its agent was low on usage, unreachable, or failed a turn. */
export type RuntimeFallbackReason = 'quota' | 'offline' | 'failure'

// Not in agent_messages: transcript sync replaces those and feeds them to the model.
export type ConversationTimelineEvent = { at: Date; actorId: string } & (
  | { kind: 'participant_invited' | 'participant_removed'; targetId: string }
  | {
      kind: 'runtime_moved'
      fromLabel?: string
      fromProvider?: OpenAbProvider
      toLabel: string
      toProvider?: OpenAbProvider
      /** Set when a fallback moved it rather than a person. */
      reason?: RuntimeFallbackReason
      /** The turn that failed before the move runs again on `toLabel`. */
      retrying?: true
    }
  | {
      /**
       * A channel's agents used up their turns for this stretch; actorId is 'system'.
       * No longer written since agents have no turn cap (#5454): older chats still show it.
       */
      kind: 'agents_paused'
      turns: number
    }
  | {
      /**
       * A channel post woke an agent that could not reply; actorId is 'system'. Moving the agent
       * wakes it there again; clients are not sent it. `context_too_long`: a reconnect does not
       * wake it there, as every turn would fail the same. `provider_rejected`: other agents' posts do
       * not wake it there for a moment, nor does a reconnect for them. `usage_limit`: an allowance no reset gives back is spent,
       * which the Bot's presence says. Older events also carry what a removed
       * line showed (agentName, other causes, reason, resetsAt, verifyUrl), and may lack agentId.
       */
      kind: 'agent_reply_failed'
      agentId?: string
      cause?: 'context_too_long' | 'provider_rejected' | 'runtime_gone' | 'usage_limit'
    }
  | {
      /** One of the session's messages was edited and ran again in a fork: the session it ran in. */
      kind: 'message_edited'
      forkSessionId: string
    }
  | {
      kind: 'conversation_forked'
      forkSessionId: string
    }
  | ({
      /** Its face was set, changed or taken away, and with a face it is a Bot.
       *  A record of who did that and how; clients are not sent it. */
      kind: 'bot_changed'
      /** The face it has now; absent when it was taken away. */
      avatar?: string
    } & BotChangeSource)
  | {
      kind: 'runtime_fallback_stopped'
      /** Each agent in the fallback list that was passed over, and why. */
      skipped: { label: string; reason: string }[]
    }
)

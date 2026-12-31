// Pre-prompt assembly for a Claude Code runtime turn: memory provider, the
// composed system prompt, the history preamble for a fresh inner session, and
// any messages queued while no turn was running (they ride the first prompt).

import { wakeAfterTurn } from '@/lib/agent/channel-chat'
import {
  clearConversationPreviewLocalTools,
  clearConversationPreviewTurn,
  getConversationBySessionId,
  openConversationPromptSuggestion,
  resolveInputRequest,
  setConversationPreviewContext,
} from '@/lib/agent/db'
import { turnLanguage } from '@/lib/agent/db/ancestor-user-texts'
import { isBot } from '@/lib/agent/db/read-state'
import {
  attributionHeader,
  parseMessageMetadata,
  renderAttributedMessage,
} from '@/lib/agent/message-metadata'
import { renderInjectedUserMessages } from '@/lib/agent/pending-messages'
import { takeTurnQueue } from '@/lib/agent/pending-queue'
import { markCarried } from '@/lib/agent/retract-marks'
import { turnContextFor } from '@/lib/claude-code-preview/bot-skills-note'
import { nuphosToolsVersion } from '@/lib/claude-code-preview/nuphos-tools-mcp'
import { previewHistoryPreamble } from '@/lib/claude-code-preview/preview-history-preamble'
import { buildPreviewSystemPrompt } from '@/lib/claude-code-preview/preview-prompt'
import { previewCompactionSummary } from '@/lib/claude-code-preview/preview-transcript'
import { previewTurnRules } from '@/lib/claude-code-preview/preview-turn-rules'
import { runtimeAttachments } from '@/lib/claude-code-preview/runtime-attachments'

import { resolvePreviewTurnMemory } from './chat-preview-memory'
import { responseLanguageLine } from './chat-system-messages'
import { traceAgentChatError } from './trace'
import { getUserMessageTexts } from './transcript'
import { turnInputMessages } from './turn-start-frame'

import type { PreviewTurnMemory } from './chat-preview-memory'
import type { PreviewChatTurnArgs } from './chat-preview-turn'
import type { AgentChatBody } from './types'
import type { PendingUserMessage } from '@/lib/agent/pending-messages'
import type { PreviewSessionAccessOptions } from '@/lib/claude-code-preview/credentials-mcp'
import type { RuntimeAttachment } from '@/lib/claude-code-preview/runtime-attachments'
import type { UIMessage } from 'ai'

type ResumeReason = NonNullable<AgentChatBody['resumeReason']>

function userText(message: UIMessage): string {
  return message.parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text' && Boolean(p.text))
    .map((p) => p.text)
    .join('\n\n')
}

export function lastUserMessageText(messages: UIMessage[]): string {
  const message = messages.findLast((m) => m.role === 'user')

  return message ? renderAttributedMessage(message.id, userText(message), message.metadata) : ''
}

/**
 * The history a turn prompts from. A new turn answers the newest user message;
 * a retry of a failed turn ends on that attempt's stored reply, which must not
 * hide the message being retried.
 */
export function turnPromptMessages(
  messages: UIMessage[],
  resume: PreviewChatTurnArgs['resume'],
): UIMessage[] {
  if (resume) return messages

  return messages.slice(0, messages.findLastIndex((m) => m.role === 'user') + 1)
}

/**
 * Splits a turn into the user's own words, prompted last where the agent reads
 * a slash command, and everything Nuphos adds ahead of them. The current
 * message's header ends that lead, so only attachment links separate it from
 * its words. A resume replaces the turn's messages, as it is not a new request.
 */
export function turnPrompt(args: {
  resume: string | null
  inputs: UIMessage[]
  turnContext?: string
  carried: string
  /** The mode's approval rules and the user's language, named on every turn and resume: a running agent reads its system prompt only once. */
  rules?: string
  language?: string
}): { lead: (history?: string | null) => string; text: string } {
  const final = args.resume === null ? args.inputs.at(-1) : undefined
  // Only a verified sender's words take the last block; an unattested message
  // stays fenced in the lead even when nothing was said after it.
  const last = parseMessageMetadata(final?.metadata)?.unattested ? undefined : final
  const turn =
    args.resume === null
      ? [
          args.turnContext,
          ...(last ? args.inputs.slice(0, -1) : args.inputs).map((m) => lastUserMessageText([m])),
        ]
      : []
  const header = last ? attributionHeader(last.id, last.metadata) : ''

  const mode = [args.rules, args.language && responseLanguageLine(args.language)]

  return {
    lead: (history) =>
      [history, ...turn, args.carried, ...mode, header].filter(Boolean).join('\n\n'),
    text: args.resume ?? (last ? userText(last) : ''),
  }
}

const RESUME_MESSAGE: Record<ResumeReason, string> = {
  'permission-decision':
    'The permission proposal you were waiting on has been decided in Nuphos. Read the ' +
    'decision from the proposal and carry on with the original task from there.',
  'approval-decision':
    'The command authorization you were waiting on has been decided in Nuphos. Carry ' +
    'on with the original task from that outcome.',
  'client-tool':
    'Nuphos Desktop has reported the local tool result. Carry on with the original task ' +
    'from there.',
}

const RESUME_FALLBACK =
  'Carry on with the task you were working on, from where the previous turn stopped.'

/** A resume is not a new request: replaying the last message would redo work already done. */
export function resumeMessage(resume: PreviewChatTurnArgs['resume']): string | null {
  if (!resume) return null

  return (resume.reason ? RESUME_MESSAGE[resume.reason] : undefined) ?? RESUME_FALLBACK
}

/**
 * The desktop's per-turn context, read back by MCP handlers. All best-effort but
 * `localTools`: a stale `true` would let this turn publish a tool its client cannot run.
 */
export async function persistPreviewTurnContext(
  args: PreviewChatTurnArgs,
  requestId: string,
): Promise<void> {
  if (args.humanTurn && args.decisionReplyTo)
    await resolveInputRequest(args.sessionId, args.userId, args.decisionReplyTo)
  try {
    await setConversationPreviewContext(args.sessionId, args.teamId, {
      activeTurnKey: requestId,
      activeTurnOrigin: args.origin,
      activeTurnUserId: args.actorUserId ?? args.userId,
      ...(args.localToolsEnabled ? { localTools: true } : {}),
      ...(args.secretCardEnabled ? { secretCard: true } : {}),
      ...(args.diagramId ? { diagramId: args.diagramId } : {}),
      ...(args.kubeContext ? { kubeContext: args.kubeContext } : {}),
    })

    return
  } catch (err: unknown) {
    traceAgentChatError('agent.chat.preview_context.error', err, args.run.trace, {})
  }
  // A stale `true` left by an earlier turn is this turn's own answer anyway.
  if (args.localToolsEnabled) return
  // This client runs no local tools, so it must not inherit an earlier Desktop
  // turn's capability. If the revoke cannot land either, the turn stops rather
  // than run with a capability nothing can substantiate.
  await clearConversationPreviewLocalTools(args.sessionId, args.teamId)
}

export type PreparedPreviewTurn = {
  memory: PreviewTurnMemory | null
  systemPrompt: string | undefined
  accessOptions: PreviewSessionAccessOptions
  /** Everything but the user's own words, prompted ahead of them. */
  message: string
  /** The user's own words, prompted last so a leading slash command reaches the agent. */
  text: string
  attachments: RuntimeAttachment[]
  freshSessionMessage: (uncertain?: boolean) => string
  /** Queued-while-idle messages folded into the first prompt; persisted too. */
  carried: PendingUserMessage[]
  clearActiveTurn: () => Promise<void>
  openPromptSuggestion: () => Promise<void>
}

export async function preparePreviewTurn(
  args: PreviewChatTurnArgs,
  requestId: string,
): Promise<PreparedPreviewTurn> {
  const { sessionId, userId, teamId } = args
  const actorUserId = args.actorUserId ?? userId
  const userTexts = getUserMessageTexts(args.messages)

  await persistPreviewTurnContext(args, requestId)
  const [memory, systemPrompt, compactionSummary, drained, toolsVersion, conversation, language] =
    await Promise.all([
      resolvePreviewTurnMemory({
        sessionId,
        userId: actorUserId,
        teamId,
        requestId,
      }).catch((err: unknown): PreviewTurnMemory | null => {
        traceAgentChatError('agent.chat.preview_memory.error', err, args.run.trace, {})

        return null
      }),
      buildPreviewSystemPrompt({
        provider: args.endpoint.provider,
        runtimeId: args.endpoint.runtimeId,
        userId: actorUserId,
        conversationOwnerUserId: userId,
        teamId,
        sessionId,
        locale: args.locale,
        ...(args.slackThread ? { slackThread: args.slackThread } : {}),
      }).catch((err: unknown): string | undefined => {
        traceAgentChatError('agent.chat.preview_prompt.error', err, args.run.trace, {})

        return undefined
      }),
      previewCompactionSummary(sessionId, userId),
      takeTurnQueue(userId, sessionId, actorUserId, args.channelTurn).then(markCarried(requestId)),
      nuphosToolsVersion({
        userId: actorUserId,
        conversationOwnerUserId: userId,
        teamId,
        sessionId,
      }),
      // Only names the thread's parent on the token; never fail the turn after the queue was taken.
      getConversationBySessionId(sessionId).catch(() => null),
      turnLanguage(sessionId, userTexts, args.locale),
    ])
  // A channel that syncs its thread into the transcript may already hold a queued message.
  const carried = drained.filter((entry) => !args.messages.some((m) => m.id === entry.id))

  const messages = turnPromptMessages(args.messages, args.resume)
  const inputs = turnInputMessages(messages)
  const attachments = args.resume
    ? []
    : await runtimeAttachments(
        inputs.flatMap((m) => m.parts),
        { teamId, userId: actorUserId, sessionId },
      )
  const { lead, text } = turnPrompt({
    resume: resumeMessage(args.resume),
    inputs,
    turnContext: await turnContextFor(args, actorUserId),
    carried: carried.length > 0 ? renderInjectedUserMessages(carried) : '',
    rules: await previewTurnRules({ sessionId, userId, actorUserId }),
    language,
  })

  return {
    memory,
    attachments,
    systemPrompt,
    accessOptions: {
      humanTurn: args.humanTurn,
      toolsVersion,
      parentSessionId: conversation?.parentSessionId,
      sessionHomeEpoch: conversation?.sessionHomeEpoch,
      bot: isBot(conversation),
      agentRuntime: args.endpoint.provider, // holds Antigravity to the tool budget
    },
    message: lead(),
    text,
    freshSessionMessage: (uncertain?: boolean) =>
      lead(
        previewHistoryPreamble(
          messages,
          compactionSummary,
          uncertain,
          args.resume ? 0 : inputs.length,
        ),
      ),
    carried,
    clearActiveTurn: async () => {
      await clearConversationPreviewTurn(sessionId, teamId, requestId).catch((err: unknown) => {
        traceAgentChatError('agent.chat.preview_active_turn_clear.error', err, args.run.trace, {})
      })
      // What it posted in channels this turn wakes their other agents now, once.
      await wakeAfterTurn(sessionId).catch((err: unknown) => {
        traceAgentChatError('agent.channel.wake_after_turn.error', err, args.run.trace, {})
      })
    },
    openPromptSuggestion: () =>
      openConversationPromptSuggestion(sessionId, teamId, requestId).catch((err: unknown) => {
        traceAgentChatError('agent.chat.prompt_suggestion_open.error', err, args.run.trace, {})
      }),
  }
}

/** The carried queue as transcript messages (empty when nothing was queued). */
export function carriedUserMessages(carried: PendingUserMessage[]): UIMessage[] {
  return carried.map((entry) => ({
    id: entry.id,
    role: 'user',
    metadata: entry.metadata,
    parts: [{ type: 'text', text: entry.renderedText }],
  }))
}

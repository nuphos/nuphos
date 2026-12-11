// A question for the owner at the end of a post never reaches their Inbox (#6575):
// channel_post notices one in the owner's chat with the Bot and hints at a card.
import { isBotChat } from '@/lib/agent/db/archive'
import { OWNER_QUESTION_HINT } from '@/lib/agent/db/channel-notes'
import { getActiveAgentRunForSession } from '@/lib/agent/run-store'

import type { PreviewToolContext } from '../preview-tool-context'
import type { AgentConversation } from '@/lib/agent/db'

// How a post's last sentence reads when it asks or offers something.
const ASKS = [
  /[?？]$/u,
  /[嗎吗]$/u,
  /^(?:want me to|should i|shall i|would you like|do you want)\b/iu,
  /\blet me know (?:if|whether)\b/iu,
  // "If you want" offers only when it ends the sentence or leads to what I would do:
  // "If you would like the details, they are in the PR." offers nothing.
  /\bif you(?:'d| would)? (?:like|want)(?: me to)?[.!]?$/iu,
  /^if you(?:'d| would)? (?:like|want)\b.*\bi(?:'ll| can| could| will)\b/iu,
  /要不要|需不需要|^(?:需要我|要我)/u,
  /^(?:如果|若)?[你您]?需要.*我[可能再來来]/u,
]
// What may trail a sentence's own last character: spaces, emoji, closing marks.
const TRAILING = /[\s\p{Extended_Pictographic}️)"'”’」』*_~]/u

/** Whether a post ends on a question or an offer of a next step. */
export function endsOnAsk(text: string): boolean {
  const chars = Array.from(text)

  while (TRAILING.test(chars.at(-1) ?? '')) chars.pop()
  const last =
    chars
      .join('')
      .split(/(?<=[.!?。！？\n])/u)
      .at(-1)
      ?.trim() ?? ''

  return ASKS.some((ask) => ask.test(last))
}

/**
 * The hint for a post in the owner's 1:1 chat with the Bot that ends on a question while
 * this turn opened no card. When the run store cannot say when the turn started, any open
 * card counts as this turn's: a hint is never worth a false alarm.
 */
export async function ownerQuestionHint(
  ctx: PreviewToolContext,
  channel: AgentConversation,
  self: AgentConversation,
  text: string,
): Promise<string | undefined> {
  if (!isBotChat(channel) || channel.userId !== self.userId || !endsOnAsk(text)) return undefined
  const run = await getActiveAgentRunForSession(self.userId, ctx.sessionId)
  const started = Number(run?.startedAt) || 0
  const asked = (self.inputRequests ?? []).some(
    (request) => new Date(request.askedAt).getTime() >= started,
  )

  return asked ? undefined : OWNER_QUESTION_HINT
}

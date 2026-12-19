import { parseMessageMetadata } from '../../components/agent/panel/messageMetadata.ts'
import { textOf } from '../../components/channels/channelReply.ts'
import { isChannelRecord } from '../../components/channels/channelSpeakers.ts'

import { spoken } from './askNuphos.ts'

import type { AgentInputRequest, AgentPersistedMessage } from '../../api/agent-types.ts'
import type { AskNuphos } from './askNuphos.ts'
import type { FunctionCall, FunctionResponse } from './protocol.ts'

const IN_CHAT = 'The full answer is in the chat.'
/** Fallback poll while a request waits, in case the push stream drops or lags. */
const POLL_MS = 3_000

/** Upper bound on waiting for a Bot reply before failing the request cleanly. */
export const MAX_WAIT_MS = 5 * 60_000
/** Number of recent channel messages read when looking for the Bot's reply. */
export const CHANNEL_TAIL_LIMIT = 50

/** The 1:1 Bot chat the call talks to: posts go to the channel, replies come back there. */
export type ChannelLink = {
  botId: string
  post(messageId: string, text: string): Promise<void>
  readMessages(): Promise<AgentPersistedMessage[]>
  onChange(listener: () => void): () => void
  openQuestions(): Promise<AgentInputRequest[]>
  /** True while the Bot is still mid-turn in this chat, so interim posts don't settle early. */
  isBotWorking?(): Promise<boolean> | boolean
  isBotOffline?(): Promise<boolean>
}

type Run = {
  call: FunctionCall
  messageId: string
  posted: boolean
  postedAt: number
  seenPost: boolean
  knownQuestions: Set<string>
  toldQuestions: Set<string>
}

type BotPost = { index: number; id: string; replyToId?: string; text: string }

function unconsumedBotPosts(
  messages: readonly AgentPersistedMessage[],
  botId: string,
  consumed: ReadonlySet<string>,
): BotPost[] {
  const posts: BotPost[] = []

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]

    if (!message || consumed.has(message.id)) continue
    const metadata = parseMessageMetadata(message.metadata)

    if (!metadata || metadata.sender.type !== 'agent' || metadata.sender.id !== botId) continue
    if (isChannelRecord(metadata.sender)) continue
    const text = textOf(message).trim()

    if (text) posts.push({ index, id: message.id, replyToId: metadata.replyTo?.id, text })
  }

  return posts
}

function postedAtMs(message: AgentPersistedMessage | undefined): number {
  if (!message) return Number.NaN
  const metadata = parseMessageMetadata(message.metadata)

  return Date.parse(metadata?.sentAt ?? message.createdAt ?? '')
}

function scrolledPastTail(run: Run, messages: readonly AgentPersistedMessage[], oldest: number) {
  return (
    run.seenPost ||
    (messages.length >= CHANNEL_TAIL_LIMIT && Number.isFinite(oldest) && oldest > run.postedAt)
  )
}

/**
 * Hands each `ask_nuphos` call to a 1:1 Bot chat by posting it as the caller's message,
 * then waits for the Bot's reply once its turn finishes and answers the voice call with
 * what it last said. Open questions for the Bot are told at once while the request stays open.
 */
export function createChannelAskNuphos(
  link: ChannelLink,
  respond: (response: FunctionResponse) => void,
  newId: () => string = () => crypto.randomUUID(),
): AskNuphos {
  const runs: Run[] = []
  const cancelled = new Set<string>()
  const consumed = new Set<string>()
  let closed = false
  let checking = false
  let recheck = false
  let poll: ReturnType<typeof setInterval> | undefined

  const stop = link.onChange(() => {
    if (runs.length > 0) void check()
  })

  function reply({ call }: Run, response: Record<string, unknown>, more = false) {
    if (cancelled.has(call.id)) return
    respond({
      id: call.id,
      name: call.name,
      response,
      scheduling: 'WHEN_IDLE',
      ...(more ? { willContinue: true } : {}),
    })
  }

  function drop(run: Run) {
    const index = runs.indexOf(run)

    if (index >= 0) runs.splice(index, 1)
    if (runs.length === 0 && poll !== undefined) {
      clearInterval(poll)
      poll = undefined
    }
  }

  function fail(run: Run, error: string, details?: string) {
    drop(run)
    reply(run, { error, ...(details ? { details } : {}) })
  }

  function ensurePoll() {
    if (poll !== undefined || closed || runs.length === 0) return
    poll = setInterval(() => void check(), POLL_MS)
  }

  function announceQuestions(questions: readonly AgentInputRequest[]) {
    const posted = runs.filter((run) => run.posted)

    if (posted.length === 0) return
    for (const asked of questions) {
      const target = posted.find(
        (run) => !run.knownQuestions.has(asked.id) && !run.toldQuestions.has(asked.id),
      )

      if (!target) continue
      for (const run of runs) run.toldQuestions.add(asked.id)
      reply(
        target,
        {
          needs_input: asked.question,
          ...(asked.options?.length ? { options: asked.options } : {}),
          details: 'The question is waiting in the chat.',
        },
        true,
      )
    }
  }

  function settleReplies(messages: readonly AgentPersistedMessage[], working: boolean) {
    const indexOf = new Map(messages.map((message, index) => [message.id, index]))
    const oldestTime = postedAtMs(messages[0])

    for (const run of [...runs]) {
      if (!run.posted || !runs.includes(run)) continue
      const postIndex = indexOf.get(run.messageId)

      if (postIndex === undefined) {
        if (scrolledPastTail(run, messages, oldestTime))
          fail(run, 'The reply scrolled past recent messages. Check the chat.', IN_CHAT)
        continue
      }
      run.seenPost = true
      // Wait for the Bot's turn to end so an interim "On it" post is not spoken as the answer.
      if (working) continue
      const after = unconsumedBotPosts(messages, link.botId, consumed).filter(
        (post) => post.index > postIndex && (!post.replyToId || post.replyToId === run.messageId),
      )

      if (after.length === 0) continue
      const quoted = after.filter((post) => post.replyToId === run.messageId)
      const matched = quoted.length > 0 ? quoted : after

      for (const post of matched) consumed.add(post.id)
      drop(run)
      // Speak the Bot's last post of the turn, matching how the Task bridge speaks its last words.
      reply(run, { result: spoken(matched.at(-1)!.text), details: IN_CHAT })
      if (quoted.length > 0) continue
      const lastIndex = matched.at(-1)!.index

      // Back-to-back requests posted before the Bot replied were read together in one turn.
      for (const other of [...runs]) {
        const otherIndex = other.posted ? indexOf.get(other.messageId) : undefined

        if (otherIndex !== undefined && otherIndex < lastIndex) {
          drop(other)
          reply(other, { result: 'Covered in the reply just posted.', details: IN_CHAT })
        }
      }
    }
  }

  function settleTimeouts() {
    const now = Date.now()

    for (const run of [...runs])
      if (run.posted && now - run.postedAt >= MAX_WAIT_MS)
        fail(run, 'The Bot did not reply in time. Check the chat for updates.', IN_CHAT)
  }

  async function check() {
    if (closed || runs.length === 0) return
    if (checking) {
      recheck = true

      return
    }
    checking = true
    try {
      const [messages, questions, working] = await Promise.all([
        link.readMessages().catch(() => null),
        link.openQuestions().catch(() => []),
        Promise.resolve(link.isBotWorking?.() ?? false).catch(() => false),
      ])

      if (closed) return
      announceQuestions(questions)
      if (messages) settleReplies(messages, working)
      settleTimeouts()
      if (runs.some((run) => run.posted) && (await link.isBotOffline?.().catch(() => false)))
        for (const run of runs.filter((item) => item.posted))
          fail(run, 'The Bot is offline and could not reply.', IN_CHAT)
    } finally {
      checking = false
      if (recheck && !closed && runs.length > 0) {
        recheck = false
        void check()
      }
    }
  }

  async function send(run: Run, request: string) {
    const existing = await link.openQuestions().catch(() => [])

    for (const question of existing) run.knownQuestions.add(question.id)
    if (closed || !runs.includes(run)) return
    try {
      await link.post(run.messageId, request)
    } catch (error) {
      fail(run, error instanceof Error ? error.message : String(error))

      return
    }
    if (closed || !runs.includes(run)) return
    run.posted = true
    run.postedAt = Date.now()
    ensurePoll()
    void check()
  }

  return {
    ask(calls: FunctionCall[]) {
      for (const call of calls) {
        const request = typeof call.args.request === 'string' ? call.args.request.trim() : ''

        if (call.name !== 'ask_nuphos' || !request) {
          respond({ id: call.id, name: call.name, response: { error: 'Unknown request.' } })
          continue
        }
        const run: Run = {
          call,
          messageId: newId(),
          posted: false,
          postedAt: Date.now(),
          seenPost: false,
          knownQuestions: new Set(),
          toldQuestions: new Set(),
        }

        runs.push(run)
        void send(run, request)
      }
    },
    cancel(ids: string[]) {
      for (const id of ids) cancelled.add(id)
    },
    close() {
      closed = true
      if (poll !== undefined) clearInterval(poll)
      poll = undefined
      stop()
      runs.length = 0
    },
  }
}

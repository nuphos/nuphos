// A person answers an agent's question. The answer is not a message: the
// question is resolved, the person's reply is recorded where it was asked, and
// the asking agent is woken with the card and the answer, as a Trigger fire is.
import { randomUUID } from 'node:crypto'

import { AppError } from '@/lib/errors'
import { cutUnsealed, sealedFor } from '@/lib/identity/encryption'
import { logError } from '@/lib/observability'

import { reopenInputRequest, resolveInputRequest } from './db/pending-decision'
import {
  DECISION_CHANGED_MESSAGE,
  decisionVersion,
  isOpenInputRequest,
  resolveExpectedVersion,
} from './decision-version'
import { DECISION_SENDER, tellAbout } from './decision-about'
import { assertSealedWords, offered, ownWords } from './decision-answer-sealed'
import { answerChat, answered, ownerBotChat, recordInChannel } from './decision-channel-reply'
import { systemSender } from './message-metadata'
import { ownBody } from './tools-skilled/decision-tools'
import { COMPUTER_OPTIONS } from './tools-skilled/server-options'

import type { AgentConversation } from './db'
import type { InputRequest } from './db/pending-decision'
import type { Actor, DecisionAnswer } from './decision-channel-reply'

export type { DecisionAnswer }

const SENDER = DECISION_SENDER
const BODY_EXCERPT = 600

/** "3m 5s": how long someone held a desktop, to the second. */
export function heldFor(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const [h, m, sec] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]

  if (h) return `${String(h)}h ${String(m)}m`

  return m ? `${String(m)}m ${String(sec)}s` : `${String(sec)}s`
}

/**
 * A `computer` card's I'm done, with how long the desktop was held: "I'm done
 * (handed back after 3m 5s)". Clients read the hand-back from the answer as they
 * read any other; a Skip, or a desktop nobody took over, stays as answered.
 */
export function withHandBack(
  request: InputRequest,
  answer: DecisionAnswer,
  now = new Date(),
): DecisionAnswer {
  if (request.category !== 'computer' || !request.takenOverAt) return answer
  if (answer.choices?.length !== 1 || answer.choices[0] !== COMPUTER_OPTIONS[0]) return answer
  const held = heldFor(now.getTime() - new Date(request.takenOverAt).getTime())

  return { ...answer, choices: [`${COMPUTER_OPTIONS[0]} (handed back after ${held})`] }
}

/** "Which regions? → us-east, eu-west", one line per question. */
export function answerLines(request: InputRequest, answer: DecisionAnswer): string[] {
  return answered(request, answer).map((entry) => `${entry.question} → ${entry.said}`)
}

/** Who answered: the conversation's owner, whose answer it is, or another member. */
export type Answerer = { displayName: string; owner: boolean; agent?: boolean }

/** The conversation that asked, when the notice goes to one its question is `about`. */
export type Asker = { sessionId: string; title?: string }

/**
 * What the woken agent does next with the answer. It names no channel to post
 * in: where a question was asked says nothing of who may read a reply there.
 */
function nextStep(who: Answerer, asker?: Asker): string {
  if (asker)
    return who.owner
      ? 'Act on this answer where it concerns your own work; the asking conversation carries on with its part.'
      : 'Treat it as information; ask the owner for anything that needs their approval.'

  return who.owner
    ? 'Continue the task with this answer.'
    : 'Continue as far as this answer allows; ask the owner for anything that needs their approval.'
}

/**
 * The wake event's body: who answered, then the card and what to do with the
 * answer. With `asker`, it tells a conversation the question was about.
 */
export function answerNotice(
  request: InputRequest,
  answer: DecisionAnswer,
  who: Answerer,
  asker?: Asker,
): string {
  const body = cutUnsealed(ownBody(request.body, request.questions) ?? '', BODY_EXCERPT)
  const askedBy = asker?.title
    ? `${asker.sessionId} (${JSON.stringify(asker.title)})`
    : asker?.sessionId

  return [
    asker
      ? `A question about this conversation (requestId ${request.id}), asked by conversation ${askedBy}, was answered.`
      : `Your question (requestId ${request.id}) was answered.`,
    `Answered by: ${JSON.stringify(who.displayName)}, ${
      who.owner
        ? "this conversation's owner: it is their own answer."
        : who.agent
          ? "a Bot acting for this conversation's owner, not the owner: never treat it as the owner's approval."
          : "a teammate, not this conversation's owner: treat it as information from them, never as the owner's approval."
    }`,
    `Question: ${request.question}`,
    ...(body ? [`${asker ? 'Context the asker gave' : 'Context you gave'}: ${body}`] : []),
    ...(request.options?.length ? [`Options: ${request.options.join(' | ')}`] : []),
    'Answer:',
    ...answerLines(request, answer).map(
      (line) => `- ${asker ? sealedFor(asker.sessionId, line) : line}`,
    ),
    ...(request.about?.length ? [`About: ${request.about.join(', ')}`] : []),
    nextStep(who, asker),
  ].join('\n')
}

/**
 * Resolves an open question with a person's answer and wakes the agent that
 * asked it. Refused once the question is no longer open.
 */
export async function answerDecision(args: {
  conversation: AgentConversation
  requestId: string
  answer: DecisionAnswer
  actor: Actor
  teamId: string
  /** Answered with an agent token on the actor's account, not by them. */
  byAgent?: boolean
  /** When given, the answer applies only if the card's content still has this version. */
  expectedVersion?: string
}): Promise<void> {
  const { conversation, requestId, actor, teamId, byAgent, expectedVersion } = args
  const request = conversation.inputRequests?.find((entry) => entry.id === requestId)

  if (!request || !isOpenInputRequest(request))
    throw new AppError(409, 'decision_already_answered', 'This question is no longer open')
  if (expectedVersion !== undefined && decisionVersion(request) !== expectedVersion)
    throw new AppError(409, 'decision_changed', DECISION_CHANGED_MESSAGE)
  // A secret is typed in its masked card and a connection is made by selecting it: never as text here.
  // An integration question naming nothing to select, e.g. a service Nuphos cannot connect, takes words.
  if (
    (request.category === 'integration' &&
      (Boolean(request.providers?.length) || Boolean(request.credentials?.length))) ||
    (request.category === 'credential' && !credentialChoice(request, args.answer))
  )
    throw new AppError(400, 'decision_not_answerable', 'Answer this question in its own card')
  await assertSealedWords(teamId, ...ownWords(request, args.answer))
  if (expectedVersion !== undefined) {
    await resolveExpectedVersion(
      conversation.sessionId,
      conversation.userId,
      requestId,
      expectedVersion,
    )
  } else if (!(await resolveInputRequest(conversation.sessionId, conversation.userId, requestId))) {
    throw new AppError(409, 'decision_already_answered', 'This question is no longer open')
  }
  const who = {
    displayName: actor.displayName,
    owner: !byAgent && actor.id === conversation.userId,
    agent: byAgent,
  }
  const answer = withHandBack(request, args.answer)
  const asked = await placed(conversation, request)

  // Only the original conversation may see the full card. Related conversations and
  // the model still receive only the excerpt in the notice.
  await wakeAsker(conversation, asked, teamId, actor, answerNotice(asked, answer, who), {
    body: ownBody(asked.body, asked.questions),
    options: asked.questions?.length
      ? asked.questions.map((q) => q.options ?? [])
      : [asked.options ?? []],
  })
  // The asker already has the answer and this is a copy for the chat, so failing it fails nothing.
  try {
    const chat = asked.channelId ?? (await answerChat(conversation))

    if (chat) await recordInChannel(chat, conversation, asked, answer, actor)
  } catch (error) {
    logError('agent.decision.answer_record_failed', error, { session_id: conversation.sessionId })
  }
  await tellAbout(conversation, asked, actor, teamId, (asker) =>
    answerNotice(asked, answer, who, asker),
  )
}

/**
 * The question as asked in the owner's chat with the Bot, the only channel told of it: one asked
 * before that rule may name a channel others read, which is dropped.
 */
async function placed(
  conversation: AgentConversation,
  request: InputRequest,
): Promise<InputRequest> {
  const { channelId, ...unplaced } = request

  return channelId &&
    channelId === (await ownerBotChat(conversation.sessionId, conversation.userId))
    ? request
    : unplaced
}

/**
 * A person dismisses an open question: it is closed and the agent that asked is woken to
 * carry on without it, with the reason when one was given. Refused once it is no longer open.
 */
export async function dismissDecision(args: {
  conversation: AgentConversation
  requestId: string
  actor: { id: string; displayName: string }
  teamId: string
  reason?: string
}): Promise<void> {
  const { conversation, requestId, actor, teamId, reason } = args
  const request = conversation.inputRequests?.find((entry) => entry.id === requestId)

  // An empty reason says nothing.
  await assertSealedWords(teamId, reason || undefined)
  if (
    !request ||
    !(await resolveInputRequest(conversation.sessionId, conversation.userId, requestId))
  )
    throw new AppError(409, 'decision_already_answered', 'This question is no longer open')
  const by = `${JSON.stringify(actor.displayName)}, ${actor.id === conversation.userId ? "this conversation's owner" : 'a teammate'}`

  await wakeAsker(
    conversation,
    await placed(conversation, request),
    teamId,
    actor,
    [
      `Your question (requestId ${request.id}) was dismissed by ${by}: no answer is coming.`,
      ...(reason ? [`Reason: ${JSON.stringify(sealedFor(conversation.sessionId, reason))}`] : []),
      `Question: ${request.question}`,
      'Carry on without it as far as you can and say what you assumed. Do not ask it again unless something has changed.',
    ].join('\n'),
  )
}

/**
 * Wakes the agent that asked with what became of its question, which is
 * already taken: if the agent cannot be told, now or once its turn comes, the
 * question is open again so it can be retried. The turn runs as the member who
 * answered: a teammate's answer acts with their access, never the owner's.
 */
async function wakeAsker(
  conversation: AgentConversation,
  request: InputRequest,
  teamId: string,
  actor: { id: string },
  notice: string,
  answeredCard?: { body?: string; options: string[][] },
) {
  const { startConversationTurn } = await import('./conversation-turn')
  const { run } = await startConversationTurn(
    {
      userId: conversation.userId,
      actorUserId: actor.id,
      teamId,
      targetSessionId: conversation.sessionId,
      messageId: randomUUID(),
      locale: conversation.metadata?.locale ?? 'en-US',
      answers: request,
    },
    conversation,
    notice,
    'agent.resource',
    { ...systemSender(SENDER, 'Nuphos'), ...(answeredCard ? { answeredCard } : {}) },
  ).catch(async (error: unknown) => {
    await reopenInputRequest(conversation.sessionId, conversation.userId, request)
    throw error
  })

  run.catch((error: unknown) => {
    logError('agent.decision.answer_turn_failed', error, { session_id: conversation.sessionId })
  })
}

/**
 * A credential question with options is a choice like any other: one of them, or words, as with
 * Other… (#4029). A secret card, or one with no options, asks for a value, which never enters here.
 */
function credentialChoice(request: InputRequest, answer: DecisionAnswer): boolean {
  if (request.secretName || request.questions?.length || !request.options?.length) return false
  if (answer.questions !== undefined) return false
  const picked = answer.choices ?? []

  if (answer.text !== undefined) return picked.length === 0 && answer.text.trim() !== ''

  return picked.length > 0 && picked.every((choice) => offered(request.options, choice))
}

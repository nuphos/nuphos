import { ownBody, withQuestionsInBody } from '@/lib/agent/tools-skilled/decision-tools'
import { shownQuestion } from '@/lib/secrets/shown-text'
import { queueWebhookEvents } from '@/lib/webhooks/store'

import { closeInputRequest, closeInputRequestsWhere } from './closed-input-requests'
import { agentConversations } from './shared'

import type { ClosedInputRequest } from './closed-input-requests'
import type { SecretField } from '@/lib/agent/tools-skilled/decision-secrets'
import type { CredentialRef } from '@/lib/agent/tools-skilled/decision-credentials'
import type { ExplicitUserDecision } from '@/lib/agent/tools-skilled/types'
import type { WaitingAnswer } from '@/lib/agent/waiting-answers'
import type { ConnectorCard } from '@/lib/byos/connector-grants'

/**
 * A request_user_decision card the owner has to answer, kept on the conversation
 * so an Inbox can list it across sessions. `id` is the card's tool call id. The
 * conversation keeps only open requests: answering, dismissing or withdrawing
 * one moves it to `closedInputRequests`.
 */
export type InputRequest = ExplicitUserDecision & {
  id: string
  /** The secret a `credential` request asks for, so its secure card finds it. */
  secretName?: string
  /** The details a `credential` request asks for in one card, and the site they are entered on. */
  fields?: SecretField[]
  site?: string
  /** The plan (#N) a plan's approval question decides. */
  planId?: string
  /** The owner's chat with the Bot that asked: the answer is recorded there and the agent replies there. */
  channelId?: string
  /** The providers an `integration` request asks to connect, so its Connect card lists them. */
  providers?: string[]
  /** The member's own credentials an `integration` request asks for: only selecting one answers it. */
  credentials?: CredentialRef[]
  /** The linked resources and sub-agent threads it is about: their changes remind the agent of it. */
  about?: string[]
  /** The desktop a `computer` request hands over: its Box, its display and the title its card shows. */
  desktop?: ComputerDesktop
  /** When someone first took that desktop over, for how long they held it. */
  takenOverAt?: Date
  askedAt: Date
  /** When the agent last corrected it with update_user_decision. */
  updatedAt?: Date
  /** Set aside by the owner: out of their Inbox until then, still answerable where it was asked. */
  snoozedUntil?: Date
  /** When it stops mattering: then it is withdrawn unanswered. */
  expiresAt?: Date
  /** Always 'open': clients still filter on it. */
  status: 'open'
} & ConnectorCard

export type ComputerDesktop = { deviceId: string; display: number; title: string }

/** The questions a conversation document keeps for its owner. */
export type ConversationInputRequests = {
  /** The open questions asked through request_user_decision. */
  inputRequests?: InputRequest[]
  /** The latest questions closed, newest last. */
  closedInputRequests?: ClosedInputRequest[]
  /** The site each file a secure card saved was asked for; `local_browser` `fill` enters it nowhere else. */
  secretSites?: { path: string; site: string }[]
  botOnboarding?: 'pending' | 'active' | 'completed' | 'started'
  /** Answered questions whose agent could not run the answer yet. */
  waitingAnswers?: WaitingAnswer[]
}

/**
 * The site a value saved under `name` is for: the one the open requests with
 * that field name. None when no request asks for it, or two disagree.
 */
export function siteAskedFor(
  conversation: ConversationInputRequests,
  name: string,
): string | undefined {
  const sites = new Set(
    openInputRequests(conversation)
      .filter((request) => request.fields?.some((field) => field.name === name))
      .map((request) => request.site),
  )
  const [site] = sites

  return sites.size === 1 ? site : undefined
}

/** Keeps the site a saved file is for. The latest few are enough: the files expire. */
export async function recordSecretSite(
  sessionId: string,
  userId: string,
  entry: { path: string; site: string },
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, userId },
    { $push: { secretSites: { $each: [entry], $slice: -60 } } },
  )
}

/** A new question joins the open ones; it never replaces another open request. */
export async function addInputRequest(
  sessionId: string,
  userId: string,
  request: Omit<InputRequest, 'status'>,
): Promise<void> {
  const entry: InputRequest = { ...request, ...(await shownQuestion(request)), status: 'open' }

  await agentConversations().updateOne(
    { sessionId, userId },
    { $push: { inputRequests: { $each: [entry] } } },
  )
  // The turn usually keeps running, so its end may come long after the question.
  queueWebhookEvents(sessionId, 'session.input_required')
}

/** The agent corrects an open request, but not a connector approval the server wrote. */
export async function updateInputRequest(
  sessionId: string,
  userId: string,
  id: string,
  patch: Partial<
    Pick<ExplicitUserDecision, 'question' | 'body' | 'options' | 'multiSelect' | 'questions'>
  >,
): Promise<boolean> {
  // A card with questions keeps them written out after its body, for older clients.
  if (patch.questions || patch.body !== undefined) {
    const stored = await findInputRequest(sessionId, userId, id)
    const questions = patch.questions ?? stored?.questions

    if (!stored) return false
    if (questions?.length)
      patch = {
        ...patch,
        body: withQuestionsInBody({
          body: patch.body ?? ownBody(stored.body, stored.questions),
          questions,
        }),
      }
  }
  const shown = { ...patch, ...(await shownQuestion(patch)), updatedAt: new Date() }
  const set = Object.fromEntries(
    Object.entries(shown).map(([field, value]) => [`inputRequests.$.${field}`, value]),
  )
  const result = await agentConversations().updateOne(
    { sessionId, userId, inputRequests: { $elemMatch: { id, connectorChange: null } } },
    { $set: set },
  )

  return result.matchedCount > 0
}

/** The conversation's open requests, oldest first, but those a queued message answers. */
export async function listOpenInputRequests(
  sessionId: string,
  userId: string,
  answering: ReadonlySet<string> = new Set(),
): Promise<InputRequest[]> {
  const conversation = await agentConversations().findOne(
    { sessionId, userId },
    { projection: { inputRequests: 1 } },
  )

  return conversation ? openInputRequests(conversation, answering) : []
}

/**
 * What a wake from a linked resource or sub-agent thread tells the agent about
 * the open questions it asked about that resource or thread; empty when none.
 */
export function relatedQuestionsNote(
  conversation: ConversationInputRequests,
  ref: string,
  what: string,
): string {
  const related = openInputRequests(conversation).filter((request) => request.about?.includes(ref))

  if (!related.length) return ''
  const list = related
    .map((request) => `- ${request.id}: ${JSON.stringify(request.question)}`)
    .join('\n')

  return `\n\nYour open questions about this ${what}:\n${list}\nIf this answers one or makes it moot, withdraw it with withdraw_user_decision or correct it with update_user_decision.`
}

/** One open request, by its id. */
export async function findInputRequest(
  sessionId: string,
  userId: string,
  id: string,
): Promise<InputRequest | undefined> {
  const conversation = await agentConversations().findOne(
    { sessionId, userId, 'inputRequests.id': id },
    { projection: { 'inputRequests.$': 1 } },
  )

  return conversation?.inputRequests?.[0]
}

/** An answer, dismissal or withdrawal takes the request off the list; false when it was not on it. */
export async function resolveInputRequest(
  sessionId: string,
  userId: string,
  id: string,
): Promise<boolean> {
  return closeInputRequest({ sessionId, userId, 'inputRequests.id': id }, id, 'answered')
}

/**
 * The agent withdraws a request it asked, or one `about` its conversation: that
 * conversation acts on the answer, so it may let the approval lapse, though only
 * the asker corrects the card. False when neither has it open.
 */
export async function withdrawInputRequest(
  sessionId: string,
  userId: string,
  id: string,
): Promise<boolean> {
  return closeInputRequest(
    {
      userId,
      'inputRequests.id': id,
      $or: [{ sessionId }, { inputRequests: { $elemMatch: { id, about: sessionId } } }],
    },
    id,
    'withdrawn',
  )
}

/** Withdraws every request past its `expiresAt`, as withdraw_user_decision would. */
export async function withdrawExpiredInputRequests(now = new Date()): Promise<void> {
  await closeInputRequestsWhere(
    { 'inputRequests.expiresAt': { $lte: now } },
    (request) => Boolean(request.expiresAt && request.expiresAt <= now),
    'withdrawn',
  )
}

/**
 * The owner sets an open request aside until `until`, or brings it back with
 * null. The agent is not told. False when it is not open.
 */
export async function snoozeInputRequest(
  sessionId: string,
  userId: string,
  id: string,
  until: Date | null,
): Promise<boolean> {
  const field = 'inputRequests.$.snoozedUntil'
  const result = await agentConversations().updateOne(
    { sessionId, userId, inputRequests: { $elemMatch: { id, status: 'open' } } },
    until ? { $set: { [field]: until } } : { $unset: { [field]: '' } },
  )

  return result.matchedCount > 0
}

/** An answer whose agent could not be told: the question goes back on the list. */
export async function reopenInputRequest(sessionId: string, userId: string, request: InputRequest) {
  await agentConversations().updateOne(
    { sessionId, userId, 'inputRequests.id': { $ne: request.id } },
    {
      $push: { inputRequests: { $each: [request] } },
      $pull: { closedInputRequests: { id: request.id } },
    },
  )
}

/** A plan decided anywhere (its card, the Plans page, Slack) is no longer asked about. */
export async function resolvePlanInputRequests(sessionId: string, planId: string): Promise<void> {
  await closeInputRequestsWhere(
    { sessionId, 'inputRequests.planId': planId },
    (request) => request.planId === planId,
    'answered',
  )
}

/** Matches a conversation with any open request. */
export const OPEN_INPUT_REQUEST_FILTER = { 'inputRequests.status': 'open' }

/**
 * Every open request, oldest first. A request a queued message answers
 * (`answering`, from the session queue) waits on no one.
 */
export function openInputRequests(
  conversation: ConversationInputRequests,
  answering: ReadonlySet<string> = new Set(),
): InputRequest[] {
  return (conversation.inputRequests ?? [])
    .filter((request) => request.status === 'open' && !answering.has(request.id))
    .sort((a, b) => new Date(a.askedAt).getTime() - new Date(b.askedAt).getTime())
}

/** Setup preferences stay answerable in chat without becoming work attention. */
export function attentionInputRequests(conversation: ConversationInputRequests): InputRequest[] {
  const settingUp =
    conversation.botOnboarding === 'pending' || conversation.botOnboarding === 'active'

  return openInputRequests(conversation).filter(
    (request) => !settingUp || request.category !== 'preference',
  )
}

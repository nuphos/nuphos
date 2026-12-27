import { sealText } from '../vault/conversation.ts'

import { callJson, teamQuery } from './http.ts'

export async function resolveDecision(
  sessionId: string,
  toolCallId: string,
  teamId?: string,
  resolution: 'answered' | 'dismissed' = 'answered',
  reason?: string,
): Promise<{ ok: boolean; resolved: boolean }> {
  return callJson(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(toolCallId)}/resolve${teamQuery(teamId)}`,
    { resolution, ...(reason ? { reason: await sealText(teamId, sessionId, reason) } : {}) },
  )
}

/** The owner allows or rejects a tool call their conversation's turn waits on, outside its panel. */
export function decideToolApproval(
  sessionId: string,
  toolCallId: string,
  teamId: string | undefined,
  decision: 'allow' | 'reject',
): Promise<{ ok: boolean }> {
  return callJson(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/tool-approvals/${encodeURIComponent(toolCallId)}${teamQuery(teamId)}`,
    { decision },
  )
}

/** The owner sets an open question aside until `until` (ISO), or brings it back with null. */
export function snoozeDecision(
  sessionId: string,
  requestId: string,
  teamId: string | undefined,
  until: string | null,
): Promise<{ ok: boolean; snoozedUntil: string | null }> {
  return callJson(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(requestId)}/snooze${teamQuery(teamId)}`,
    { until },
  )
}

/** A person's answer to a question: the server wakes the asking agent with it; no message is sent. */
export type DecisionAnswer = {
  choices?: string[]
  text?: string
  questions?: { choices?: string[]; text?: string }[]
  /** Given in the Inbox: its record in the chat says so. */
  answeredIn?: 'inbox'
}

/** Typed words leave an encrypted team's device sealed for the conversation that asked. */
export async function answerDecision(
  sessionId: string,
  requestId: string,
  teamId: string | undefined,
  answer: DecisionAnswer,
): Promise<{ ok: boolean }> {
  const seal = async <T extends { text?: string }>(said: T): Promise<T> =>
    said.text ? { ...said, text: await sealText(teamId, sessionId, said.text) } : said
  const questions = answer.questions && (await Promise.all(answer.questions.map(seal)))

  return callJson(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(requestId)}/answer${teamQuery(teamId)}`,
    { ...(await seal(answer)), ...(questions ? { questions } : {}) },
  )
}

import { createHash } from 'node:crypto'

import { AppError } from '@/lib/errors'

import { closeInputRequest } from './db/closed-input-requests'
import { agentConversations } from './db/shared'

import type { InputRequest } from './db/pending-decision'

export const DECISION_CHANGED_MESSAGE =
  'This question changed after it was read. Check it again for its current version, then answer it.'

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value === null) return 'null'
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
    const fields = entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(',')

    return `{${fields}}`
  }

  return JSON.stringify(value) ?? 'null'
}

/** A deterministic hash of the card's visible content, for version-checked answers. */
export function decisionVersion(request: InputRequest): string {
  const source = {
    category: request.category,
    question: request.question,
    body: request.body ?? null,
    options: request.options ?? null,
    multiSelect: request.multiSelect === true,
    questions: request.questions ?? null,
    files: request.files ?? null,
  }

  return createHash('sha256').update(stableJson(source)).digest('base64url')
}

function decisionVersionFilter(request: InputRequest): Record<string, unknown> {
  return {
    category: request.category,
    question: request.question,
    body: request.body ?? null,
    options: request.options ?? null,
    multiSelect: request.multiSelect === true ? true : { $in: [false, null] },
    questions: request.questions ?? null,
    files: request.files ?? null,
  }
}

/** Whether a question is still open and not past its expiry. */
export function isOpenInputRequest(
  request: InputRequest | undefined,
  now = Date.now(),
): request is InputRequest {
  if (!request || request.status !== 'open') return false

  return !(request.expiresAt && new Date(request.expiresAt).getTime() <= now)
}

export type VersionedResolveResult = 'resolved' | 'changed' | 'not_open'

/** Atomically closes an open request only when its content still matches `expectedVersion`. */
export async function resolveInputRequestIfVersion(
  sessionId: string,
  userId: string,
  id: string,
  expectedVersion: string,
): Promise<VersionedResolveResult> {
  const current = await agentConversations().findOne(
    { sessionId, userId },
    { projection: { inputRequests: 1 } },
  )
  const request = current?.inputRequests?.find((entry) => entry.id === id)

  if (!isOpenInputRequest(request)) return 'not_open'
  if (decisionVersion(request) !== expectedVersion) return 'changed'
  const closed = await closeInputRequest(
    {
      sessionId,
      userId,
      inputRequests: {
        $elemMatch: { id, status: 'open', ...decisionVersionFilter(request) },
      },
    },
    id,
    'answered',
  )

  if (closed) return 'resolved'
  const after = await agentConversations().findOne(
    { sessionId, userId },
    { projection: { inputRequests: 1 } },
  )
  const remaining = after?.inputRequests?.find((entry) => entry.id === id)

  return isOpenInputRequest(remaining) ? 'changed' : 'not_open'
}

/** Resolves a version-checked answer, refusing with its distinct closed or changed error. */
export async function resolveExpectedVersion(
  sessionId: string,
  userId: string,
  requestId: string,
  expectedVersion: string,
): Promise<void> {
  const resolved = await resolveInputRequestIfVersion(sessionId, userId, requestId, expectedVersion)

  if (resolved === 'not_open')
    throw new AppError(409, 'decision_already_answered', 'This question is no longer open')
  if (resolved === 'changed') throw new AppError(409, 'decision_changed', DECISION_CHANGED_MESSAGE)
}

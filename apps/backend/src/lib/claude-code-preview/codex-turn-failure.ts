import { claudeNotice } from './openab-acp-errors'
import { plainTurnFailure } from './plain-failure'

import type { UIMessage } from 'ai'

const GENERIC_FAILURE = 'The model provider ended this turn with an error.'
/**
 * Codex's 404/405 from `<base URL>/responses`: the provider does not serve the Responses API,
 * the only one Codex speaks, or the base URL already names an endpoint. Not an unknown model.
 */
const NO_RESPONSES_API = /^unexpected status 40[45] [^\n]*, url: (\S+\/responses)(?=[,\s]|$)/u

/**
 * A Codex turn the provider failed (a policy refusal, a provider error). The
 * pinned codex-acp adapter reports it as one final `${message}\n\n` text chunk
 * and still answers `end_turn`; only the thread's `systemError` state marks it.
 */
export class CodexTurnFailedError extends Error {
  constructor(readonly notice: string) {
    super(notice.trim() || GENERIC_FAILURE)
    this.name = 'CodexTurnFailedError'
  }

  get userMessage(): string {
    const notice = this.notice.trim()
    const match = NO_RESPONSES_API.exec(notice)
    // The model is named in the body, before the URL; a host such as modelscope is not one.
    const url =
      match && !/\bmodel/iu.test(notice.slice(0, notice.lastIndexOf(', url: '))) && match[1]

    if (url)
      return `This provider doesn’t serve the OpenAI Responses API that Codex needs (${url}). Give Codex’s custom provider a base URL that does, such as https://api.example.com/v1, or use this provider with another agent.`

    return notice ? `The model provider stopped this turn: ${notice}` : GENERIC_FAILURE
  }
}

/** Removes the adapter's failure notice from the answer text it was streamed into. */
export function withoutFailureNotice(text: string, error: unknown): string {
  // Claude Code also streams the notice of a failure it gave up on; the interruption line that
  // says it plainly replaces it.
  const notice =
    error instanceof CodexTurnFailedError
      ? error.notice
      : plainTurnFailure(error) && claudeNotice(error)

  if (!notice) return text
  const trimmed = text.trimEnd()

  return trimmed.endsWith(notice.trimEnd()) ? trimmed.slice(0, -notice.trimEnd().length) : text
}

export function partsWithoutFailureNotice(
  parts: UIMessage['parts'],
  error: unknown,
): UIMessage['parts'] {
  const last = parts.at(-1)

  if (last?.type !== 'text') return parts
  const text = withoutFailureNotice(last.text, error)

  if (text === last.text) return parts

  return text ? [...parts.slice(0, -1), { ...last, text }] : parts.slice(0, -1)
}

export { withoutEmptyTurnSentinel } from './empty-turn'

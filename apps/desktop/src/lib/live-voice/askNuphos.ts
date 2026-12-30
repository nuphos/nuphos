import { ipcErrorMessage } from '../../api/errors.ts'
import { isDecisionToolName } from '../inputRequestRefresh.ts'
import { redactedException } from '../secretRedaction.ts'

import type { AgentInputRequest } from '../../api/agent-types.ts'
import type { FunctionCall, FunctionResponse } from './protocol.ts'

/** About what the voice model can say in a minute or two; the rest stays in the chat. */
export const SPOKEN_CHARS = 1_800
/** The backend records a question shortly after the tool's result frame. */
const RECORDED_AFTER_MS = 1_000
const IN_CHAT = 'The full answer is in the chat.'

/** The conversation the call talks to. */
export type AgentLink = {
  /** Starts a turn with `text` as the caller's message; its events carry `streamId`. */
  start(streamId: string, text: string): Promise<void>
  onEvent(listener: (streamId: string, event: unknown) => void): () => void
  openQuestions(): Promise<AgentInputRequest[]>
}

type Run = {
  call: FunctionCall
  /** Text since the agent's last tool call, and the last such stretch that had any. */
  text: string
  answer: string
  outcome?: Record<string, unknown>
  decisions: Set<string>
  /** Question lookups the result waits for, so a question is never told after the answer. */
  lookups: Promise<void>[]
}

/**
 * Markdown as the voice model should read it: code and tables left to the chat,
 * no markup, cut at a sentence once it runs past `limit`.
 */
export function spoken(markdown: string, limit = SPOKEN_CHARS): string {
  const plain = markdown
    .replaceAll(/```[\s\S]*?```/g, ' (code in the chat) ')
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replaceAll(/\]\([^)]*\)/g, '')
    .split('\n')
    .filter((line) => !line.includes('|') || !/^[\s:|-]+$/.test(line))
    .map((line) => line.replace(/^ *(?:[-*+>]|#+) /, ''))
    .join('\n')
    .replaceAll(/[*`|[\]]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()

  if (plain.length <= limit) return plain
  const cut = plain.slice(0, limit)
  const end = Math.max(...['. ', '? ', '! ', '。'].map((stop) => cut.lastIndexOf(stop)))

  return `${end > limit / 2 ? cut.slice(0, end + 1) : cut} …`
}

/** Where the diagnostics start that `formatAgentSseError` and its siblings put after the reason. */
const DIAGNOSTICS = /(?:^|\n)(?:requestId|upstreamStatus|context)=/

/**
 * Why a request failed, as the voice model gets it. The model runs at Google and may
 * say it aloud, so it gets the reason only, redacted as an error report is.
 */
export function failure(error: unknown): { error: string } {
  // Unwrapped before redacting: a failed IPC call carries the backend's error as JSON.
  const reason = error instanceof Error ? ipcErrorMessage(error, '') : error

  return { error: redactedException(reason).message.split(DIAGNOSTICS)[0] || 'The request failed.' }
}

/**
 * Hands each `ask_nuphos` call to the conversation's agent as the caller's message
 * and answers the call when the agent's turn ends, with what it last said. A
 * question the agent opens meanwhile is told at once, and the call stays open for
 * the answer. A cancelled call still runs: the agent may already be acting on it.
 */
export function createAskNuphos(
  link: AgentLink,
  respond: (response: FunctionResponse) => void,
  newId: () => string = () => crypto.randomUUID(),
) {
  const runs = new Map<string, Run>()
  const cancelled = new Set<string>()
  const stop = link.onEvent((streamId, event) => {
    const run = runs.get(streamId)

    if (run) step(streamId, run, event as { type?: unknown; data?: unknown; error?: unknown })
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

  function finish(streamId: string, run: Run, response: Record<string, unknown>) {
    if (!runs.delete(streamId)) return
    void Promise.all(run.lookups).then(() => reply(run, response))
  }

  function step(
    streamId: string,
    run: Run,
    event: { type?: unknown; data?: unknown; error?: unknown },
  ) {
    if (event.type === 'sse' && event.data && typeof event.data === 'object')
      frame(run, event.data as Record<string, unknown>)
    else if (event.type === 'queued')
      finish(streamId, run, {
        result: 'The agent is still busy with earlier work; this request runs after it.',
        details: IN_CHAT,
      })
    else if (event.type === 'error') finish(streamId, run, failure(event.error))
    else if (event.type === 'aborted')
      finish(streamId, run, { error: 'The request was stopped in the chat.' })
    else if (event.type === 'end')
      finish(
        streamId,
        run,
        run.outcome ?? { error: "The agent's turn ended before it finished.", details: IN_CHAT },
      )
  }

  function frame(run: Run, data: Record<string, unknown>) {
    const { type, toolCallId, toolName } = data

    if (type === 'text-delta') {
      run.text +=
        [data.delta, data.text, data.content, data.textDelta].find(
          (value): value is string => typeof value === 'string',
        ) ?? ''
    } else if (type === 'tool-input-start' || type === 'tool-input-available') {
      // A runtime's call comes only as available; other tools send both.
      if (run.text.trim()) run.answer = run.text
      run.text = ''
      if (typeof toolCallId === 'string' && isDecisionToolName(toolName))
        run.decisions.add(toolCallId)
    } else if (
      (type === 'tool-output-available' || type === 'tool-output-error') &&
      typeof toolCallId === 'string' &&
      run.decisions.delete(toolCallId)
    ) {
      // The question is filed under the id in the result: a runtime's call has its own id.
      const { requestId } = (data.output ?? {}) as { requestId?: unknown }

      if (typeof requestId === 'string') run.lookups.push(tellQuestion(run, requestId))
    } else if (type === 'atlas-turn-complete') {
      run.outcome = { result: spoken(run.text.trim() ? run.text : run.answer), details: IN_CHAT }
    } else if (type === 'atlas-turn-paused') {
      run.outcome = { error: `The agent stopped: ${String(data.reason)}.`, details: IN_CHAT }
    } else if (type === 'error') {
      run.outcome = failure(data.errorText)
    }
  }

  async function tellQuestion(run: Run, requestId: string) {
    await new Promise((resolve) => setTimeout(resolve, RECORDED_AFTER_MS))
    const questions = await link.openQuestions().catch(() => [])
    const asked = questions.find((q) => q.id === requestId)

    if (asked)
      reply(
        run,
        {
          needs_input: asked.question,
          ...(asked.options?.length ? { options: asked.options } : {}),
          details: 'The question is waiting in the chat.',
        },
        true,
      )
  }

  return {
    ask(calls: FunctionCall[]) {
      for (const call of calls) {
        const request = typeof call.args.request === 'string' ? call.args.request.trim() : ''

        if (call.name !== 'ask_nuphos' || !request) {
          respond({ id: call.id, name: call.name, response: { error: 'Unknown request.' } })
          continue
        }
        const streamId = newId()
        const run: Run = { call, text: '', answer: '', decisions: new Set(), lookups: [] }

        runs.set(streamId, run)
        link.start(streamId, request).catch((error: unknown) => {
          finish(streamId, run, failure(error))
        })
      }
    },
    cancel(ids: string[]) {
      for (const id of ids) cancelled.add(id)
    },
    close() {
      stop()
      runs.clear()
    },
  }
}

export type AskNuphos = ReturnType<typeof createAskNuphos>

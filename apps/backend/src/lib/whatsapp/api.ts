// Client for the WhatsApp third-party Agent API: one API key per agent, updates
// by long poll (there is no webhook), replies by POST. The key goes in the
// Authorization header only; it is never part of a URL, a log line or an error.
import { config } from '@/config'
import { shownText } from '@/lib/secrets/shown-text'

const BASE_URL = config.byos.whatsapp.apiBaseUrl ?? 'https://api.whatsapp.com/agent/v1'
const SEND_LIMIT = 12 // Messages per minute, per agent.
const SEND_WINDOW_MS = 60_000
const MAX_TEXT = 4096

export type WhatsAppText = { from: string; id: string; text: string }

export type WhatsAppUpdates = { messages: WhatsAppText[]; nextOffset?: string }

export type WhatsAppFailure =
  | 'invalid_token' // 401, or API error code 100 / 190: the key is revoked.
  | 'conflict' // 409 / 1752041: another poller holds this agent.
  | 'rate_limited' // 429
  | 'unavailable' // 5xx or the network.

export class WhatsAppError extends Error {
  constructor(
    readonly failure: WhatsAppFailure,
    readonly status?: number,
  ) {
    super(
      status
        ? `WhatsApp agent API: ${failure} (${String(status)})`
        : `WhatsApp agent API: ${failure}`,
    )
  }
}

export type WhatsAppClientOptions = {
  token: string
  baseUrl?: string
  fetch?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

type ApiBody = {
  error?: { code?: number }
  entry?: { changes?: { value?: { messages?: unknown[] } }[] }[]
  next_offset?: string | number
}

function failureOf(status: number, body: ApiBody | null): WhatsAppFailure {
  const code = body?.error?.code

  if (status === 401 || code === 100 || code === 190) return 'invalid_token'
  if (status === 409 || code === 1752041) return 'conflict'
  if (status === 429) return 'rate_limited'

  return 'unavailable'
}

// Only plain text from the sender is read; every other message type is dropped.
function parseMessages(body: ApiBody): WhatsAppText[] {
  const found: WhatsAppText[] = []

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const raw of change.value?.messages ?? []) {
        const m = raw as { from?: unknown; id?: unknown; type?: unknown; text?: { body?: unknown } }

        if (
          m.type === 'text' &&
          typeof m.from === 'string' &&
          typeof m.id === 'string' &&
          typeof m.text?.body === 'string' &&
          m.text.body.trim()
        ) {
          found.push({ from: m.from, id: m.id, text: m.text.body })
        }
      }
    }
  }

  return found
}

export function splitText(text: string): string[] {
  const chunks: string[] = []

  for (let i = 0; i < text.length; i += MAX_TEXT) chunks.push(text.slice(i, i + MAX_TEXT))

  return chunks
}

export function createWhatsAppClient(options: WhatsAppClientOptions) {
  const { token, baseUrl = BASE_URL, fetch: doFetch = fetch, now = Date.now } = options
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const sent: number[] = []

  // The agent may send 12 messages a minute; waiting here beats being refused.
  async function takeSendSlot(): Promise<void> {
    for (;;) {
      const t = now()

      while (sent.length > 0 && t - sent[0]! >= SEND_WINDOW_MS) sent.shift()
      if (sent.length < SEND_LIMIT) {
        sent.push(t)

        return
      }
      await sleep(SEND_WINDOW_MS - (t - sent[0]!))
    }
  }

  async function call(
    path: string,
    init: RequestInit,
  ): Promise<{ status: number; body: ApiBody | null }> {
    let res: Response

    try {
      res = await doFetch(`${baseUrl}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      })
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
      throw new WhatsAppError('unavailable')
    }
    const body = (await res.json().catch(() => null)) as ApiBody | null

    if (!res.ok) throw new WhatsAppError(failureOf(res.status, body), res.status)

    return { status: res.status, body }
  }

  return {
    /** One long poll. An empty poll (204) returns no messages and no offset. */
    async poll(args: {
      offset?: string
      timeoutSec?: number
      signal?: AbortSignal
    }): Promise<WhatsAppUpdates> {
      const query = new URLSearchParams({ limit: '100', timeout: String(args.timeoutSec ?? 25) })

      if (args.offset) query.set('offset', args.offset)
      const { status, body } = await call(`/updates?${query}`, { signal: args.signal })

      if (status === 204 || !body) return { messages: [] }

      return {
        messages: parseMessages(body),
        ...(body.next_offset !== undefined ? { nextOffset: String(body.next_offset) } : {}),
      }
    },

    /** Sends `text` to `to`, in as many messages as its length needs. */
    async sendText(to: string, text: string): Promise<void> {
      for (const chunk of splitText(await shownText(text))) {
        await takeSendSlot()
        await call('/messages', {
          method: 'POST',
          body: JSON.stringify({ to, type: 'text', text: { body: chunk } }),
        })
      }
    },
  }
}

export type WhatsAppClient = ReturnType<typeof createWhatsAppClient>

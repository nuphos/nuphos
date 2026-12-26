// Client for the Telegram Bot API. The bot token is part of every URL path, so it
// is only ever used to build the request: it never reaches a log line or an error.
import { config } from '@/config'
import { shownText } from '@/lib/secrets/shown-text'

const BASE_URL = config.byos.telegram.apiBaseUrl ?? 'https://api.telegram.org'

export const MAX_TEXT = 4096

export type TelegramFailure =
  | 'invalid_token' // 401 / 404: the token is wrong or revoked.
  | 'forbidden' // 403: the bot was removed from the chat or blocked.
  | 'rate_limited' // 429
  | 'rejected' // Another 4xx: the request itself was refused.
  | 'unavailable' // 5xx or the network.

export class TelegramError extends Error {
  constructor(
    readonly failure: TelegramFailure,
    readonly status?: number,
    readonly description?: string,
  ) {
    super(
      status ? `Telegram Bot API: ${failure} (${String(status)})` : `Telegram Bot API: ${failure}`,
    )
  }
}

export type TelegramBotInfo = { id: number; username: string; name: string }

export type DeliveryProgress = { sent: number[]; save: (ids: number[]) => Promise<void> }

export type TelegramClientOptions = { token: string; baseUrl?: string; fetch?: typeof fetch }

type ApiBody = { ok?: boolean; result?: unknown; error_code?: number; description?: string }

function failureOf(status: number): TelegramFailure {
  if (status === 401 || status === 404) return 'invalid_token'
  if (status === 403) return 'forbidden'
  if (status === 429) return 'rate_limited'
  if (status >= 500) return 'unavailable'

  return 'rejected'
}

export function splitText(text: string): string[] {
  const chunks: string[] = []
  let i = 0

  while (i < text.length) {
    let end = Math.min(i + MAX_TEXT, text.length)
    const last = text.charCodeAt(end - 1)

    // Never cut between the halves of a surrogate pair.
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1
    chunks.push(text.slice(i, end))
    i = end
  }

  return chunks
}

export function createTelegramClient(options: TelegramClientOptions) {
  const { token, baseUrl = BASE_URL, fetch: doFetch = fetch } = options

  async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    let res: Response

    try {
      res = await doFetch(`${baseUrl}/bot${token}/${method}`, {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      })
    } catch {
      // The cause may carry the URL, and the URL carries the token.
      throw new TelegramError('unavailable')
    }
    const body = (await res.json().catch(() => null)) as ApiBody | null

    if (!res.ok || !body?.ok) {
      const status = res.ok ? (body?.error_code ?? 502) : res.status

      throw new TelegramError(failureOf(status), status, body?.description)
    }

    return body.result as T
  }

  return {
    async getMe(): Promise<TelegramBotInfo> {
      const me = await call<{ id: number; username?: string; first_name?: string }>('getMe')

      return { id: me.id, username: me.username ?? '', name: me.first_name ?? me.username ?? '' }
    },

    /** Only the update kinds Nuphos reads are delivered, each with the shared secret header. */
    async setWebhook(url: string, secretToken: string): Promise<void> {
      await call('setWebhook', {
        url,
        secret_token: secretToken,
        allowed_updates: ['message', 'my_chat_member'],
        drop_pending_updates: false,
      })
    },

    async deleteWebhook(): Promise<void> {
      await call('deleteWebhook', { drop_pending_updates: false })
    },

    /** Plain text only (no parse_mode), in as many messages as its length needs. Returns the ids. */
    async sendText(
      args: {
        chatId: string
        text: string
        threadId?: number
        replyToMessageId?: number
      },
      progress?: DeliveryProgress,
    ): Promise<number[]> {
      const ids = [...(progress?.sent ?? [])]
      const chunks = splitText(await shownText(args.text))

      for (const [i, chunk] of chunks.entries()) {
        if (i < ids.length) continue
        const sent = await call<{ message_id: number }>('sendMessage', {
          chat_id: args.chatId,
          text: chunk,
          ...(args.threadId ? { message_thread_id: args.threadId } : {}),
          ...(args.replyToMessageId && i === 0
            ? {
                reply_parameters: {
                  message_id: args.replyToMessageId,
                  allow_sending_without_reply: true,
                },
              }
            : {}),
        })

        ids.push(sent.message_id)
        if (i + 1 < chunks.length) await progress?.save([...ids])
      }

      return ids
    },
  }
}

export type TelegramClient = ReturnType<typeof createTelegramClient>

// Client for the Telegram Bot API. The bot token is part of every URL path, so it
// is only ever used to build the request: it never reaches a log line or an error.
import { config } from '@/config'
import { readBoundedBody } from '@/lib/agent/inbound-files'

const BASE_URL = config.byos.telegram.apiBaseUrl ?? 'https://api.telegram.org'

export const MAX_TEXT = 4096
/** What the Bot API lets a bot download, and send as a photo or as a document. */
export const MAX_DOWNLOAD_BYTES = 20_000_000
export const MAX_PHOTO_BYTES = 10_000_000
export const MAX_DOCUMENT_BYTES = 50_000_000
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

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

  async function call<T>(
    method: string,
    params: Record<string, unknown> | FormData = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    let res: Response

    try {
      res = await doFetch(`${baseUrl}/bot${token}/${method}`, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        // A form sets its own multipart boundary.
        ...(params instanceof FormData
          ? { body: params }
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) }),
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
      const chunks = splitText(args.text)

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

    /** Where a file a person sent lives, or null when it is too large for a bot to read. */
    async getFile(fileId: string): Promise<{ path: string } | null> {
      const file = await call<{ file_path?: string; file_size?: number }>('getFile', {
        file_id: fileId,
      })

      if (!file.file_path || (file.file_size ?? 0) > MAX_DOWNLOAD_BYTES) return null

      return { path: file.file_path }
    },

    /** The file's bytes, or null when it is empty or over the cap. The URL carries the token. */
    async downloadFile(path: string): Promise<Uint8Array | null> {
      let res: Response

      try {
        res = await doFetch(`${baseUrl}/file/bot${token}/${path}`, {
          signal: AbortSignal.timeout(60_000),
        })
      } catch {
        throw new TelegramError('unavailable')
      }
      if (!res.ok) throw new TelegramError(failureOf(res.status), res.status)

      return await readBoundedBody(res, MAX_DOWNLOAD_BYTES)
    },

    /**
     * One file as a photo (a small jpeg, png or webp, so it previews) or as a document.
     * Returns the message id.
     */
    async sendFile(args: {
      chatId: string
      fileName: string
      contentType?: string | null
      bytes: Uint8Array
      threadId?: number
      replyToMessageId?: number
    }): Promise<number> {
      const type = args.contentType?.split(';')[0]?.trim().toLowerCase() ?? ''
      const asPhoto = PHOTO_TYPES.has(type) && args.bytes.byteLength <= MAX_PHOTO_BYTES

      if (args.bytes.byteLength > MAX_DOCUMENT_BYTES)
        throw new TelegramError('rejected', 413, 'File is too large for a bot to send')
      const build = (field: 'photo' | 'document') => {
        const form = new FormData()

        form.set('chat_id', args.chatId)
        if (args.threadId) form.set('message_thread_id', String(args.threadId))
        if (args.replyToMessageId)
          form.set(
            'reply_parameters',
            JSON.stringify({
              message_id: args.replyToMessageId,
              allow_sending_without_reply: true,
            }),
          )
        form.set(
          field,
          new Blob([args.bytes.slice().buffer as ArrayBuffer], type ? { type } : {}),
          args.fileName,
        )

        return form
      }
      const document = () =>
        call<{ message_id: number }>('sendDocument', build('document'), 120_000)
      // A photo is also refused for its dimensions (their sum over 10,000 or a ratio over 20),
      // which are not read here: the same bytes then go as a document.
      const sent = asPhoto
        ? await call<{ message_id: number }>('sendPhoto', build('photo'), 120_000).catch(
            (error: unknown) => {
              if (error instanceof TelegramError && error.failure === 'rejected') return document()
              throw error
            },
          )
        : await document()

      return sent.message_id
    },
  }
}

export type TelegramClient = ReturnType<typeof createTelegramClient>

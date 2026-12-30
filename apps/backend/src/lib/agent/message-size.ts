import { AppError } from '@/lib/errors'

// What a send can store: its message becomes one Mongo document, capped at 16 MB of UTF-8. A
// waiting message (inline photos included) sits in Redis until then.
const MAX_MESSAGE_BYTES = 12_000_000

/** The one limit on what a person sends, in a Task or a channel. */
export function assertMessageFits(message: unknown) {
  if (Buffer.byteLength(JSON.stringify(message)) > MAX_MESSAGE_BYTES)
    throw new AppError(413, 'message_too_large', 'This message is too large to send')
}

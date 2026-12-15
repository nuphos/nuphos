import { downloadSlackFile } from '@/lib/slack/api'
import {
  MAX_HISTORY_FILE_BYTES,
  MAX_SLACK_ATTACHMENT_BYTES,
  slackFileName,
} from '@/routes/slack/attachments'

import type { InboundFile } from '@/lib/agent/inbound-files'
import type { SlackFileRef } from '@/routes/slack/types'

// A history page is bounded in file count as well as in bytes.
const MAX_HISTORY_FILES = 10

type SlackMessage = Record<string, unknown>

/** A Slack file without its Slack URLs, which open only with the bot token, which stays here. */
function listSlackFile(ref: SlackFileRef) {
  return {
    ...(ref.id ? { id: ref.id } : {}),
    name: slackFileName(ref),
    ...(ref.mimetype ? { mimetype: ref.mimetype } : {}),
    ...(ref.size !== undefined ? { size: ref.size } : {}),
  }
}

/** A message shared into another carries its files, and their URLs, in attachments[].files. */
function listAttachmentFiles(message: SlackMessage): SlackMessage {
  const attachments = Array.isArray(message.attachments)
    ? (message.attachments as SlackMessage[])
    : []

  if (!attachments.some((attachment) => Array.isArray(attachment.files))) return message

  return {
    ...message,
    attachments: attachments.map((attachment) =>
      Array.isArray(attachment.files)
        ? { ...attachment, files: (attachment.files as SlackFileRef[]).map(listSlackFile) }
        : attachment,
    ),
  }
}

/**
 * A page of channel history whose files are listed by name, type and size, for
 * a reader that did not ask for them. An agent fetching a Slack URL gets a 403,
 * so they go, with a note that files: true fetches the files with the token.
 */
export function listSlackHistoryFiles(messages: SlackMessage[]): {
  messages: SlackMessage[]
  note?: string
} {
  const listed = messages.map((message) => {
    const shared = listAttachmentFiles(message)

    return Array.isArray(message.files)
      ? { ...shared, files: (message.files as SlackFileRef[]).map(listSlackFile) }
      : shared
  })

  if (listed.every((message, index) => message === messages[index])) return { messages }

  return {
    messages: listed,
    note: 'Files are listed without their Slack URLs, which only the Nuphos app can open. To look at them, call again with files: true on a page narrowed to the messages you need.',
  }
}

/**
 * Fetches the files on a page of channel history with the bot token and hands
 * the bytes to `place`, which returns where each one landed. Every message's
 * `files` becomes a short list of local paths: the Slack URLs it replaces are
 * useless without the token, which stays here. A file that cannot be fetched
 * says why instead of failing the page.
 */
export async function placeSlackHistoryFiles(
  token: string,
  messages: SlackMessage[],
  place: (files: InboundFile[]) => Promise<string[]>,
): Promise<SlackMessage[]> {
  const fetched: InboundFile[] = []
  // `at` is the file's place in `fetched`, and so in what `place` returns.
  const slots: { id?: string; name: string; at?: number; error?: string }[][] = []
  let bytesLeft = MAX_HISTORY_FILE_BYTES

  for (const message of messages) {
    const refs = Array.isArray(message.files) ? (message.files as SlackFileRef[]) : []
    const entries: (typeof slots)[number] = []

    for (const ref of refs) {
      const entry: (typeof entries)[number] = { id: ref.id, name: slackFileName(ref) }

      entries.push(entry)
      if (!ref.url_private) {
        entry.error = 'Slack did not share this file with the Nuphos app.'
        continue
      }
      if (fetched.length >= MAX_HISTORY_FILES || bytesLeft <= 0) {
        entry.error = 'Not fetched: this call reached its file limit. Read a narrower page.'
        continue
      }
      const file = await downloadSlackFile({
        token,
        urlPrivate: ref.url_private,
        maxBytes: Math.min(MAX_SLACK_ATTACHMENT_BYTES, bytesLeft),
      }).catch(() => null)

      if (!file) {
        entry.error = 'Could not be fetched, or is too large.'
        continue
      }
      bytesLeft -= file.bytes.byteLength
      entry.at = fetched.length
      fetched.push({
        fileName: entry.name,
        contentType: file.contentType ?? ref.mimetype ?? null,
        bytes: file.bytes,
      })
    }
    slots.push(entries)
  }
  const placed = fetched.length
    ? await place(fetched).catch((err: unknown) =>
        err instanceof Error ? err.message : String(err),
      )
    : []

  return messages.map((message, index) => {
    const entries = slots[index]!
    const shared = listAttachmentFiles(message)

    if (entries.length === 0) return shared

    return {
      ...shared,
      files: entries.map(({ at, ...entry }) => {
        if (at === undefined) return entry

        return typeof placed === 'string'
          ? { ...entry, error: placed }
          : { ...entry, path: placed[at] }
      }),
    }
  })
}

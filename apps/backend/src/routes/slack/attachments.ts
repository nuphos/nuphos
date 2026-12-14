import { ObjectId } from 'mongodb'

import {
  INBOUND_FILE_FAILURE_NOTE,
  ingestInboundFiles,
  renderInboundFileInstruction,
  renderInboundImagePart,
} from '@/lib/agent/inbound-files'
import { listSessionDownloadsSince } from '@/lib/file-transfer/service'
import { logError, logEvent } from '@/lib/observability'
import { downloadSlackFile } from '@/lib/slack/api'
import { shareTransferGroupsToSlackThread } from '@/lib/slack/files'

import type { InboundFile } from '@/lib/agent/inbound-files'
import type { SlackFileRef, SlackMessageEvent, SlackRuntime } from '@/routes/slack/types'

// A Slack attachment above this stays pull-only from the transfer store; the
// store's own ceilings still apply on top (config.fileTransfer).
const MAX_SLACK_ATTACHMENT_BYTES = 25 * 1024 * 1024

// One slack_channel_history call buffers every file it fetches in this process
// before handing them on, so a page is bounded in count and in total bytes.
const MAX_HISTORY_FILES = 10
const MAX_HISTORY_FILE_BYTES = 50 * 1024 * 1024

function slackFileName(ref: SlackFileRef): string {
  return ref.name || ref.title || `${ref.id ?? 'attachment'}.${ref.filetype ?? 'bin'}`
}

/**
 * A page of channel history whose files are listed by name, type and size, for
 * a reader that did not ask for them. Their Slack URLs open only with the bot
 * token, which stays here: an agent fetching one gets a 403, so they go, with
 * a note that files: true fetches the files with that token.
 */
export function listSlackHistoryFiles(messages: Record<string, unknown>[]): {
  messages: Record<string, unknown>[]
  note?: string
} {
  if (!messages.some((message) => Array.isArray(message.files))) return { messages }

  return {
    messages: messages.map((message) => {
      if (!Array.isArray(message.files)) return message

      return {
        ...message,
        files: (message.files as SlackFileRef[]).map((ref) => ({
          ...(ref.id ? { id: ref.id } : {}),
          name: slackFileName(ref),
          ...(ref.mimetype ? { mimetype: ref.mimetype } : {}),
          ...(ref.size !== undefined ? { size: ref.size } : {}),
        })),
      }
    }),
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
  messages: Record<string, unknown>[],
  place: (files: InboundFile[]) => Promise<string[]>,
): Promise<Record<string, unknown>[]> {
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

    if (entries.length === 0) return message

    return {
      ...message,
      files: entries.map(({ at, ...entry }) => {
        if (at === undefined) return entry

        return typeof placed === 'string'
          ? { ...entry, error: placed }
          : { ...entry, path: placed[at] }
      }),
    }
  })
}

/**
 * Fetches a Slack message's files with the bot token. Never throws: a file
 * Slack did not share (no url_private, when the token lacks files:read or the
 * file is another organization's) or could not fetch is counted instead.
 */
export async function downloadSlackFiles(
  token: string,
  refs: SlackFileRef[],
  channel?: string,
): Promise<{ files: InboundFile[]; unshared: number; failed: number }> {
  const files: InboundFile[] = []
  let failed = 0

  for (const ref of refs) {
    if (!ref.url_private) continue
    try {
      const file = await downloadSlackFile({
        token,
        urlPrivate: ref.url_private,
        maxBytes: MAX_SLACK_ATTACHMENT_BYTES,
      })

      if (!file) {
        failed++
        continue
      }
      files.push({
        fileName: slackFileName(ref),
        contentType: file.contentType ?? ref.mimetype ?? null,
        bytes: file.bytes,
      })
    } catch (err) {
      failed++
      logError('slack.files.download.error', err, {
        slack_channel_id: channel,
        slack_file_id: ref.id,
      })
    }
  }

  return { files, unshared: refs.filter((ref) => !ref.url_private).length, failed }
}

/** Says why a Slack message's files are missing, or nothing when none are. Never a token. */
export function slackFilesNote(unshared: number, failed: number): string {
  const reasons = [
    unshared > 0 &&
      `Slack did not share ${String(unshared)} attached file(s) with the Nuphos app: it may lack the files:read scope, which reinstalling the app grants, or the files belong to another organization.`,
    failed > 0 &&
      `${String(failed)} attached file(s) could not be fetched or stored, or are larger than 25 MB.`,
  ].filter(Boolean)

  return reasons.length > 0
    ? `[${reasons.join(' ')} Ask the sender to share them another way rather than guessing at their contents.]`
    : ''
}

// Downloads whatever the user attached and puts it in the transfer store, so
// the turn can tell the agent where to pull it from. Returns the text to append
// to the rendered message plus any vision parts. Never throws: an unreadable
// attachment degrades to a note, because the message text is usually still
// answerable ("why does this fail?" + a log file we could not fetch is worth a
// reply saying so).
export async function ingestSlackAttachments(args: {
  runtime: SlackRuntime
  event: SlackMessageEvent
  teamId: string
  userId: string
  sessionId: string
}): Promise<{ note: string; parts: unknown[] }> {
  const attached = args.event.files ?? []

  if (attached.length === 0) return { note: '', parts: [] }
  const {
    files: downloaded,
    unshared,
    failed,
  } = await downloadSlackFiles(args.runtime.botToken, attached, args.event.channel)

  // Files were attached but none of them is fetchable. Slack drops
  // url_private from the file object when the bot token lacks files:read —
  // a workspace installed before that scope was added still has such a token.
  // Returning silently here made that case indistinguishable from "no
  // attachment": the agent saw a message with no text and no explanation, so
  // it could not even tell the user it had missed the file.
  if (unshared === attached.length) {
    logEvent('warn', 'slack.agent.attachments_unreadable', {
      team_id: args.teamId,
      session_id: args.sessionId,
      slack_channel_id: args.event.channel,
      attached_count: attached.length,
      // The likely cause, and the one that needs a re-install to fix.
      missing_url_private: true,
    })

    return { note: INBOUND_FILE_FAILURE_NOTE, parts: [] }
  }

  const ingested = await ingestInboundFiles({
    teamId: args.teamId,
    userId: args.userId,
    sessionId: args.sessionId,
    files: downloaded,
    label: 'Slack attachment',
  })

  logEvent('info', 'slack.agent.attachments_ingested', {
    team_id: args.teamId,
    session_id: args.sessionId,
    attached_count: attached.length - unshared,
    stored_count: ingested?.fileNames.length ?? 0,
    failed_count: failed,
  })

  const notes: string[] = []

  if (ingested) notes.push(renderInboundFileInstruction(ingested))
  if (failed + unshared > 0 || (downloaded.length > 0 && !ingested))
    notes.push(INBOUND_FILE_FAILURE_NOTE)

  return {
    note: notes.join('\n'),
    parts: downloaded
      .map((file) => renderInboundImagePart(file))
      .filter((part): part is NonNullable<typeof part> => part !== null),
  }
}

// Files the agent pushed to the transfer store during this turn (download
// groups scoped to the session) get mirrored into the thread as native Slack
// attachments. Best-effort like plan cards: a failed attachment must not fail
// the turn (the desktop download card still exists either way).
export async function postAgentProducedFiles(args: {
  runtime: SlackRuntime
  channel: string
  threadTs: string
  teamId: string
  sessionId: string
  since: Date
}): Promise<void> {
  try {
    const groups = await listSessionDownloadsSince({
      teamId: new ObjectId(args.teamId),
      sessionId: args.sessionId,
      since: args.since,
    })

    if (groups.length === 0) return
    await shareTransferGroupsToSlackThread({
      token: args.runtime.botToken,
      channel: args.channel,
      threadTs: args.threadTs,
      groups,
    })
  } catch (err) {
    logError('slack.files.share.error', err, {
      session_id: args.sessionId,
      slack_channel_id: args.channel,
      slack_thread_ts: args.threadTs,
    })
  }
}

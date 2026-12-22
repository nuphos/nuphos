import { ObjectId } from 'mongodb'

import {
  INBOUND_FILE_FAILURE_NOTE,
  ingestInboundFiles,
  renderInboundFileInstruction,
  renderInboundImagePart,
} from '@/lib/agent/inbound-files'
import { listSessionDownloadsSince } from '@/lib/file-transfer/service'
import { logError, logEvent } from '@/lib/observability'
import { downloadSlackFile, slackApiGet } from '@/lib/slack/api'
import { shareTransferGroupsToSlackThread } from '@/lib/slack/files'

import type { InboundFile } from '@/lib/agent/inbound-files'
import type { SlackFileRef, SlackMessageEvent, SlackRuntime } from '@/routes/slack/types'

// A Slack attachment above this stays pull-only from the transfer store; the
// store's own ceilings still apply on top (config.fileTransfer).
export const MAX_SLACK_ATTACHMENT_BYTES = 25 * 1024 * 1024

// A message buffers every file it fetches in this process before handing them
// on, so it is bounded in total bytes, as a slack_channel_history call is.
export const MAX_HISTORY_FILE_BYTES = 50 * 1024 * 1024

export function slackFileName(ref: SlackFileRef): string {
  return ref.name || ref.title || `${ref.id ?? 'attachment'}.${ref.filetype ?? 'bin'}`
}

/**
 * A file's url_private. Events in a Slack Connect channel carry only a stub
 * (file_access: check_file_info) for every file, whoever uploaded it, and
 * files.info returns the full object.
 */
async function slackFileUrl(
  token: string,
  ref: SlackFileRef,
  channel?: string,
): Promise<string | undefined> {
  if (ref.url_private || !ref.id) return ref.url_private
  try {
    return (await slackApiGet(token, 'files.info', { file: ref.id })).file?.url_private
  } catch (err) {
    // Slack refusing the file (missing_scope, access_denied) is its answer, not
    // a backend failure; the note tells the sender.
    logEvent('warn', 'slack.files.info.error', {
      slack_channel_id: channel,
      slack_file_id: ref.id,
      error: err instanceof Error ? err.message : String(err),
    })

    return undefined
  }
}

/**
 * Fetches a Slack message's files with the bot token. Never throws: a file
 * Slack did not share (no url_private even from files.info, when the token
 * lacks files:read or Slack refuses it) or could not fetch is counted instead,
 * as is one past the message's byte budget.
 */
export async function downloadSlackFiles(
  token: string,
  refs: SlackFileRef[],
  channel?: string,
): Promise<{ files: InboundFile[]; unshared: number; failed: number }> {
  const files: InboundFile[] = []
  let unshared = 0
  let failed = 0
  let bytesLeft = MAX_HISTORY_FILE_BYTES

  for (const ref of refs) {
    const urlPrivate = await slackFileUrl(token, ref, channel)

    if (!urlPrivate) {
      unshared++
      continue
    }
    try {
      const file =
        bytesLeft > 0 &&
        (await downloadSlackFile({
          token,
          urlPrivate,
          maxBytes: Math.min(MAX_SLACK_ATTACHMENT_BYTES, bytesLeft),
        }))

      if (!file) {
        failed++
        continue
      }
      bytesLeft -= file.bytes.byteLength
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

  return { files, unshared, failed }
}

/** Says why a Slack message's files are missing, or nothing when none are. Never a token. */
export function slackFilesNote(unshared: number, failed: number): string {
  const reasons = [
    unshared > 0 &&
      `Slack did not share ${String(unshared)} attached file(s) with the Nuphos app: it may lack the files:read scope, which reinstalling the app grants, or Slack refused it access to them.`,
    failed > 0 &&
      `${String(failed)} attached file(s) could not be fetched or stored, or are too large (25 MB each, 50 MB per message).`,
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

  // None is fetchable: a workspace installed before files:read still has such a
  // token, or Slack refused files.info. A note, not silence, so the agent can
  // tell the user it missed them.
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

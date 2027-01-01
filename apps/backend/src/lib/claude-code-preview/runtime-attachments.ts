import { randomUUID } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { sameRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { assertTakesFiles } from '@/lib/file-transfer/admission'
import { resolveDownloads } from '@/lib/file-transfer/service'

import { controlRegistry } from './agent-chat-registry'
import { attachmentFileUrl } from './attachment-path'
import { resolveConversationChatRuntime } from './conversation-chat-route'
import { attachmentFailure, localAttachments } from './local-attachments'
import { ATTACHMENT_RUNNER } from './runtime-attachment-runner'

import type { RuntimeAttachment } from './runtime-attachment-types'
import type { TeamRuntimeEndpoint } from './team-openab-runtime'

export type { RuntimeAttachment } from './runtime-attachment-types'

export type PromptAttachment = {
  type: 'resource_link'
  uri: string
  name: string
  mimeType?: string
  description?: string
}

/** Resolve only current-turn transfers, under the authenticated sender's scope. */
export async function runtimeAttachments(
  parts: readonly unknown[],
  scope: { teamId: string; userId: string; sessionId: string },
): Promise<RuntimeAttachment[]> {
  const files: RuntimeAttachment[] = []

  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue
    const part = raw as {
      type?: string
      groupId?: string
      status?: string
      archive?: boolean
      data?: unknown
    }
    const transfer = part.type === 'data-attachment' ? (part.data as typeof part) : part

    if (
      transfer?.type !== 'transfer-upload' ||
      !transfer.groupId ||
      (transfer.status && transfer.status !== 'ready')
    )
      continue
    const group = await resolveDownloads(
      {
        ...scope,
        teamId: new ObjectId(scope.teamId),
      },
      transfer.groupId,
    )

    for (const file of group.files) {
      if (file.status !== 'ready' || !file.downloadUrl || file.size == null)
        throw new Error('An attached file is not ready to download')
      files.push({
        name: file.fileName,
        ...(transfer.archive ? { archive: true } : {}),
        url: file.downloadUrl,
        size: file.size,
        ...(file.contentType ? { mimeType: file.contentType } : {}),
      })
    }
  }

  return files
}

/** What the attachment program printed; anything that is not JSON is silence. */
function printed(stdout: string): { paths?: unknown[]; error?: unknown; file?: unknown } {
  try {
    return JSON.parse(stdout) as ReturnType<typeof printed>
  } catch {
    return {}
  }
}

/** Runs before the prompt: the model receives real local paths, never download instructions. */
export async function materializeRuntimeAttachments(
  teamId: string,
  ownerUserId: string,
  runtime: TeamRuntimeEndpoint,
  files: RuntimeAttachment[],
  /** Kept apart from attachments, so even a shared cloud /tmp expires it. A Desktop's
   * own job keeps everything in its workspace, which already expires. */
  secret = false,
): Promise<PromptAttachment[]> {
  if (!files.length) return []
  await assertTakesFiles(teamId, 'saves no files on its computers')
  // A runtime job needs the operator credential, which a turn's transport endpoint lacks.
  const { endpoint } = await resolveConversationChatRuntime(teamId, null, {
    userId: ownerUserId,
    ...(runtime.runtimeId ? { runtimeId: runtime.runtimeId } : {}),
    purpose: 'control',
  })

  if (!sameRuntimeUrl(endpoint.url, runtime.url))
    throw new Error('Conversation runtime changed. Retry this message.')
  let failed = false
  let stdout = await localAttachments(
    teamId,
    ownerUserId,
    runtime.runtimeId,
    files,
    undefined,
    secret,
  )

  if (stdout === null) {
    const client = await controlRegistry.acquire(teamId, endpoint)

    const jobs = controlRegistry.runtimeJobs(teamId, endpoint)
    // A Desktop local runtime runs only its bundled copy of the program, so just the file
    // list crosses; the image's general `panel` job takes the program as its runner.
    const job = jobs.includes('attachments')
      ? 'attachments'
      : jobs.includes('panel')
        ? 'panel'
        : null

    if (!job) throw new Error('Update this agent to support native file attachments')
    const result = await client.runJob(
      {
        jobId: randomUUID(),
        job,
        stdin: JSON.stringify(
          job === 'attachments'
            ? { files, ...(secret && { secret }) }
            : { runner: ATTACHMENT_RUNNER, script: '', params: { files, secret } },
        ),
        env: {},
        timeoutMs: 120_000,
        maxStdoutBytes: 64 * 1024,
      },
      125_000,
    )

    if (result.timedOut) throw attachmentFailure('the runtime took longer than 2 minutes')
    // A failed run still prints its reason on stdout; a crashed one prints nothing usable.
    stdout = typeof result.stdout === 'string' ? result.stdout : ''
    failed = result.exitCode !== 0
  }
  const output = printed(stdout)

  // An older job prints this fixed string, which says nothing, so it counts as silence.
  if (
    typeof output.error === 'string' &&
    output.error !== 'Could not prepare attachments on the runtime'
  )
    throw attachmentFailure(
      typeof output.file === 'string' ? `${output.file}: ${output.error}` : output.error,
    )
  if (
    failed ||
    !Array.isArray(output.paths) ||
    output.paths.length !== files.length ||
    !output.paths.every((path) => attachmentFileUrl(path) !== undefined)
  )
    throw attachmentFailure(
      !failed && Array.isArray(output.paths)
        ? 'the runtime returned invalid attachment paths'
        : undefined,
    )

  return output.paths.map((path, index) => ({
    type: 'resource_link',
    uri: attachmentFileUrl(path)!,
    name: files[index]!.name,
    ...(files[index]!.archive
      ? {
          description:
            'Uploaded folder or file collection. Extract this local archive into a new directory in the conversation workspace before inspecting its contents.',
        }
      : {}),
    ...(files[index]!.mimeType ? { mimeType: files[index]!.mimeType } : {}),
  }))
}

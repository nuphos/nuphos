// Core file-transfer service, shared by the team-scoped (Desktop) and
// agent-session-scoped (sandbox) routes.
//
// Mechanics are symmetric across directions: a *producer* writes objects via
// presigned PUT, finalize confirms them, and a *consumer* reads via presigned
// GET. `direction` only records the UI semantics (who produces vs consumes):
//   upload   → user produces (PUT),  agent consumes (GET)
//   download → agent produces (PUT), user consumes (GET)
//
// The store is fully decoupled from the agent sandbox: nothing here touches a
// sandbox or its lease. TTL lives on the records (Mongo) + the bucket
// lifecycle rule.

import { randomBytes } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { admitFileTransfer, assertTakesFiles } from './admission'
import { groupStatusFrom, loadGroup, objectKey, validateInputs, view } from './service-shared'

export { releaseTransfer } from './release'

import type {
  CreatedItemView,
  CreatedTransferView,
  FileIntentInput,
  TransferGroupView,
  TransferScope,
} from './service-shared'
import type { FileTransferDirection, FileTransferGroup, FileTransferItem } from '@/models'

import { config } from '@/config'
import { getStorageProvider } from '@/lib/storage'
import { fileTransferGroups, fileTransferItems } from '@/models'

export type {
  CreatedItemView,
  CreatedTransferView,
  FileIntentInput,
  ResolvedFileView,
  TransferGroupView,
  TransferScope,
} from './service-shared'

export async function createTransfer(
  scope: TransferScope,
  direction: FileTransferDirection,
  files: FileIntentInput[],
  label?: string,
): Promise<CreatedTransferView> {
  validateInputs(files)
  const provider = getStorageProvider(scope.teamId.toHexString())

  const admission = await admitFileTransfer(
    scope.teamId.toHexString(),
    files.reduce((sum, file) => sum + file.size, 0),
  )

  const now = new Date()
  const expiresAt = new Date(now.getTime() + config.fileTransfer.ttlSeconds * 1000)
  // Holding the group id is what lets a teammate read the group, so it must not
  // be guessable: a default ObjectId is a timestamp, a per-process constant and
  // a counter, which a neighbouring id gives away.
  const groupId = new ObjectId(randomBytes(12))

  const group: FileTransferGroup = {
    _id: groupId,
    teamId: scope.teamId,
    userId: scope.userId,
    ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
    direction,
    status: 'pending',
    storageProvider: provider.id,
    ...(label ? { label } : {}),
    admission,
    createdAt: now,
    expiresAt,
  }

  const items: FileTransferItem[] = []
  const created: CreatedItemView[] = []

  for (const f of files) {
    const itemId = new ObjectId()
    const key = objectKey(scope.teamId, groupId, itemId)
    const contentType = f.contentType ?? null
    const presigned = await provider.presignUpload(
      key,
      contentType,
      config.fileTransfer.presignExpirySeconds,
      f.size,
    )

    items.push({
      _id: itemId,
      groupId,
      teamId: scope.teamId,
      fileName: f.fileName,
      relPath: f.relPath ?? f.fileName,
      declaredSize: f.size,
      contentType,
      storageProvider: provider.id,
      bucket: provider.bucket,
      region: provider.region,
      objectKey: key,
      status: 'pending',
      createdAt: now,
      expiresAt,
    })
    created.push({
      id: itemId.toHexString(),
      fileName: f.fileName,
      relPath: f.relPath ?? f.fileName,
      uploadUrl: presigned.url,
      expiresAt: presigned.expiresAt.toISOString(),
    })
  }

  await fileTransferGroups().insertOne(group)
  await fileTransferItems().insertMany(items)

  return {
    groupId: groupId.toHexString(),
    direction,
    status: 'pending',
    expiresAt: expiresAt.toISOString(),
    files: created,
  }
}

// Confirm every produced object exists; set per-item + group status.
export async function finalizeTransfer(
  scope: TransferScope,
  groupId: string,
): Promise<TransferGroupView> {
  const group = await loadGroup(scope, groupId)

  // Encryption may have been turned on since the transfer was admitted.
  await assertTakesFiles(scope.teamId.toHexString())
  const provider = getStorageProvider(scope.teamId.toHexString())
  const items = await fileTransferItems().find({ groupId: group._id }).toArray()

  // A group whose slot was given back (release.ts) stays as it was released:
  // a file that lands afterwards was never paid for, so it is not delivered.
  if (group.admission?.releasedAt) return view(group, items)
  const checked = items.filter((item) => item.status !== 'ready')

  for (const item of checked) {
    const head = await provider.headObject({
      bucket: item.bucket,
      region: item.region,
      key: item.objectKey,
    })

    if (head && head.size !== item.declaredSize) {
      await provider.deleteObject({ bucket: item.bucket, region: item.region, key: item.objectKey })
    }
    item.status = head && head.size === item.declaredSize ? 'ready' : 'failed'
  }

  const status = groupStatusFrom(items)
  // The items are written only after the group, and only as ready if this
  // write matched: a group released after it was loaded above matches nothing
  // and its files stay undelivered, while release.ts never claims a group that
  // is ready. matchedCount, since a status that did not change modifies nothing.
  const written = await fileTransferGroups().updateOne(
    { _id: group._id, 'admission.releasedAt': { $exists: false } },
    { $set: { status } },
  )
  const delivered = written.matchedCount === 1

  for (const item of checked) {
    if (delivered && item.status === 'ready') {
      item.actualSize = item.declaredSize
      item.finalizedAt = new Date()
      await fileTransferItems().updateOne(
        { _id: item._id },
        { $set: { status: 'ready', actualSize: item.actualSize, finalizedAt: item.finalizedAt } },
      )
    } else {
      item.status = 'failed'
      await fileTransferItems().updateOne({ _id: item._id }, { $set: { status: 'failed' } })
    }
  }
  group.status = delivered ? status : groupStatusFrom(items)

  return view(group, items)
}

// Issue presigned GET URLs for every ready item (consumer side).
export async function resolveDownloads(
  scope: TransferScope,
  groupId: string,
): Promise<TransferGroupView> {
  const group = await loadGroup(scope, groupId)
  const provider = getStorageProvider(scope.teamId.toHexString())
  const items = await fileTransferItems().find({ groupId: group._id }).toArray()

  return view(group, items, provider)
}

// List a scope's transfer groups in a direction (most recent first), e.g. the
// download groups an agent produced in a conversation. No presigned URLs here
// — those are minted on-demand by resolveDownloads when the user clicks.
export async function listTransferGroups(
  scope: TransferScope,
  direction: FileTransferDirection,
  limit = 50,
): Promise<TransferGroupView[]> {
  // A conversation's groups are its own, whoever pushed them (a plan-approval
  // turn pushes with the approver's token); without one the list is the caller's.
  const filter: Record<string, unknown> = scope.sessionId
    ? { teamId: scope.teamId, sessionId: scope.sessionId, direction }
    : { teamId: scope.teamId, userId: scope.userId, direction }

  const groups = await fileTransferGroups()
    .find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray()

  if (groups.length === 0) return []
  const items = await fileTransferItems()
    .find({ groupId: { $in: groups.map((g) => g._id) } })
    .toArray()
  const byGroup = new Map<string, FileTransferItem[]>()

  for (const item of items) {
    const key = item.groupId.toHexString()
    const list = byGroup.get(key) ?? []

    list.push(item)
    byGroup.set(key, list)
  }
  // Only surface groups that have at least one downloadable file — a failed
  // create (group exists but no object landed) is noise, not a download card.
  const usable = groups.filter((g) =>
    (byGroup.get(g._id.toHexString()) ?? []).some((i) => i.status === 'ready'),
  )

  return Promise.all(usable.map((g) => view(g, byGroup.get(g._id.toHexString()) ?? [])))
}

// Download groups a conversation pushed after `since`, with presigned GET
// URLs already minted for their ready files. Used to mirror agent-produced
// files into chat surfaces (e.g. Slack thread attachments) right after a turn
// finishes. A synthetic turn (plan approval) pushes with the approver's token,
// not the session owner's.
export async function listSessionDownloadsSince(args: {
  teamId: ObjectId
  sessionId: string
  since: Date
  /** Bounded on-demand listings show the newest groups first. Omission keeps chronological delivery. */
  limit?: number
}): Promise<TransferGroupView[]> {
  const groups = await fileTransferGroups()
    .find({
      teamId: args.teamId,
      sessionId: args.sessionId,
      direction: 'download',
      ...(args.limit ? { status: { $in: ['ready', 'partial'] } } : {}),
      createdAt: { $gte: args.since },
      expiresAt: { $gt: new Date() },
    })
    .sort({ createdAt: args.limit ? -1 : 1 })
    .limit(args.limit ?? 0)
    .toArray()

  if (groups.length === 0) return []
  const provider = getStorageProvider(args.teamId.toHexString())
  const items = await fileTransferItems()
    .find({ groupId: { $in: groups.map((g) => g._id) } })
    .toArray()
  const byGroup = new Map<string, FileTransferItem[]>()

  for (const item of items) {
    const key = item.groupId.toHexString()
    const list = byGroup.get(key) ?? []

    list.push(item)
    byGroup.set(key, list)
  }
  const usable = groups.filter((g) =>
    (byGroup.get(g._id.toHexString()) ?? []).some((i) => i.status === 'ready'),
  )

  return Promise.all(usable.map((g) => view(g, byGroup.get(g._id.toHexString()) ?? [], provider)))
}

export async function getTransferGroup(
  scope: TransferScope,
  groupId: string,
): Promise<TransferGroupView> {
  const group = await loadGroup(scope, groupId)
  const items = await fileTransferItems().find({ groupId: group._id }).toArray()

  return view(group, items)
}

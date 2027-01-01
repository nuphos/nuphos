import { db } from '@/lib/db'

import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { DashboardRefreshCadence } from '@/models/dashboards'
import type { ObjectId } from 'mongodb'

export type BoardItem = {
  id: string
  version: number
  /** Opaque JSON keeps user keys independent of BSON document semantics. */
  dataJson: string
}

/** A script that runs on a schedule or on request and writes what it emits into
 *  the Board item with the same id. It runs like a Dashboard panel script. */
export type BoardRunner = {
  /** An ObjectId hex string, so the script token can carry it where a panel's carries its id. */
  id: string
  code: string
  cadence: DashboardRefreshCadence | null
  /** Set exactly when `cadence` is; the sweeper claims the runner once it is due. */
  nextRunAt?: Date
  /** Credentials the script may vend. Absent: a new conversation's default for `authoredBy`. */
  credentialAccess?: AgentCredentialAccess
  /** Whoever last saved the runner. It runs with their access. */
  authoredBy: string
  /** Held while a run is in flight. It expires, so a lost run never blocks the next one. */
  runningUntil?: Date
  createdAt: Date
  updatedAt: Date
}

/** The chat artifact a Board was saved from. Saving that artifact again updates this Board. */
export type BoardSource = {
  sessionId: string
  artifactId: string
}

/** Who sees a Board: only whoever holds it, the whole team, or the members it names. */
export type BoardVisibility = 'private' | 'team' | 'members'

/** A member a Board is shared with, and whether they may change it. */
export type BoardMember = { userId: string; access: 'view' | 'edit' }

export type Board = {
  _id: ObjectId
  teamId: string
  /** Absent on boards from before visibility existed: an Administrator holds those. */
  createdBy?: string
  /** Absent reads as 'team', which is what every board was before visibility existed. */
  visibility?: BoardVisibility
  /** Stored only while `visibility` is 'members'. The holder is never listed. */
  members?: BoardMember[]
  title: string
  html: string
  botId: string | null
  folderId?: string | null
  /** Team-shared place within its folder, or at the top level. Absent on boards never moved. */
  position?: number
  /** When the board was pinned for the whole team. Absent when it is not pinned. */
  pinnedAt?: Date
  /** Absent on Boards that were not saved from an artifact. */
  source?: BoardSource
  items: BoardItem[]
  runners?: BoardRunner[]
  createdAt: Date
  updatedAt: Date
  deletedAt?: Date
}

export const boards = () => db().collection<Board>('boards')

export async function ensureBoardIndexes() {
  await boards().createIndex({ teamId: 1, updatedAt: -1 })
  await boards().createIndex({ teamId: 1, folderId: 1 })
  await boards().createIndex({ 'runners.nextRunAt': 1 }, { sparse: true })
  await boards().createIndex(
    { teamId: 1, 'source.sessionId': 1, 'source.artifactId': 1 },
    { partialFilterExpression: { source: { $exists: true } } },
  )
  // Keep the owning team available to change streams when notifying readers of deletion.
  await boards().createIndex({ deletedAt: 1 }, { expireAfterSeconds: 3600 })
}

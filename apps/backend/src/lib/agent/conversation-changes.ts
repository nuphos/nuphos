// A team's conversation changes, pushed to its members' apps so a chat on screen
// catches up at once instead of on its next poll (#3523). Lossy by design: a
// client that reconnects revalidates what it shows.
import { errorMessage, logEvent } from '@/lib/observability'

import { ACCESS_PROJECTION, generalAccessOf, isBot, isParticipant } from './db/access'
import { agentConversations } from './db/shared'
import { teamChangeWatcher } from './team-change-watcher'

import type { BoardChange } from './board-changes'
import type { AgentConversation } from './db/shared'
import type { NuphosTeamRole } from '@/lib/identity/types'
import type { ChangeStreamDocument } from 'mongodb'

/** What decides who hears of a change, read from the conversation as it is now. */
export type ChangedConversation = Pick<
  AgentConversation,
  'sessionId' | 'teamId' | 'userId' | 'generalAccess' | 'kind' | 'participantIds' | 'avatar'
> & { transcriptUpdatedAt?: Date; groupPhotoChanged?: true }

/** What a viewer hears: which conversation changed, never what it says. */
export type ConversationChange = { sessionId: string; revision: string; groupPhotoChanged?: true }

/** A member's membership is checked again at least this often, so a removed member stops hearing. */
export const MEMBERSHIP_RECHECK_MS = 30_000

/**
 * Whether `viewerId`, a member of `teamId`, may hear that the conversation changed: the
 * same rule as reading it (readsConversation), from its grants at the time of the change.
 */
export function seesChange(conversation: ChangedConversation, teamId: string, viewerId: string) {
  if (conversation.teamId !== teamId) return false

  if (conversation.userId === viewerId) return true

  return (
    !isBot(conversation) &&
    (isParticipant(conversation, viewerId) || generalAccessOf(conversation) !== 'none')
  )
}

// A member's name and face, which every chat it is in shows (channelMembers).
const SHOWN_IN_CHATS = ['title', 'avatar', 'avatarBackground']
// What a chat on screen shows: its messages, title, members and faces (channelRevision).
const WATCHED = [
  'transcriptUpdatedAt',
  'messageCount',
  'agentSessionIds',
  'faces',
  'timelineEvents',
  ...SHOWN_IN_CHATS,
]
const GRANTS = ['sessionId', 'transcriptUpdatedAt', ...Object.keys(ACCESS_PROJECTION)]

type Listener = (conversation: ChangedConversation) => void

/** The chats that have `member` in them, each with its own grants. */
const chatsWith = (member: ChangedConversation) =>
  agentConversations()
    .find({ teamId: member.teamId, kind: 'channel', agentSessionIds: member.sessionId })
    .project<ChangedConversation>(Object.fromEntries(GRANTS.map((field) => [field, 1])))
    .toArray()

/**
 * Publishes one change: the conversation that changed and, when its name or face did, every chat
 * it is in, so a member who reads a chat but not the Bot in it still sees the rename (#3933).
 */
export function relay(
  event: ChangeStreamDocument<AgentConversation>,
  publish: Listener,
  chatsOf: (member: ChangedConversation) => Promise<ChangedConversation[]> = chatsWith,
) {
  const conversation = 'fullDocument' in event ? event.fullDocument : undefined

  if (!conversation?.teamId) return
  const updated = 'updateDescription' in event ? event.updateDescription.updatedFields : undefined

  const removed = 'updateDescription' in event ? event.updateDescription.removedFields : undefined
  const groupPhotoChanged = 'groupPhoto' in (updated ?? {}) || removed?.includes('groupPhoto')

  publish(groupPhotoChanged ? { ...conversation, groupPhotoChanged: true } : conversation)
  if (!SHOWN_IN_CHATS.some((field) => updated && field in updated)) return
  void chatsOf(conversation).then(
    (chats) => {
      chats.forEach(publish)
    },
    (error: unknown) => {
      logEvent('warn', 'agent.conversation_changes.chats_failed', { error: errorMessage(error) })
    },
  )
}

/** Hears every change to a team's conversations; one change stream serves every listener. */
export const onConversationChange = teamChangeWatcher<AgentConversation, ChangedConversation>(
  () =>
    agentConversations().watch(
      [
        {
          $match: {
            $or: [
              { operationType: 'insert' },
              { 'updateDescription.updatedFields.groupPhoto': { $exists: true } },
              { 'updateDescription.removedFields': 'groupPhoto' },
              ...WATCHED.map((field) => ({
                [`updateDescription.updatedFields.${field}`]: { $exists: true },
              })),
            ],
          },
        },
        {
          $project: Object.fromEntries([
            ['updateDescription.updatedFields.groupPhoto', 1],
            ['updateDescription.removedFields', 1],
            ...GRANTS.map((field) => [`fullDocument.${field}`, 1] as const),
            ...SHOWN_IN_CHATS.map(
              (field) => [`updateDescription.updatedFields.${field}`, 1] as const,
            ),
          ]),
        },
      ],
      { fullDocument: 'updateLookup' },
    ),
  'agent.conversation_changes',
  (event, publishToTeam) => {
    const publish = 'fullDocument' in event && publishToTeam(event.fullDocument?.teamId ?? '')

    if (publish) relay(event, publish)
  },
)

type SubscribeIds = (teamId: string, listener: (id: string) => void) => () => void
type SubscribeBoards = (teamId: string, listener: (change: BoardChange) => void) => () => void

type StreamDeps = {
  teamId: string
  viewerId: string
  subscribe?: (teamId: string, listener: Listener) => () => void
  /** Their team role when the stream opened; a board's own sharing is read per change. */
  viewerRole?: NuphosTeamRole
  subscribeBoards?: SubscribeBoards
  subscribeBoardFolders?: SubscribeIds
  isMember: () => Promise<boolean>
  heartbeatMs: number
  now?: () => number
}

/**
 * The SSE body for one member: a `data:` line per change they may read, a comment as a
 * heartbeat. It ends once they are no longer a member, checked at least every 30 s.
 */
export function conversationChangesBody({
  teamId,
  viewerId,
  viewerRole = 'VIEWER',
  subscribe,
  subscribeBoards,
  subscribeBoardFolders,
  isMember,
  heartbeatMs,
  now = Date.now,
}: StreamDeps): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let unsubscribe: (() => void) | undefined
  let unsubscribeBoards: (() => void) | undefined
  let unsubscribeBoardFolders: (() => void) | undefined
  let pendingMembership: Promise<boolean> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let closed = false
  let checkedAt = now()

  const stop = () => {
    closed = true
    unsubscribe?.()
    unsubscribeBoards?.()
    unsubscribeBoardFolders?.()
    clearInterval(timer)
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(text))
        } catch {
          stop()
        }
      }
      const end = () => {
        if (closed) return
        stop()
        controller.close()
      }
      // A member removed since the last check hears nothing more.
      const stillMember = async () => {
        if (pendingMembership) return pendingMembership
        if (now() - checkedAt < MEMBERSHIP_RECHECK_MS) return true
        pendingMembership = isMember()
          .catch(() => false)
          .then((member) => {
            checkedAt = now()
            pendingMembership = undefined
            if (!member) end()

            return member
          })

        return pendingMembership
      }

      unsubscribe = subscribe?.(teamId, (conversation) => {
        if (!seesChange(conversation, teamId, viewerId)) return
        const change: ConversationChange = {
          sessionId: conversation.sessionId,
          revision: conversation.transcriptUpdatedAt?.toISOString() ?? '',
          ...(conversation.groupPhotoChanged &&
          (conversation.userId === viewerId || isParticipant(conversation, viewerId))
            ? { groupPhotoChanged: true as const }
            : {}),
        }

        void stillMember().then((member) => {
          if (member) send(`data: ${JSON.stringify(change)}\n\n`)
        })
      })
      unsubscribeBoards = subscribeBoards?.(teamId, ({ boardId, readableBy }) => {
        if (!readableBy({ userId: viewerId, role: viewerRole })) return
        void stillMember().then((member) => {
          if (member) send(`event: board-change\ndata: ${JSON.stringify({ boardId })}\n\n`)
        })
      })
      unsubscribeBoardFolders = subscribeBoardFolders?.(teamId, (folderId) => {
        void stillMember().then((member) => {
          if (member) send(`event: board-folder-change\ndata: ${JSON.stringify({ folderId })}\n\n`)
        })
      })
      send(': ready\n\n')
      timer = setInterval(() => {
        send(': heartbeat\n\n')
        void stillMember()
      }, heartbeatMs)
    },
    cancel: stop,
  })
}

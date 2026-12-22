import { useCallback, useEffect, useSyncExternalStore } from 'react'

import { api } from '../../api'
import { readLocalStorage, writeLocalStorage } from '../../app/localStorage.ts'
import { t } from '../../i18n'
import { toast } from '../ui/toast'

import type { AgentMessageReaction } from '../../api'

export type Reactor = AgentMessageReaction['by'][number]
/** The conversation or channel a message is in, and who is reacting. */
export type ReactionTarget = { teamId: string; sessionId: string; viewer: Reactor }

/** Whether the viewer is among those who reacted with this emoji. */
export const reactedBy = (group: AgentMessageReaction, viewer: Pick<Reactor, 'id' | 'type'>) =>
  group.by.some((by) => by.type === viewer.type && by.id === viewer.id)

/** The reactions with the viewer's own added or removed, in the order the server keeps them. */
export function withReaction(
  reactions: readonly AgentMessageReaction[],
  emoji: string,
  viewer: Reactor,
  add: boolean,
): AgentMessageReaction[] {
  const same = (by: Reactor) => by.type === viewer.type && by.id === viewer.id
  const next = reactions
    .map((group) =>
      group.emoji === emoji
        ? { ...group, by: [...group.by.filter((by) => !same(by)), ...(add ? [viewer] : [])] }
        : group,
    )
    .filter((group) => group.by.length > 0)

  if (add && !next.some((group) => group.emoji === emoji)) next.push({ emoji, by: [viewer] })

  return next
}

// Overlay individual edits on the latest transcript. A slow save must not hide
// another person's reaction or roll back a later click on a different emoji.
type Edit = { emoji: string; viewer: Reactor; add: boolean; saving?: Promise<void> }
const pending = new Map<string, Edit[]>()
const listeners = new Map<string, Set<() => void>>()
const keyOf = (sessionId: string, messageId: string) => `${sessionId}\n${messageId}`

function publish(key: string, edits: Edit[]) {
  if (edits.length) pending.set(key, edits)
  else pending.delete(key)
  listeners.get(key)?.forEach((listener) => listener())
}

export function shownReactions(
  sessionId: string,
  messageId: string,
  server: readonly AgentMessageReaction[] | undefined,
): readonly AgentMessageReaction[] {
  let shown = server ?? []

  for (const edit of pending.get(keyOf(sessionId, messageId)) ?? [])
    shown = withReaction(shown, edit.emoji, edit.viewer, edit.add)

  return shown
}

export function useShownReactions(
  sessionId: string,
  messageId: string,
  server: readonly AgentMessageReaction[] | undefined,
) {
  const key = keyOf(sessionId, messageId)
  const subscribe = useCallback(
    (listener: () => void) => {
      const group = listeners.get(key) ?? new Set<() => void>()

      group.add(listener)
      listeners.set(key, group)

      return () => {
        group.delete(listener)
        if (group.size) return
        listeners.delete(key)
        if (!pending.get(key)?.some((edit) => edit.saving !== undefined)) pending.delete(key)
      }
    },
    [key],
  )
  const snapshot = () => pending.get(key)
  const edits = useSyncExternalStore(subscribe, snapshot, snapshot)

  // The write returns no reaction data. Retire each saved edit when the
  // transcript reflects it, even if that refresh arrived before the response.
  useEffect(() => {
    if (!edits || pending.get(key) !== edits) return
    const remaining = edits.filter((edit) => {
      if (edit.saving) return true
      const group = server?.find((item) => item.emoji === edit.emoji)

      return Boolean(group && reactedBy(group, edit.viewer)) !== edit.add
    })

    if (remaining.length !== edits.length) publish(key, remaining)
  }, [edits, key, server])

  return shownReactions(sessionId, messageId, server)
}

export function setReaction(
  target: ReactionTarget,
  messageId: string,
  emoji: string,
  add: boolean,
) {
  const key = keyOf(target.sessionId, messageId)
  const edits = pending.get(key) ?? []
  const previous = edits.findLast((edit) => edit.emoji === emoji)
  const edit: Edit = { emoji, viewer: target.viewer, add }

  // Only writes to the same emoji need ordering. Paint every click immediately.
  const saving = (previous?.saving ?? Promise.resolve()).then(async () => {
    try {
      await api.agentSetMessageReaction({
        sessionId: target.sessionId,
        messageId,
        emoji,
        add,
        teamId: target.teamId,
      })
      const current = pending.get(key) ?? []

      publish(
        key,
        current
          .filter((item) => item.emoji !== emoji || item.saving !== undefined)
          .map((item) => (item === edit ? { emoji, viewer: target.viewer, add } : item)),
      )
    } catch (error) {
      publish(
        key,
        (pending.get(key) ?? []).filter((item) => item !== edit),
      )
      toast.apiError(t('Could not save reaction'), error)
    } finally {
      if (!listeners.has(key) && !pending.get(key)?.some((item) => item.saving !== undefined))
        pending.delete(key)
    }
  })

  edit.saving = saving
  publish(key, [...edits, edit])

  return saving
}

const RECENT_KEY = 'nuphos.recentReactions'
const RECENT_MAX = 8
const RECENT_DEFAULT = ['👍', '❤️', '😂', '🎉', '👀', '✅']

/** The emoji the viewer reacted with lately, newest first, on this computer. */
export function recentReactions(): string[] {
  try {
    const saved: unknown = JSON.parse(readLocalStorage(RECENT_KEY) ?? 'null')

    if (Array.isArray(saved) && saved.every((emoji) => typeof emoji === 'string'))
      return saved.slice(0, RECENT_MAX)
  } catch {
    // A damaged entry falls back to the defaults.
  }

  return RECENT_DEFAULT
}

export function rememberReaction(emoji: string) {
  const next = [emoji, ...recentReactions().filter((other) => other !== emoji)]

  writeLocalStorage(RECENT_KEY, JSON.stringify(next.slice(0, RECENT_MAX)))
}

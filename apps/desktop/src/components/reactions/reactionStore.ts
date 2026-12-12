import { useSyncExternalStore } from 'react'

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

// What the viewer just did, shown until the server's copy of the message changes.
type Pending = { base: readonly AgentMessageReaction[] | undefined; value: AgentMessageReaction[] }
const pending = new Map<string, Pending>()
const inFlight = new Map<string, number>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)

  return () => listeners.delete(listener)
}
const keyOf = (sessionId: string, messageId: string) => `${sessionId}\n${messageId}`

/** A message's reactions: the server's, or the viewer's change while the server catches up. */
export function shownReactions(
  sessionId: string,
  messageId: string,
  server: readonly AgentMessageReaction[] | undefined,
): readonly AgentMessageReaction[] {
  const key = keyOf(sessionId, messageId)
  const mine = pending.get(key)

  if (!mine) return server ?? []
  // A new copy of the message from the server already holds the change, unless it was
  // read before the change was saved.
  if (mine.base !== server && !inFlight.get(key)) return server ?? []

  return mine.value
}

export function useShownReactions(
  sessionId: string,
  messageId: string,
  server: readonly AgentMessageReaction[] | undefined,
) {
  const snapshot = () => pending.get(keyOf(sessionId, messageId))

  useSyncExternalStore(subscribe, snapshot, snapshot)

  return shownReactions(sessionId, messageId, server)
}

/** Adds or removes the viewer's reaction: shown at once, saved, and taken back if saving fails. */
export async function setReaction(
  target: ReactionTarget,
  messageId: string,
  server: readonly AgentMessageReaction[] | undefined,
  emoji: string,
  add: boolean,
) {
  const key = keyOf(target.sessionId, messageId)
  const before = pending.get(key)
  const current = shownReactions(target.sessionId, messageId, server)

  pending.set(key, { base: server, value: withReaction(current, emoji, target.viewer, add) })
  inFlight.set(key, (inFlight.get(key) ?? 0) + 1)
  changed()
  try {
    await api.agentSetMessageReaction({
      sessionId: target.sessionId,
      messageId,
      emoji,
      add,
      teamId: target.teamId,
    })
  } catch (error) {
    if (before) pending.set(key, before)
    else pending.delete(key)
    toast.apiError(t('Could not save reaction'), error)
  } finally {
    const left = (inFlight.get(key) ?? 1) - 1

    if (left > 0) inFlight.set(key, left)
    else inFlight.delete(key)
    changed()
  }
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

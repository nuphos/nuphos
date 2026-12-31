import { useSyncExternalStore } from 'react'

import type { AgentPromptSeed } from '../agent/panel/model.ts'

// Text waiting for a chat's composer, put there by a page that opens the chat.
const seeds = new Map<string, AgentPromptSeed>()
const listeners = new Set<() => void>()
let count = 0

function subscribe(listener: () => void) {
  listeners.add(listener)

  return () => listeners.delete(listener)
}

function changed() {
  for (const listener of listeners) listener()
}

/**
 * Fills the chat's composer with `text` when it shows, replacing its draft unless `more`
 * says to add to it. Nothing is sent, unless `more` says so (Point and Ask's question, with
 * its picture).
 */
export function seedChannelComposer(
  channelId: string,
  text: string,
  more?: Pick<AgentPromptSeed, 'filePaths' | 'autoSend' | 'mode' | 'replace'>,
) {
  count += 1
  seeds.set(channelId, {
    text,
    mode: 'text',
    replace: true,
    nonce: Date.now() * 1000 + count,
    ...more,
  })
  changed()
}

export function channelSeed(channelId: string): AgentPromptSeed | null {
  return seeds.get(channelId) ?? null
}

export function consumeChannelSeed(channelId: string) {
  if (seeds.delete(channelId)) changed()
}

export function useChannelSeed(channelId: string): AgentPromptSeed | null {
  return useSyncExternalStore(subscribe, () => channelSeed(channelId))
}

import { useSyncExternalStore } from 'react'

// One choice for every Bot chat, kept across launches: switching Bots keeps the panel as it was.
const KEY = 'nuphos.botDetailsOpen'
const listeners = new Set<() => void>()
let open: boolean | undefined
// The Bot chat whose floating details a press outside closed, without changing the choice.
let dismissedFor: string | null = null
// Bot chats with no room for the details beside them: there the details start closed and
// open only as a popover, peeked at without changing the choice the chat goes back to.
const narrow = new Set<string>()
let peek: string | null = null
// Asks to show a Bot's Access section; the section scrolls itself into view and takes the ask.
let accessAsks = 0
let accessAsked = false
// Asks to show one of a Bot's Triggers; its row opens, scrolls into view and takes the ask.
let triggerAsks = 0
let triggerAsked: string | null = null
// A Bot whose settings were asked for from somewhere else. Until its own panel takes the
// ask, only that Bot's details are open, so the chat you are leaving does not flash them.
let settingsAsk: string | null = null
// The chat in front, so an ask that never reaches its panel does not hide every other Bot.
let notedSession: string | null | undefined
let notedBot: string | null | undefined
// Change avatar from a menu: the panel opens the face picker once, then drops this.
let faceAsk: string | null = null
let faceAsks = 0

function saved(): boolean {
  if (open === undefined) {
    try {
      open = localStorage.getItem(KEY) === '1'
    } catch {
      open = false
    }
  }

  return open
}

function notify() {
  for (const listener of listeners) listener()
}

export function isBotDetailsOpen(bot: string): boolean {
  // Editing another Bot hides this chat's details until that Bot's panel is the one showing.
  if (settingsAsk && settingsAsk !== bot) return false
  if (settingsAsk === bot) return true
  if (narrow.has(bot)) return peek === bot

  return saved() && dismissedFor !== bot
}

/** Opens this Bot's details. Its own panel then keeps them open the usual way. */
export function showBotSettings(bot: string): void {
  settingsAsk = bot
  notify()
}

/** Drops an edit that never reached the Bot's chat, so the chat you are in keeps its details. */
export function cancelBotSettings(bot: string): void {
  if (settingsAsk !== bot && faceAsk !== bot) return
  if (settingsAsk === bot) settingsAsk = null
  if (faceAsk === bot) faceAsk = null
  notify()
}

/**
 * The chat now in front, and its Bot when this view is that Bot's own chat.
 * `bot` stays undefined until the chat has loaded. A task, a group chat, or a
 * different Bot drops an edit that this chat is not going to show.
 */
export function noteVisibleChat(sessionId: string | null, bot: string | null | undefined): void {
  const sameSession = notedSession === sessionId

  if (sameSession && (bot === undefined || bot === notedBot)) return
  notedSession = sessionId
  if (bot !== undefined) notedBot = bot
  if (bot === undefined) return

  let changed = false

  if (settingsAsk && settingsAsk !== bot) {
    settingsAsk = null
    changed = true
  }
  if (faceAsk && faceAsk !== bot) {
    faceAsk = null
    changed = true
  }
  if (changed) notify()
}

/** Change avatar: open this Bot's settings and, once its panel is up, the face picker. */
export function askBotFace(bot: string): void {
  faceAsk = bot
  faceAsks += 1
  showBotSettings(bot)
}

/** The panel takes a face edit asked for this Bot, once. */
export function takeBotFaceAsk(bot: string): boolean {
  if (faceAsk !== bot) return false
  faceAsk = null
  notify()

  return true
}

/** Tells the store whether this Bot's chat has room for its details; either way they close. */
export function setBotDetailsNarrow(bot: string, next: boolean): void {
  if (next === narrow.has(bot)) return
  if (next) narrow.add(bot)
  else narrow.delete(bot)
  if (peek === bot) peek = null
  notify()
}

export function setBotDetailsOpen(bot: string, next: boolean): void {
  // The panel is taking the edit, or the person closed it: the one-shot ask is done.
  if (settingsAsk === bot) settingsAsk = null
  if (narrow.has(bot)) {
    peek = next ? bot : null
    notify()

    return
  }
  open = next
  dismissedFor = null
  try {
    localStorage.setItem(KEY, next ? '1' : '0')
  } catch {
    // Without storage the choice still holds until the app closes.
  }
  notify()
}

/** Closes a floating popover as a press outside does: in this Bot's chat only, saving nothing. */
export function dismissBotDetails(bot: string): void {
  // Narrow, only the look closes: wide again, the details are back as saved.
  if (narrow.has(bot)) peek = null
  else dismissedFor = bot
  notify()
}

/** Opens Bot details at its Access section, as the chat's choose-access banner does. */
export function showBotAccess(bot: string): void {
  accessAsks++
  accessAsked = true
  setBotDetailsOpen(bot, true)
}

/** Whether the Access section was asked for since it last looked; asking again changes `useBotAccessAsks`. */
export function takeBotAccessAsk(): boolean {
  const asked = accessAsked

  accessAsked = false

  return asked
}

/** Opens Bot details at one Trigger, as a chat line naming it does. */
export function showBotTrigger(bot: string, triggerId: string): void {
  triggerAsks++
  triggerAsked = triggerId
  setBotDetailsOpen(bot, true)
}

/** The Trigger asked for since the section last looked, if it is one of `ids`. */
export function takeBotTriggerAsk(ids: string[]): string | null {
  const asked = triggerAsked && ids.includes(triggerAsked) ? triggerAsked : null

  if (asked) triggerAsked = null

  return asked
}

function subscribe(listener: () => void) {
  listeners.add(listener)

  return () => listeners.delete(listener)
}

export function useBotDetailsOpen(bot: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isBotDetailsOpen(bot),
    () => false,
  )
}

export function useBotAccessAsks(): number {
  return useSyncExternalStore(
    subscribe,
    () => accessAsks,
    () => 0,
  )
}

export function useBotTriggerAsks(): number {
  return useSyncExternalStore(
    subscribe,
    () => triggerAsks,
    () => 0,
  )
}

export function useBotSettingsAsk(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => settingsAsk,
    () => null,
  )
}

/** A value for each face edit still waiting on this Bot's panel, else 0. */
export function useBotFaceAsk(bot: string): number {
  return useSyncExternalStore(
    subscribe,
    () => (faceAsk === bot ? faceAsks : 0),
    () => 0,
  )
}

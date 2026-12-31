import { useEffect, useRef } from 'react'

import { isImeEscape } from '../../../lib/imeEscape'

import { caretAtEdge, historyStep, IDLE_CURSOR, recallKey } from './composerRecall'
import { focusAtEnd, restoreEditorText, serializeNode } from './composerSerialize'

import type { ComposerRecall } from './composerRecall'
import type { ComposerState } from './useComposerState'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

/** Replace the composer's content, caret at the end. */
function replaceDraft(state: ComposerState, text: string, filePaths: string[] = []) {
  const el = state.ref.current

  if (!el) return
  restoreEditorText(el, text)
  if (filePaths.length > 0)
    state.setFilePaths((prev) => Array.from(new Set([...prev, ...filePaths])))
  state.syncEmpty()
  focusAtEnd(el)
}

/** The editor's text on each side of the caret, or null with no caret in it. */
function textAroundCaret(el: HTMLDivElement | null, checkWrap: boolean): [string, string] | null {
  const selection = window.getSelection()

  if (!el || !selection?.rangeCount || !selection.isCollapsed) return null
  const caret = selection.getRangeAt(0)

  if (!el.contains(caret.startContainer) || !el.contains(caret.endContainer)) return null
  const before = document.createRange()
  const after = document.createRange()

  before.selectNodeContents(el)
  before.setEnd(caret.startContainer, caret.startOffset)
  after.selectNodeContents(el)
  after.setStart(caret.endContainer, caret.endOffset)

  // A recalled single paragraph can span several rows without a newline.
  if (checkWrap) {
    const rows = before.getClientRects()
    const first = rows.item(0)
    const last = caret.getClientRects().item(0) ?? rows.item(rows.length - 1)

    if (first && last && first.height > 0 && last.top >= first.bottom) return null
  }

  return [rangeText(before, true), rangeText(after, false)]
}

function rangeText(range: Range, before: boolean) {
  const holder = document.createElement('span')

  holder.append(range.cloneContents())
  // Only the first block wrapper adds a synthetic break. Real leading
  // breaks place the caret below the first row even with no text above it.
  const text = serializeNode(holder)

  return before && (holder.firstChild?.nodeName === 'DIV' || holder.firstChild?.nodeName === 'P')
    ? text.slice(1)
    : text
}

/** Esc takes back a just-sent message; Up/Down walk your sent messages. */
export function useComposerRecall(
  state: ComposerState,
  readOnly: boolean,
  recall: ComposerRecall | undefined,
  hasPendingPaste: () => boolean,
) {
  const cursor = useRef(IDLE_CURSOR)
  const history = recall?.history
  const sent = history?.length ?? 0

  // A new send starts browsing over from the newest message.
  useEffect(() => {
    cursor.current = IDLE_CURSOR
  }, [sent])

  /** True when the key was a recall and is handled. */
  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>): boolean {
    const native = e.nativeEvent as globalThis.KeyboardEvent & { keyCode?: number }
    // Asked before any other check, so it always sees the Escape the input method took.
    const imeEscape = e.key === 'Escape' && isImeEscape(native)
    const key =
      recall && !readOnly
        ? recallKey({
            key: e.key,
            composing:
              imeEscape ||
              state.composingRef.current ||
              native.isComposing ||
              native.keyCode === 229,
            modified: e.shiftKey || e.altKey || e.metaKey || e.ctrlKey,
          })
        : null

    // Any other key that edits ends browsing; the text is now your own draft.
    if (!key && (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete'))
      cursor.current = IDLE_CURSOR
    // A pending image has no serialized text or local path yet. Replacing
    // the draft would erase its marker before the clipboard read finishes.
    if (!recall || !key || hasPendingPaste()) return false
    if (key === 'retract') {
      // Only an empty composer, so a draft is never swapped out. With nothing
      // to take back, Esc falls through to stopping the turn.
      const retracted = state.isEmpty && state.filePaths.length === 0 ? recall.retract() : null

      if (!retracted) return false
      e.preventDefault()
      void retracted.then((draft) => {
        // Typed into meanwhile: what you typed wins.
        if (!draft || hasPendingPaste() || state.readText().trim()) return
        replaceDraft(state, draft.text, draft.filePaths)
        void draft.undone?.then((undone) => {
          // The message stayed sent: drop the copy, unless it was edited since.
          if (!undone || hasPendingPaste() || state.readText().trim() !== draft.text.trim()) return
          state.setFilePaths((prev) => prev.filter((path) => !draft.filePaths.includes(path)))
          replaceDraft(state, '')
        })
      })

      return true
    }
    const browsing = cursor.current.index !== null
    const around = textAroundCaret(state.ref.current, key === 'up' && browsing)
    const step =
      around && caretAtEdge(around[0], around[1], key, browsing)
        ? historyStep(cursor.current, key, recall.history, state.readText())
        : null

    if (!step) return false
    e.preventDefault()
    cursor.current = step.cursor
    replaceDraft(state, step.text)

    return true
  }

  return { onKeyDown }
}

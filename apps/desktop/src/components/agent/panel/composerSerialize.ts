import { t } from '../../../i18n'
import { svg } from '../../../lib/atlas-link-mention/icons'
import { isAtlasUrl, renderMentionChip } from '../../../lib/atlasLinkMention'
import { pastesAsChip, splitPastedText } from '../../../lib/pastedText'

import { countRefKinds, nextRefNumber, refKind } from './attachmentRefs'
import { pastePieces } from './composerPaste'
import { pastedTextChip } from './composerPastedText'

import type { RefCounts, RefKind } from './attachmentRefs'

const MEDIA_REF = /\[(Image|Video) #(\d+)\]/

// ------------------------------------------------------------------------
// Attachment references: an "Image N" / "Video N" chip marks where the Nth
// attached image or video belongs in the message, and sends as the plain token
// `[Image #N]` / `[Video #N]`.
// ------------------------------------------------------------------------
const chipLabel = (kind: RefKind, n: string): string =>
  kind === 'video' ? t('Video {n}', { n }) : t('Image {n}', { n })

export function mediaRefChip(kind: RefKind, n: number): HTMLElement {
  const chip = document.createElement('span')
  const thumb = document.createElement('span')

  chip.className = 'attachment-chip'
  chip.contentEditable = 'false'
  chip.dataset.mediaRef = kind
  chip.dataset.refN = String(n)
  thumb.className = 'attachment-chip-thumb'
  if (kind === 'video') {
    thumb.dataset.video = ''
    thumb.innerHTML = svg('video')
  } else thumb.innerHTML = svg('image')
  chip.append(thumb, chipLabel(kind, String(n)))

  return chip
}

/** Put a reference chip at the caret for each image or video new to `attached`. */
export function insertMediaRefs(
  el: HTMLDivElement,
  attached: string[],
  paths: string[],
  marker?: HTMLElement,
): boolean {
  const counts = countRefKinds(attached)
  const fresh = [...new Set(paths)].filter((p) => refKind(p) && !attached.includes(p))

  fresh.forEach((path, i) => {
    const kind = refKind(path)!
    const chip = mediaRefChip(kind, nextRefNumber(counts, kind))

    if (marker && i === 0) marker.replaceWith(chip)
    else insertChipIntoEditor(el, chip)
  })
  if (!fresh.length) marker?.remove()

  return fresh.length > 0
}

/** Drop the chips of a removed attachment and close the gap in the later numbers. */
export function renumberMediaRefs(el: HTMLElement, kind: RefKind, removed: number) {
  for (const chip of el.querySelectorAll<HTMLElement>(`[data-media-ref="${kind}"]`)) {
    const n = Number(chip.dataset.refN)

    if (n === removed) {
      // Take the space the chip was inserted with, so no gap is left behind.
      const next = chip.nextSibling

      if (next?.nodeType === Node.TEXT_NODE)
        next.textContent = next.textContent?.replace(/^ /, '') ?? ''
      chip.remove()
    } else if (n > removed) chip.replaceWith(mediaRefChip(kind, n - 1))
  }
}

// ------------------------------------------------------------------------
// Serialization: walk the editor's DOM and produce plain text. Mention
// chips serialize back to their underlying URL so the agent always receives
// the canonical link, not the human-friendly label.
// ------------------------------------------------------------------------
export function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  if (node.nodeName === 'BR') return '\n'
  if (node instanceof HTMLElement) {
    if (node.dataset.pendingImage !== undefined) return ''
    if (node.dataset.atlasUrl) return node.dataset.atlasUrl
    if (node.dataset.mediaRef)
      return `[${node.dataset.mediaRef === 'video' ? 'Video' : 'Image'} #${node.dataset.refN ?? ''}]`
    if (node.dataset.pastedText !== undefined) return node.dataset.pastedText
    if (node.nodeName === 'DIV' || node.nodeName === 'P') {
      // Browsers wrap soft-broken lines in <div>/<p> on contenteditable.
      // Treat them as line breaks.
      const inner = Array.from(node.childNodes).map(serializeNode).join('')

      return `\n${inner}`
    }

    return Array.from(node.childNodes).map(serializeNode).join('')
  }

  return ''
}

export function readEditorText(el: HTMLDivElement | null): string {
  if (!el) return ''

  return serializeNode(el).replace(/^\n+/, '')
}

/**
 * Rebuild the editor from serialized text, turning Nuphos links back into
 * chips. `[Image #N]` becomes a chip only when the caller restores the same
 * images (a draft); a recalled message has none, so it stays plain text.
 */
/** Focus the editor with the caret after its last character. */
export function focusAtEnd(el: HTMLElement) {
  el.focus({ preventScroll: true })
  const caret = document.createRange()

  caret.selectNodeContents(el)
  caret.collapse(false)
  window.getSelection()?.removeAllRanges()
  window.getSelection()?.addRange(caret)
}

/** `focusAtEnd` on the next frame; returns its cancel, for an effect. */
export function focusAtEndSoon(ref: { current: HTMLElement | null }) {
  const frame = window.requestAnimationFrame(() => {
    // A textarea on screen with the keyboard, such as a comment on a page, keeps it. One just
    // hidden by a chat switch is still the active element on this frame.
    const active = document.activeElement

    if (ref.current && !(active?.tagName === 'TEXTAREA' && active.checkVisibility()))
      focusAtEnd(ref.current)
  })

  return () => window.cancelAnimationFrame(frame)
}

export function restoreEditorText(
  el: HTMLDivElement,
  text: string,
  counts: RefCounts = { image: 0, video: 0 },
) {
  const nodes: Node[] = []

  for (const segment of splitPastedText(text)) {
    if (segment.pasted) nodes.push(pastedTextChip(segment.text))
    else restoreLines(nodes, segment.text, counts)
  }
  el.replaceChildren(...nodes)
}

function restoreLines(nodes: Node[], text: string, counts: RefCounts) {
  text.split('\n').forEach((line, index) => {
    if (index > 0) nodes.push(document.createElement('br'))
    // split() with two capture groups yields text, kind, N, text, ...
    const pieces = line.split(MEDIA_REF)

    for (let i = 0; i < pieces.length; i += 3) {
      const [segment, word, digits] = pieces.slice(i, i + 3)

      for (const part of segment.split(/(\S+)/)) {
        if (!part) continue
        nodes.push(isAtlasUrl(part) ? renderMentionChip(part) : document.createTextNode(part))
      }
      if (!word) continue
      const kind = word.toLowerCase() as RefKind
      const n = Number(digits)

      nodes.push(
        n >= 1 && n <= counts[kind]
          ? mediaRefChip(kind, n)
          : document.createTextNode(`[${word} #${digits}]`),
      )
    }
  })
}

// ------------------------------------------------------------------------
// Mention chip insertion. The chip's icon + label are produced by
// renderMentionChip, which parses the URL into a typed target, picks an
// icon, and asynchronously refines the label by fetching the resource.
//
// `appendToEnd` forces the insertion to land at the editor tail even if the
// user's caret was parked mid-draft. The seeded "Open in chat" flow uses
// this so seeds never split an in-progress message.
// ------------------------------------------------------------------------
export function insertMentionIntoEditor(
  el: HTMLDivElement,
  url: string,
  opts?: { appendToEnd?: boolean },
) {
  insertChipIntoEditor(el, renderMentionChip(url), opts)
}

export function insertChipIntoEditor(
  el: HTMLDivElement,
  chip: HTMLElement,
  opts?: { appendToEnd?: boolean },
) {
  el.focus()
  const sel = window.getSelection()
  let range: Range

  if (!opts?.appendToEnd && sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
    range = sel.getRangeAt(0)
    range.deleteContents()
  } else {
    range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
  }
  // Pad with a leading space if the previous character isn't whitespace, so
  // multiple chips don't visually fuse together.
  const before = readEditorText(el)

  if (before && !/\s$/.test(before)) {
    range.insertNode(document.createTextNode(' '))
    range.collapse(false)
  }
  range.insertNode(chip)
  const trailing = document.createTextNode(' ')

  chip.after(trailing)
  range.setStartAfter(trailing)
  range.setEndAfter(trailing)
  if (sel) {
    sel.removeAllRanges()
    sel.addRange(range)
  }
}

export function insertTextIntoEditor(
  el: HTMLDivElement,
  text: string,
  opts?: { appendToEnd?: boolean },
) {
  el.focus()
  const sel = window.getSelection()
  let range: Range

  if (!opts?.appendToEnd && sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
    range = sel.getRangeAt(0)
    range.deleteContents()
  } else {
    range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
  }
  const before = readEditorText(el)
  // A multi-line block starts on its own line; inline text only needs a space.
  const block = text.includes('\n')

  if (before && !(block ? /\n$/ : /\s$/).test(before)) {
    range.insertNode(document.createTextNode(block ? '\n' : ' '))
    range.collapse(false)
  }
  const node = document.createTextNode(text)

  range.insertNode(node)
  range.setStartAfter(node)
  range.setEndAfter(node)
  if (sel) {
    sel.removeAllRanges()
    sel.addRange(range)
  }
}

export function handleComposerPasteText(
  el: HTMLDivElement,
  raw: string,
  insertMention: (url: string) => void,
) {
  if (pastesAsChip(raw)) {
    insertChipIntoEditor(el, pastedTextChip(raw))

    return
  }
  for (const piece of pastePieces(raw, isAtlasUrl)) {
    if ('url' in piece) insertMention(piece.url)
    else document.execCommand('insertText', false, piece.text)
  }
}

/** Takes a removed file's tokens out of the editor; false when it could have none. */
export function dropMediaRefs(el: HTMLElement, filePaths: string[], removed: string): boolean {
  const kind = refKind(removed)

  if (!kind) return false
  const n = filePaths.filter((p) => refKind(p) === kind).indexOf(removed) + 1

  if (n === 0) return false
  renumberMediaRefs(el, kind, n)

  return true
}

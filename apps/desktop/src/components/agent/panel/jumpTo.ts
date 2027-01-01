/**
 * Scrolls to a chat post or conversation message and flashes it, if it is on screen. At once: a
 * glide has not left the bottom yet if the chat renders or changes size as it starts, and a chat
 * still at its bottom is kept there (useStickToBottom), which drops the glide.
 */
export function jumpTo(id: string) {
  const key = CSS.escape(id)
  const target = document.querySelector<HTMLElement>(
    `[data-post-id="${key}"], [data-message-id="${key}"]`,
  )

  if (!target) return
  target.scrollIntoView({ block: 'center', behavior: 'instant' })
  target.classList.remove('cell-flash')
  requestAnimationFrame(() => target.classList.add('cell-flash'))
}

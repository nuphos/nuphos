/** The selected text, when part of the selection is inside `post`; one that only touches it is not. */
export function selectedIn(post: Element): string {
  const selection = window.getSelection()

  if (!selection || selection.isCollapsed) return ''
  const selected = selection.getRangeAt(0)
  const inPost = document.createRange()

  inPost.selectNodeContents(post)
  if (selected.compareBoundaryPoints(Range.START_TO_START, inPost) > 0)
    inPost.setStart(selected.startContainer, selected.startOffset)
  if (selected.compareBoundaryPoints(Range.END_TO_END, inPost) < 0)
    inPost.setEnd(selected.endContainer, selected.endOffset)

  return inPost.toString().trim() ? selection.toString() : ''
}

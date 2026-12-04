import type { Locator } from 'playwright-core'

// Why a held desktop is not exactly the area under its view's header, with nothing drawn
// over its bar or I'm done, or '' when it is.
export function heldMisfit(card: Locator) {
  return card.evaluate((card) => {
    const area = card.closest('.header-edge')?.getBoundingClientRect()
    const bar = [...card.querySelectorAll('span')].find(
      (each) => each.textContent === 'You’re in control',
    )
    const overlay = bar?.closest('.fixed')
    const held = overlay?.getBoundingClientRect()
    const done = [...card.querySelectorAll('.fixed button')].find(
      (each) => each.textContent === 'I’m done',
    )
    // On top where it is drawn: a sidebar or a header over it would be hit instead.
    const onTop = (el: Element | undefined) => {
      const box = el?.getBoundingClientRect()

      if (!box || !overlay) return false
      const points = [
        [box.left + 2, box.top + box.height / 2],
        [box.right - 2, box.top + box.height / 2],
      ] as const

      return points.every(([x, y]) => overlay.contains(document.elementFromPoint(x, y)))
    }

    if (!area) return `the held desktop ${JSON.stringify(held)} is in no view`
    if (
      !held ||
      Math.abs(held.left - area.left) > 1 ||
      Math.abs(held.top - area.top) > 1 ||
      Math.abs(held.width - area.width) > 1 ||
      Math.abs(held.height - area.height) > 1
    )
      return `the held desktop ${JSON.stringify(held)} is not the view ${JSON.stringify(area)}`
    if (!onTop(bar)) return 'something is drawn over the bar'
    if (!onTop(done)) return 'something is drawn over I’m done'

    return ''
  })
}

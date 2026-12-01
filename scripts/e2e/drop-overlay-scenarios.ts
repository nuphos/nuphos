// The "Drop to attach" frame a file drag raises over a chat. It covers a square pane inside a
// rounded sheet that clips it, so a frame laid edge to edge lost its corners to that clip.
import { join } from 'node:path'

import { artifacts, until } from './processes.ts'

import type { Page } from 'playwright-core'

/** The corners whose arc on the frame's outer edge leaves the rounded box clipping it. */
const clippedCorners = () => {
  const label = [...document.querySelectorAll('span')].find(
    (span) => span.textContent === 'Drop to attach',
  )
  const frame = label?.parentElement

  if (!frame) return
  let clip = frame.parentElement

  while (clip) {
    const style = getComputedStyle(clip)

    if (style.overflowX !== 'visible' && Number.parseFloat(style.borderTopLeftRadius) > 0) break
    clip = clip.parentElement
  }
  if (!clip) return
  const o = frame.getBoundingClientRect()
  const c = clip.getBoundingClientRect()
  const r = Number.parseFloat(getComputedStyle(frame).borderTopLeftRadius) || 0
  const R = Number.parseFloat(getComputedStyle(clip).borderTopLeftRadius)
  const inside = (x: number, y: number) => {
    if (x < c.left - 0.5 || x > c.right + 0.5 || y < c.top - 0.5 || y > c.bottom + 0.5) return false
    // The nearest point of the clip's rounded corners' centre lines; inside means within R of it.
    const cx = Math.min(Math.max(x, c.left + R), c.right - R)
    const cy = Math.min(Math.max(y, c.top + R), c.bottom - R)

    return Math.hypot(x - cx, y - cy) <= R + 0.5
  }
  const corners = [
    ['top left', o.left + r, o.top + r, -1, -1],
    ['top right', o.right - r, o.top + r, 1, -1],
    ['bottom left', o.left + r, o.bottom - r, -1, 1],
    ['bottom right', o.right - r, o.bottom - r, 1, 1],
  ] as const

  return {
    frame: `${String(Math.round(o.width))}x${String(Math.round(o.height))} with a ${String(r)} px radius`,
    clip: `${String(Math.round(c.width))}x${String(Math.round(c.height))} with a ${String(R)} px radius`,
    clipped: corners
      .filter(([, x, y, sx, sy]) =>
        Array.from({ length: 10 }, (_, i) => (i / 9) * (Math.PI / 2)).some(
          (a) => !inside(x + sx * r * Math.cos(a), y + sy * r * Math.sin(a)),
        ),
      )
      .map(([name]) => name),
  }
}

/** Drags a file over the open chat's composer, checks the frame, and lets the drag go. */
export async function checkDropFrame(page: Page, pane: string) {
  const composer = page.getByRole('textbox', { name: 'Message' }).last()
  const files = await page.evaluateHandle(() => {
    const data = new DataTransfer()

    data.items.add(new File(['e2e'], 'e2e.txt', { type: 'text/plain' }))

    return data
  })

  await composer.waitFor()
  await composer.dispatchEvent('dragenter', { dataTransfer: files })
  await composer.dispatchEvent('dragover', { dataTransfer: files })
  try {
    await page.getByText('Drop to attach', { exact: true }).waitFor()
    const shape = await page.evaluate(clippedCorners)

    await page.screenshot({ path: join(artifacts, `drop-overlay-${pane}.png`) })
    if (!shape) throw new Error(`In ${pane}, the drop frame or the box clipping it is missing`)
    if (shape.clipped.length > 0)
      throw new Error(
        `In ${pane}, the ${shape.frame} drop frame is cut off by its ${shape.clip} sheet at the ` +
          `${shape.clipped.join(', ')} corner${shape.clipped.length > 1 ? 's' : ''}`,
      )
  } finally {
    await composer.dispatchEvent('dragleave', { dataTransfer: files })
    await until(
      'the drop frame to go once the drag leaves',
      async () => (await page.getByText('Drop to attach', { exact: true }).count()) === 0,
    )
  }
}

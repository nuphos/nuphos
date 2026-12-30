// An inline visualization runs in the reply, and reaches nothing without a click (#5394).
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'

import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Locator, Page } from 'playwright-core'

/** A listener that records the first line of every request it gets. */
async function listen() {
  const hits: string[] = []
  const server = createServer((socket) => {
    socket.once('data', (data) => {
      hits.push(data.toString().split('\r\n')[0])
      socket.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n')
    })
    socket.on('error', () => {})
  })

  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))

  return { hits, server, port: (server.address() as { port: number }).port }
}

async function readMermaidScroll(preview: Locator) {
  return preview.evaluate((node) => {
    let cur: HTMLElement | null = node.parentElement

    while (cur) {
      const overflowY = getComputedStyle(cur).overflowY

      if (
        (overflowY === 'auto' || overflowY === 'scroll') &&
        cur.scrollHeight > cur.clientHeight + 40
      ) {
        return { top: cur.scrollTop, max: cur.scrollHeight - cur.clientHeight }
      }
      cur = cur.parentElement
    }

    return null
  })
}

async function verifyMermaidTheme(
  page: Page,
  preview: Locator,
  lightbox: Locator,
  colorScheme: 'dark' | 'light',
) {
  await page.emulateMedia({ colorScheme })
  await until(`html reflects ${colorScheme} theme`, () =>
    page.evaluate(
      (want) => document.documentElement.classList.contains('light') === (want === 'light'),
      colorScheme,
    ),
  )
  await preview.evaluate((node) => node.scrollIntoView({ block: 'center' }))
  await preview.locator('svg').waitFor()
  await page.waitForTimeout(200)
  await page.screenshot({ path: `${artifacts}/mermaid-inline-${colorScheme}.png` })

  await preview.click()
  await lightbox.getByTestId('mermaid-lightbox-canvas').locator('svg').waitFor()
  await page.waitForTimeout(150)
  await page.screenshot({ path: `${artifacts}/mermaid-fullscreen-${colorScheme}.png` })

  if (colorScheme === 'dark') {
    const fit = lightbox.getByRole('button', { name: 'Zoom to fit' })
    const initial = (await fit.textContent())?.trim() ?? ''

    await lightbox.getByRole('button', { name: 'Zoom in' }).click()
    await until('zoom percentage increases', async () => {
      const next = (await fit.textContent())?.trim() ?? ''

      return next !== '' && next !== initial
    })
    await fit.click()
    await until('zoom percentage resets to fit', async () => {
      return ((await fit.textContent())?.trim() ?? '') === initial
    })
  }

  await page.keyboard.press('Escape')
  await lightbox.waitFor({ state: 'detached' })
}

export const visualizeScenarios: Scenario[] = [
  {
    name: 'a visualization runs inline, inserts from its button, and cannot navigate or open a window',
    run: async (page) => {
      const { hits, server, port } = await listen()

      try {
        await newTask(page)
        await send(page, `Chart it E2E_VISUALIZE:${port} E2E_DELIVERY:visualize`)
        await page.getByText('ACK E2E_DELIVERY:visualize').waitFor()
        const frames = page.getByTestId('visualize-frame')
        const stopped = page.getByText('This visualization tried to open another page')
        const chart = page.frameLocator('[data-testid="visualize-frame"] >> nth=0')

        await chart.getByText('VIS_OK').waitFor()
        const insert = chart.getByRole('button', { name: 'Insert' })
        const composer = page.getByRole('textbox', { name: 'Message' })
        const filled = async () =>
          /Show weekly signups/.test(
            await composer.evaluate((box) =>
              box instanceof HTMLTextAreaElement ? box.value : (box.textContent ?? ''),
            ),
          )

        // Pressed from the keyboard, which goes to the focused frame. A mouse click is routed by
        // screen position, and in CI it has missed the frame for a whole minute (#9127).
        // The trial click still fails if something covers the button.
        await insert.click({ trial: true })
        await insert.press('Enter')
        await until('Insert fills the composer', filled)
        // Long enough for the refresh, the renamed frame's timer and the click to have run.
        await page.waitForTimeout(3000)
        await page.screenshot({ path: `${artifacts}/visualize.png` })
        if (hits.length) throw new Error(`A visualization reached the network: ${hits.join(', ')}`)
        // A refused navigation still ends in the frame's load event, which shows the notice.
        if ((await frames.count()) + (await stopped.count()) !== 7)
          throw new Error('A visualization is missing')
        if (readFileSync(`${artifacts}/desktop.log`, 'utf8').includes('e2e-visualize-popup'))
          throw new Error('A visualization opened a window without a click')
      } finally {
        server.close()
      }
    },
  },
  {
    name: 'a Mermaid diagram lets the chat scroll past it and opens in a zoomable fullscreen viewer',
    run: async (page) => {
      await newTask(page)
      await send(page, 'Draw the request pipeline E2E_MERMAID E2E_DELIVERY:mermaid')
      await page.getByText('ACK E2E_DELIVERY:mermaid').waitFor()

      const preview = page.getByTestId('mermaid-preview-button')

      await preview.locator('svg').waitFor()
      await page.getByText('Broken -->').waitFor()
      if (await page.getByText('Mermaid Error').count())
        throw new Error('Broken Mermaid fence showed an error banner')

      // The chat follows its newest message and can take this scroll back while the reply is
      // still settling, which would send the wheel below to whatever covers the diagram.
      await until('the Mermaid diagram stays under the pointer', async () => {
        await preview.evaluate((node) => node.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(500)

        return preview.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect()

          return node.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        })
      })
      const before = await readMermaidScroll(preview)

      if (!before) throw new Error('Chat viewport around the Mermaid diagram is not scrollable')
      const box = await preview.boundingBox()

      if (!box) throw new Error('Mermaid preview has no bounding box')
      const deltaY = before.max - before.top > 120 ? 240 : -240

      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.wheel(0, deltaY)
      await until('plain wheel over Mermaid diagram scrolls the chat', async () => {
        const now = await readMermaidScroll(preview)

        return Boolean(now) && Math.abs((now?.top ?? 0) - before.top) >= 20
      })

      const lightbox = page.getByTestId('mermaid-lightbox')

      try {
        await verifyMermaidTheme(page, preview, lightbox, 'dark')
        await verifyMermaidTheme(page, preview, lightbox, 'light')
      } finally {
        await page.emulateMedia({ colorScheme: null })
      }
    },
  },
]

// An inline visualization runs in the reply, and reaches nothing without a click (#5394).
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'

import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Locator } from 'playwright-core'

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

async function readMermaidScroll(block: Locator) {
  return block.evaluate((node) => {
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

export const visualizeScenarios: Scenario[] = [
  {
    name: 'a visualization runs inline, inserts on a click, and cannot navigate or open a window',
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

        // The reply ends scrolled to its foot, so the click first scrolls the chart back into
        // view, and a click before its frame is painted there reaches the window instead (#6556).
        await until('Insert fills the composer', async () => {
          if (await filled()) return true
          await insert.click()
        })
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
    name: 'plain wheel over an inline Mermaid diagram scrolls the conversation',
    run: async (page) => {
      await newTask(page)
      await send(page, 'Draw the request pipeline E2E_MERMAID E2E_DELIVERY:mermaid')
      await page.getByText('ACK E2E_DELIVERY:mermaid').waitFor()

      const block = page.locator('[data-streamdown="mermaid-block"]').first()

      await block.locator('svg').first().waitFor()
      await block.evaluate((node) => node.scrollIntoView({ block: 'center' }))
      await page.waitForTimeout(150)
      const before = await readMermaidScroll(block)

      if (!before) throw new Error('Chat viewport around the Mermaid diagram is not scrollable')
      const box = await block.boundingBox()

      if (!box) throw new Error('Mermaid block has no bounding box')
      const deltaY = before.max - before.top > 120 ? 240 : -240

      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.wheel(0, deltaY)
      await until('plain wheel over Mermaid diagram scrolls the chat', async () => {
        const now = await readMermaidScroll(block)

        return Boolean(now) && Math.abs((now?.top ?? 0) - before.top) >= 20
      })
    },
  },
]

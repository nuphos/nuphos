// An inline visualization runs in the reply, and reaches nothing without a click (#5394).
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'

import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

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
]

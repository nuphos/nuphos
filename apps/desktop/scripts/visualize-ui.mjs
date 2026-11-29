// Inline visualizations end to end in Chrome: an agent's channel post (the real
// ChannelMessage) and a conversation reply render in sandboxed frames while a
// person's post stays code, both buttons reach the composer (send through the
// confirmation, insert straight in), a page cannot prompt without a click, and
// the pages follow the theme. Screenshots go to the directory given, or /tmp.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const desktop = path.resolve(import.meta.dirname, '..')
const output = process.argv[2] || '/tmp/nuphos-visualize-evidence'

await mkdir(output, { recursive: true })
const server = await createServer({
  root: desktop,
  configFile: false,
  css: { postcss: desktop },
  cacheDir: '/tmp/nuphos-visualize-vite-cache',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 0, fs: { allow: [path.resolve(desktop, '..', '..')] } },
  logLevel: 'warn',
})
let browser

try {
  await server.listen()
  browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    // Classic scrollbars, as on a Mac with "Show scroll bars: Always": headless
    // Chrome hides them, which would hide an empty track beside a frame.
    ignoreDefaultArgs: ['--hide-scrollbars'],
  })
  const page = await browser.newPage({ viewport: { width: 1100, height: 980 } })
  const problems = []

  page.on('pageerror', (error) => problems.push(error.message))
  await page.addInitScript(() => {
    // Init scripts run in the sandboxed frames too, where storage is off limits.
    if (window !== window.top) return
    localStorage.setItem('nuphos.locale', 'en')
    localStorage.setItem('atlas.theme', 'light')
    // No Electron preload here: every bridge call resolves to nothing.
    window.api = new Proxy({}, { get: () => async () => undefined })
  })
  await page.goto(new URL('scripts/visualize-harness/', server.resolvedUrls.local[0]).href)
  // The agent's channel post: three live frames. Then the conversation reply's.
  await page.getByTestId('visualize-frame').nth(3).waitFor()
  const post = page.getByTestId('agent-post')
  const frames = post.frameLocator('[data-testid=visualize-frame]')

  assert.equal(await post.getByTestId('visualize-frame').count(), 3)
  await frames.nth(0).locator('rect').first().waitFor()
  await frames.nth(1).getByText('Send: compare plans').waitFor()
  await page
    .getByTestId('reply')
    .frameLocator('[data-testid=visualize-frame]')
    .locator('#reply')
    .waitFor()
  // No frame around a visualization: no border, ground or header buttons, the
  // title only names the iframe.
  const block = page.getByTestId('visualize-block').first()

  assert.deepEqual(
    await block.evaluate((el) => {
      const style = getComputedStyle(el)

      return [style.borderTopWidth, style.backgroundColor, el.querySelectorAll('button').length]
    }),
    ['0px', 'rgba(0, 0, 0, 0)', 0],
  )
  assert.equal(await block.locator('iframe').getAttribute('aria-label'), 'Weekly signups')
  assert.equal(await page.getByText('Weekly signups', { exact: true }).count(), 0)
  // The post takes the column's full width (85%, like the longest text bubble),
  // and its frames fill the bubble.
  const width = async (locator) => (await locator.boundingBox()).width
  const column = await width(page.getByTestId('channel'))
  const bubble = await width(post.locator('[data-post-id]'))

  assert.ok(Math.abs(bubble - column * 0.85) < 2, `bubble ${bubble} of ${column}`)
  // No scrollbar inside any frame: nothing takes width from the page, nothing scrolls.
  await page.waitForTimeout(300)
  for (const handle of await page.locator('[data-testid=visualize-frame]').elementHandles()) {
    const inner = await (
      await handle.contentFrame()
    ).evaluate(() => {
      const root = document.documentElement

      return [root.clientWidth, window.innerWidth, root.scrollHeight - root.clientHeight]
    })

    assert.equal(inner[0], inner[1], `a scrollbar takes ${inner[1] - inner[0]}px`)
    assert.ok(inner[2] <= 0, `content overflows by ${inner[2]}px`)
  }
  // A person's fence is shown as code, never run.
  const human = page.getByTestId('human-post')

  assert.equal(await human.locator('iframe').count(), 0)
  assert.match(await human.innerText(), /<b id="human">from a person<\/b>/)
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(output, 'light.png'), fullPage: true })
  await page.getByTestId('reply').screenshot({ path: path.join(output, 'reply.png') })

  // The frame grew to its content instead of the 160px it starts at.
  const heights = await page
    .locator('[data-testid=visualize-frame]')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))

  assert.ok(heights.every((h) => h >= 48 && h <= 900) && heights[0] > 170, String(heights))

  // A page may not prompt on its own: the host takes a request only while the
  // user is clicking in that frame. (evaluate() runs as a user gesture, so it
  // passes the page's own check; the host's is the one that counts.)
  const frame = page.frames().find((f) => f.url() === 'about:srcdoc')

  await frame.evaluate(() => {
    window.nuphos.sendPrompt('without a click')
    window.nuphos.insertPrompt('without a click')
  })
  await page.waitForTimeout(500)
  assert.equal(await page.getByTestId('visualize-confirm-text').count(), 0)
  assert.equal(await page.getByTestId('composer').inputValue(), '')

  // Insert fills the composer directly.
  await frames.nth(1).getByText('Insert: draft an email').click()
  await assert.doesNotReject(
    page.waitForFunction(
      () =>
        document.querySelector('[data-testid=composer]').value ===
        'Draft an email to the team about',
    ),
  )

  // Send opens an editable confirmation first, and sends what the user left there.
  // (After the host's one-prompt-per-800ms gap.)
  await page.waitForTimeout(900)
  await frames.nth(1).getByText('Send: compare plans').click()
  const confirm = page.getByTestId('visualize-confirm-text')

  await confirm.waitFor()
  assert.equal(await confirm.inputValue(), 'Compare the Pro and Team plans in a table.')
  await confirm.fill('Compare the Pro and Team plans in a short table.')
  // Let the dialog finish fading in before the picture.
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(output, 'confirm.png') })
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.getByText('sent: Compare the Pro and Team plans in a short table.').waitFor()

  // Cancel sends nothing.
  await page.waitForTimeout(900)
  await frames.nth(1).getByText('Send with JS').click()
  await confirm.waitFor()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.waitForTimeout(300)
  assert.equal(await page.getByTestId('sent').locator('li').count(), 1)

  // The follow-up chip is a button that goes through the same confirmation.
  await page.getByTestId('codex-followup').click()
  assert.equal(await confirm.inputValue(), 'Explain the weekly signups chart in two sentences.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.getByText('sent: Explain the weekly signups chart').waitFor()

  // Dark: the running pages repaint without a reload.
  await page.getByRole('button', { name: 'Dark' }).click()
  await frames.nth(2).getByText('dark mode').waitFor()
  const ground = await frames
    .nth(2)
    .locator('body')
    .evaluate((el) => getComputedStyle(el).color)

  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(output, 'dark.png'), fullPage: true })
  assert.notEqual(ground, 'rgb(0, 0, 0)')
  assert.deepEqual(problems, [])
  console.log(`ok: heights ${heights.map(Math.round).join(', ')}; screenshots in ${output}`)
} finally {
  await browser?.close()
  await server.close()
}

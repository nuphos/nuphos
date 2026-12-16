import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'

const playwrightPath = process.env.PLAYWRIGHT_CORE || 'playwright-core'
const { chromium } = await import(playwrightPath)
const evidence = process.env.MERMAID_EVIDENCE_DIR || '../../docs/images/mermaid-desktop'
await mkdir(evidence, { recursive: true })

const vite = spawn('./node_modules/.bin/vite', ['--config', 'vite.mermaid-preview.config.mjs'], {
  stdio: 'pipe',
})
const stopVite = () => {
  try {
    vite.kill('SIGTERM')
  } catch {
    // already exited
  }
}
process.on('exit', stopVite)

try {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch('http://127.0.0.1:52389/')
      if (res.ok) break
    } catch {
      // retry until Vite listens
    }
    await new Promise((r) => setTimeout(r, 250))
  }

  const browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_EXECUTABLE ||
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  })
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 820 },
      deviceScaleFactor: 2,
    })
    const errors = []
    const external = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue()
      external.push(route.request().url())
      return route.abort()
    })

    await page.goto('http://127.0.0.1:52389/')
    const block = page.getByTestId('mermaid-block')
    await block.waitFor({ timeout: 15000 })
    await block.getByTestId('mermaid-preview-button').locator('svg').waitFor({ timeout: 15000 })
    await page.waitForTimeout(300)

    // Verify broken mermaid diagram fell back silently to a standard code block.
    assert.equal(await page.getByTestId('mermaid-block').count(), 1)
    assert.equal(await page.locator('[data-streamdown="code-block"]').count(), 1)

    // Light inline screenshot
    await page.screenshot({ path: `${evidence}/after-light.png` })

    // Plain wheel directly over the Mermaid SVG must scroll the chat container.
    const scroller = page.getByTestId('chat-scroller')
    const box = await block.getByTestId('mermaid-preview-button').locator('svg').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const topBefore = await scroller.evaluate((el) => el.scrollTop)
    await page.mouse.wheel(0, 320)
    await page.waitForTimeout(200)
    const topAfter = await scroller.evaluate((el) => el.scrollTop)
    assert.ok(
      topAfter > topBefore + 100,
      `expected chat to scroll, got ${topBefore} -> ${topAfter}`,
    )
    await scroller.evaluate((el) => {
      el.scrollTop = 0
    })

    // Open fullscreen by clicking the diagram
    await block.getByTestId('mermaid-preview-button').click()
    const lightbox = page.getByTestId('mermaid-lightbox')
    await lightbox.waitFor()
    assert.equal(await page.evaluate(() => window.fixtureZoomClaimed), true)
    await page.waitForTimeout(250)
    await page.screenshot({ path: `${evidence}/fullscreen-light.png` })

    const zoomIn = lightbox.getByRole('button', { name: 'Zoom in' })
    const zoomOut = lightbox.getByRole('button', { name: 'Zoom out' })
    const reset = lightbox.getByRole('button', { name: 'Zoom to fit' })
    const initialText = await reset.textContent()
    await zoomIn.click()
    const afterPlus = await reset.textContent()
    assert.notEqual(afterPlus, initialText, 'Zoom in changes percentage')
    await page.evaluate(() => window.triggerClaimedZoom('in'))
    await page.waitForTimeout(100)
    const afterShortcut = await reset.textContent()
    console.log({ initialText, afterPlus, afterShortcut })
    assert.notEqual(afterShortcut, afterPlus, 'Cmd/Ctrl + shortcut zooms')
    await zoomOut.click()
    assert.equal(await reset.textContent(), afterPlus, 'Zoom out steps back')
    await reset.click()
    assert.equal(await reset.textContent(), initialText, 'Reset restores Fit')

    // Ctrl+wheel zooms in fullscreen
    const vp = lightbox.getByTestId('mermaid-lightbox-viewport')
    const vpBox = await vp.boundingBox()
    await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -120)
    await page.keyboard.up('Control')
    await page.waitForTimeout(150)
    assert.notEqual(await reset.textContent(), initialText, 'Ctrl+wheel zooms in fullscreen')

    // Esc closes fullscreen and releases zoom keys
    await page.keyboard.press('Escape')
    await lightbox.waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.fixtureZoomClaimed), false)

    // Switch to dark theme and capture dark inline + dark fullscreen
    await page.evaluate(() => {
      document.documentElement.className = 'dark'
    })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${evidence}/after-dark.png` })

    await block.getByRole('button', { name: 'View fullscreen' }).first().click()
    await lightbox.waitFor()
    await page.waitForTimeout(250)
    await page.screenshot({ path: `${evidence}/fullscreen-dark.png` })
    await lightbox.getByRole('button', { name: 'Close preview' }).click()
    await lightbox.waitFor({ state: 'hidden' })

    // Streaming mode falls back to code block without flashing diagram
    await page.evaluate(() => {
      window.setFixtureStreaming(true)
      window.setFixtureMarkdown('```mermaid\nflowchart LR\n  A[Start] --> B[Halfway')
    })
    await page.waitForTimeout(200)
    assert.equal(await page.getByTestId('mermaid-block').count(), 0)
    assert.equal(await page.locator('[data-streamdown="code-block"]').count(), 1)

    assert.deepEqual(external, [], 'no external network requests')
    assert.deepEqual(errors, [], 'no uncaught page errors')
    console.log(
      `PASS: inline scroll (${topBefore} -> ${topAfter}), fullscreen zoom/shortcuts/ctrl-wheel/Esc, broken+streaming fallbacks, light+dark rendered with 0 errors and 0 external requests`,
    )
  } finally {
    await browser.close()
  }
} finally {
  stopVite()
}

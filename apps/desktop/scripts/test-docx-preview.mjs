// Start: npx vite --config vite.docx-preview.config.mjs
// Run: CHROMIUM_EXECUTABLE=/path/to/chrome node scripts/test-docx-preview.mjs
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const evidence = process.env.DOCX_EVIDENCE_DIR || '/tmp/nuphos-docx-preview-evidence'

await mkdir(evidence, { recursive: true })
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE,
})

try {
  const page = await browser.newPage({
    viewport: { width: 1400, height: 860 },
    deviceScaleFactor: 2,
  })
  const errors = []
  const external = []

  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const url = route.request().url()

    if (url.startsWith('data:') || url.startsWith('blob:') || new URL(url).hostname === '127.0.0.1')
      return route.continue()
    external.push(url)

    return route.abort()
  })
  await page.goto('http://127.0.0.1:52388/')
  const bytesLen = await page.evaluate(() => window.fixtureDocxBytes)

  assert.ok(bytesLen > 750 * 1024, `expected >750 KiB docx, got ${bytesLen}`)
  const card = page.getByTestId('card')
  const dock = page.getByTestId('dock')

  await card.getByRole('button', { name: 'Preview briefing.docx', exact: true }).click()
  await dock.getByRole('heading', { name: 'Northstar Q4 Operations Brief', exact: true }).waitFor()
  await dock
    .getByRole('cell', { name: '<script>globalThis.docxExecuted=true</script>', exact: true })
    .waitFor()
  await dock.locator('img[alt="Fictional regional throughput bar chart"]').waitFor()
  assert.equal(await page.evaluate(() => window.docxExecuted), undefined)
  assert.equal(await dock.locator('script').count(), 0)
  assert.equal(await dock.locator('a[href^="javascript:"]').count(), 0)
  assert.equal(await dock.locator('a[href="https://example.com/release-notes"]').count(), 1)

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => (document.documentElement.className = value), theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${evidence}/docx-preview-${theme}.png`, fullPage: true })
  }

  await card.getByRole('button', { name: 'Preview locked.docx', exact: true }).click()
  await dock.getByText('This file is password-protected.', { exact: true }).waitFor()
  await card.getByRole('button', { name: 'Preview broken.docx', exact: true }).click()
  await dock.getByText('This file could not be previewed.', { exact: true }).waitFor()
  await card.getByRole('button', { name: 'Preview empty.docx', exact: true }).click()
  await dock.getByText('This file could not be previewed.', { exact: true }).waitFor()
  await card.getByRole('button', { name: 'Preview huge.docx', exact: true }).click()
  await dock.getByText('Files over 5 MB can be downloaded instead.', { exact: true }).waitFor()
  assert.equal(
    await page.evaluate(
      () =>
        window.fixtureCalls.filter((call) => call[0] === 'read' && call[1].fileId === '4').length,
    ),
    0,
  )

  await card.getByRole('button', { name: 'Show all 8 files' }).click()
  assert.equal(await card.getByRole('button', { name: 'Preview legacy.doc' }).count(), 0)
  assert.equal(await card.getByRole('button', { name: 'Preview macros.docm' }).count(), 0)
  await card.getByRole('button', { name: 'Preview mime-only', exact: true }).click()
  await dock.getByRole('heading', { name: 'Northstar Q4 Operations Brief', exact: true }).waitFor()

  assert.deepEqual(external, [], 'no document content causes external requests')
  assert.deepEqual(errors, [])
  console.log(
    `PASS: >750 KiB (${bytesLen} bytes) DOCX worker preview, Light/Dark screenshots, inert script, blocked javascript: link, embedded PNG, encrypted/corrupt/empty/oversized fallbacks, excluded .doc/.docm`,
  )
} finally {
  await browser.close()
}

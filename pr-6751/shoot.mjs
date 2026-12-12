import { chromium } from 'playwright-core'
import fs from 'node:fs'

const [, , label, outDir = 'out'] = process.argv
fs.mkdirSync(outDir, { recursive: true })
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
const cases = []
for (const locale of ['en', 'zh-CN', 'zh-TW'])
  for (const theme of ['light', 'dark'])
    for (const width of [304, 264]) cases.push({ locale, theme, width })

let failures = 0
const report = []
for (const c of cases) {
  const page = await browser.newPage({ viewport: { width: 420, height: 420 }, deviceScaleFactor: 2 })
  await page.goto(`http://localhost:5199/?locale=${c.locale}&theme=${c.theme}&width=${c.width}`)
  await page.waitForSelector('[role=progressbar]')
  await page.waitForTimeout(300)
  const measure = () =>
    page.evaluate(() => {
      const section = document.querySelector('#panel section')
      const cs = getComputedStyle(section)
      const rect = section.getBoundingClientRect()
      const inner = rect.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight)
      const bar = section.querySelector('[role=progressbar]')
      const usage = bar.parentElement
      const offenders = []
      let count = 0
      for (const el of usage.querySelectorAll('*')) {
        const r = el.getBoundingClientRect()
        count++
        if (r.width > 0 && r.right > inner + 0.5)
          offenders.push(`${el.tagName.toLowerCase()}:"${(el.textContent ?? '').slice(0, 16)}" right=${r.right.toFixed(1)}`)
      }
      for (const r of [usage.getBoundingClientRect()])
        if (r.right > inner + 0.5) offenders.push(`usage right=${r.right.toFixed(1)}`)
      const barW = bar.getBoundingClientRect().width
      const buttons = [...section.querySelectorAll('button')].map((b) => ({
        text: (b.getAttribute('aria-label') ?? b.textContent).slice(0, 24),
        bg: getComputedStyle(b).backgroundColor,
        hasUsage: b.contains(bar),
      }))
      return { inner, count, offenders, barW, sectionScroll: section.scrollWidth - section.clientWidth, buttons }
    })
  const shot = async (name, clip = true) => {
    const el = await page.$('#panel')
    await el.screenshot({ path: `${outDir}/${label}-${c.locale}-${c.theme}-${c.width}${name}.png` })
  }
  const rest = await measure()
  await shot('-rest')
  // hover over the usage rows
  const bar = await page.$('[role=progressbar]')
  const bb = await bar.boundingBox()
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2)
  await page.waitForTimeout(220)
  const hover = await measure()
  await shot('-hover')
  const wrapped = hover.buttons.some((b) => b.hasUsage && b.bg !== 'rgba(0, 0, 0, 0)')
  const modelLit = hover.buttons.at(-1).bg !== 'rgba(0, 0, 0, 0)'
  const ok = rest.offenders.length === 0 && rest.sectionScroll <= 0 && rest.barW >= 24 && wrapped && !modelLit
  if (!ok) failures++
  report.push({ ...c, ok, barW: rest.barW, offenders: rest.offenders, wrapped, modelLit })
  await page.close()
}
await browser.close()
console.log(JSON.stringify(report, null, 1))
console.log(`${label}: ${failures}/${cases.length} cases fail`)

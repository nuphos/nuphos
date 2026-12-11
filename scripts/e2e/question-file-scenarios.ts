// #6593: a file a question's body cites shows in its card, in the chat and in the Inbox.
// The files attached to a question (`files`) show there too, a video playing as in a chat.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { pushed } from './media-viewer-scenarios.ts'
import { artifacts } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const IMAGE = resolve(import.meta.dirname, '../../apps/ios/tests/fixtures/media/wide.png')
const VIDEO = resolve(import.meta.dirname, '../../apps/ios/tests/fixtures/media/clip.mp4')

async function theme(page: Page, mode: 'light' | 'dark') {
  await page.evaluate((mode) => {
    document.documentElement.classList.remove('light', 'dark')
    document.documentElement.classList.add(mode)
  }, mode)
}

// Waits until a video `selector` matches has drawn a frame.
async function framed(page: Page, selector: string) {
  await page.waitForFunction(
    (selector) =>
      [...document.querySelectorAll<HTMLVideoElement>(selector)].some(
        (v) => v.readyState >= 2 && v.videoWidth > 0,
      ),
    selector,
  )
}

export const questionFileScenarios: Scenario[] = [
  {
    name: 'a question shows the file its body cites, in its chat card and in the Inbox',
    run: async (page, stack) => {
      const group = await pushed(stack, 'header.png', readFileSync(IMAGE))
      const preview = page
        .getByRole('button', { name: /^Preview header/ })
        .filter({ visible: true })

      await newTask(page)
      await send(page, `Ask me E2E_ASK E2E_CITE:${group} E2E_DELIVERY:cited`)
      await page.getByText('ACK E2E_DELIVERY:cited').waitFor()
      await preview.first().waitFor()
      await page.screenshot({ path: `${artifacts}/question-cited-file-chat.png` })
      await page.getByRole('tab', { name: 'Inbox' }).click()
      await page
        .locator('[data-inbox-question]')
        .filter({ hasText: 'Ship the new header?' })
        .first()
        .click()
      await preview.first().waitFor()
      await page.screenshot({ path: `${artifacts}/question-cited-file-inbox.png` })
    },
  },
  {
    name: 'a question shows the files attached to it, in its chat card and in the Inbox',
    run: async (page, stack) => {
      const image = await pushed(stack, 'header.png', readFileSync(IMAGE))
      const video = await pushed(stack, 'clip.mp4', readFileSync(VIDEO), 'video/mp4')
      // An attached image is a thumbnail named by its file, as in a reply; a video, its first frame.
      const preview = page
        .getByRole('button', { name: 'header.png', exact: true })
        .filter({ visible: true })
      const play = page.getByRole('button', { name: 'Play clip.mp4' }).filter({ visible: true })

      await newTask(page)
      await send(page, `Ask me E2E_ASK E2E_FILES:${image} E2E_FILES:${video} E2E_DELIVERY:attached`)
      await page.getByText('ACK E2E_DELIVERY:attached').waitFor()
      await preview.first().waitFor()
      await play.first().waitFor()
      await page.screenshot({ path: `${artifacts}/question-files-chat.png` })
      await page.getByRole('tab', { name: 'Inbox' }).click()
      await page
        .locator('[data-inbox-question]')
        .filter({ hasText: 'Ship the attached header?' })
        .first()
        .click()
      await preview.first().waitFor()
      await play.first().waitFor()
      await framed(page, 'button video')
      for (const mode of ['light', 'dark'] as const) {
        await theme(page, mode)
        await page.screenshot({ path: `${artifacts}/question-files-inbox-${mode}.png` })
      }
      await theme(page, 'light')
      // The video plays in the viewer, as a chat's does.
      await play.first().click()
      await framed(page, 'video[controls]')
      await page.screenshot({ path: `${artifacts}/question-files-video.png` })
      await page.keyboard.press('Escape')
    },
  },
]

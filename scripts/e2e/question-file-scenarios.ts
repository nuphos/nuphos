// #6593: a file a question's body cites shows in its card, in the chat and in the Inbox.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { pushed } from './media-viewer-scenarios.ts'
import { artifacts } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

const IMAGE = resolve(import.meta.dirname, '../../apps/ios/tests/fixtures/media/wide.png')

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
]

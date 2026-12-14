// A card a Bot opens with channel_post shows the files of that post, in the Inbox.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { agentEvents } from '../agent-log.ts'
import { openBotChat } from '../channel-quotes.ts'
import { pushed } from '../media-viewer-scenarios.ts'
import { artifacts, until } from '../processes.ts'
import { send } from '../ui.ts'

import type { Scenario } from '../ui.ts'

const IMAGE = resolve(import.meta.dirname, '../../../apps/ios/tests/fixtures/media/wide.png')

const scenario: Scenario = {
  name: "a card a Bot opens with channel_post shows the post's image in the Inbox",
  run: async (page, stack) => {
    const image = await pushed(stack, 'header.png', readFileSync(IMAGE))
    const preview = page
      .getByRole('button', { name: 'header.png', exact: true })
      .filter({ visible: true })

    await openBotChat(page)
    await send(page, `Show me the header E2E_POST_CARD:${image} E2E_DELIVERY:post-card`)
    await page.getByRole('tab', { name: 'Inbox' }).click()
    await page
      .locator('[data-inbox-question]')
      .filter({ hasText: 'Ship the posted header?' })
      .first()
      .click()
    await preview.first().waitFor()
    await page.screenshot({ path: `${artifacts}/channel-post-card-files-inbox.png` })
    // Answer it, so the card does not stay in the Inbox for the scenarios after this one.
    const answered = () =>
      agentEvents(stack).filter((event) => event === 'finish E2E_DELIVERY:answered').length
    const before = answered()

    await page.getByRole('button', { name: 'E2E_DELIVERY:answered' }).last().click()
    await until('the answer to reach the Bot', async () => answered() > before)
  },
}

export default scenario

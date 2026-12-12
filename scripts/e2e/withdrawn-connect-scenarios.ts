// #5793: a Connect card whose question its agent withdrew offers nothing to do, and says why.
import { must } from './binding-access-scenarios.ts'
import { artifacts } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

export const withdrawnConnectScenarios: Scenario[] = [
  {
    name: 'a Connect card its agent withdrew says why it offers nothing to do',
    run: async (page) => {
      const asks = [
        {
          shot: 'withdrawn-connect-card',
          label: 'Connect',
          category: 'integration',
          question: 'Connect GitHub so I can read the E2E repository',
          providers: ['github'],
        },
        {
          shot: 'withdrawn-personal-connect-card',
          label: 'Connect',
          category: 'integration',
          question: 'Select your own GitHub so I can open the E2E pull request',
          credentials: [{ provider: 'personal', id: 'github' }],
        },
      ]

      const silent: string[] = []

      await newTask(page)
      for (const [index, { shot, ...ask }] of asks.entries()) {
        const marker = `connect-withdrawn-${String(index)}`

        // Asked and withdrawn in one turn, the call kept as a step as a real runtime keeps it.
        await send(
          page,
          `Connect E2E_SHOWN E2E_CALL request_user_decision ${JSON.stringify(ask)} E2E_RECHECK E2E_DELIVERY:${marker}`,
        )
        await page.getByText(`ACK E2E_DELIVERY:${marker}`).waitFor()
        const card = page.locator(`[data-decision-question="${ask.question}"]:visible`)

        await card.waitFor()
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await card.screenshot({ path: `${artifacts}/${shot}.png` })
        must(
          (await card.getByRole('button').count()) === 0,
          `a withdrawn Connect card to offer no button`,
        )
        // Both cards are shot before failing, so the run shows each one as it stands.
        const said = await card
          .getByText('This question is no longer open. It was answered elsewhere or withdrawn.')
          .waitFor({ timeout: 10_000 })
          .then(() => true)
          .catch(() => false)

        await card.screenshot({ path: `${artifacts}/${shot}.png` })
        if (!said) silent.push(shot)
      }
      must(
        silent.length === 0,
        `a withdrawn Connect card to say why (silent: ${silent.join(', ')})`,
      )
    },
  },
]

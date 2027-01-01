// Dashboards are retiring into Boards (#7457), in the app against the real backend.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import { api, memberId, seedDashboard } from './dashboard-scenarios.ts'
import { openDashboardsPage, shot } from './dashboard-ui-scenarios.ts'

import type { Scenario } from './ui.ts'

export const dashboardRetirementScenario: Scenario = {
  // #7457: a converted dashboard is read-only and leads to its Board.
  name: 'no dashboard can be created, and a converted one is read-only and opens its Board',
  expected: /"error_code":"(dashboards_retired|dashboard_converted)"/,
  run: async (page, stack) => {
    const owner = api(stack, stack.token)
    const ownerId = await memberId(stack, stack.token, stack.teamId, stack.email)
    const id = seedDashboard(stack, ownerId, 'Converted E2E')
    const path = `/teams/${stack.teamId}/dashboards/${id}`
    const panel = await owner('POST', `${path}/panels`, {
      title: 'Spend',
      kind: 'scalar',
      code: 'export default async () => ({ kind: "scalar", title: "Spend", value: 1 })',
    })

    if (panel.status !== 201) throw new Error(`No panel: ${String(panel.status)}`)
    const create = await owner('POST', `/teams/${stack.teamId}/dashboards`, { name: 'No more' })

    if (create.status !== 410) throw new Error(`create answered ${String(create.status)}`)
    execFileSync(
      'bun',
      ['scripts/convert-dashboards-to-boards.ts', '--apply', '--team', stack.teamId],
      {
        cwd: resolve(import.meta.dirname, '../../apps/backend'),
        env: { ...process.env, ...stack.backendEnv },
        timeout: 120_000,
      },
    )
    const edit = await owner('PUT', path, { cadence: 'daily' })

    if (edit.status !== 409) throw new Error(`editing it answered ${String(edit.status)}`)

    await openDashboardsPage(page, stack)
    await page
      .getByRole('row', { name: /Converted E2E/ })
      .getByRole('button', { name: /Converted E2E/ })
      .click()
    await page.getByText('This dashboard is now a Board and is read-only.').waitFor()
    if ((await page.getByRole('button', { name: 'Add Panel', exact: true }).count()) > 0)
      throw new Error('A converted dashboard still offers Add Panel')
    await shot(page, '9b-converted')
    await page.getByRole('button', { name: 'Open board', exact: true }).click()
    await page.getByRole('button', { name: 'Refresh data', exact: true }).waitFor()
    await shot(page, '9c-board')
  },
}

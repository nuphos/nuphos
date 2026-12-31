// #7289: with no model-scoped usage in the runtime menu, a runtime's name still shows whole beside
// its update badge, and when it is used up and selected. The badges are real: this computer has
// Claude Code and Codex CLIs pinned to releases npm has already passed.
import { newerVersion } from '../../../apps/desktop/src/lib/agentUpdate.ts'
import { install } from '../agent-provider-scenarios.ts'
import { appDeviceId } from '../backend-log.ts'
import { computerWithUsage } from '../channel-helpers.ts'
import { artifacts, until } from '../processes.ts'
import { checkFit } from '../runtime-menu-fit.ts'
import { newTask, pickInRow } from '../ui.ts'
import { agents, claude } from '../usage-fixtures.ts'

import { closeMenus, openSubmenu, settled, theme } from './runtime-menu-1-quota-order.ts'
import { check } from './runtime-usage-rows.ts'

import type { Scenario } from '../ui.ts'
import type { Locator } from 'playwright-core'

const COMPUTER = 'Names Mac'
const OLDER = [
  ['codex', 'codex', '@openai/codex', '0.172.0'],
  ['claude-code', 'claude', '@anthropic-ai/claude-code', '2.1.332'],
] as const
const NAMES = ['Claude Code', 'Codex', 'DeepSeek Harness', 'Grok Build']

/** Each runtime's name as drawn: its hover title, and whether all of it shows. */
const drawnNames = (submenu: Locator) =>
  submenu.evaluate((root) =>
    [...root.querySelectorAll('[role="menuitem"]')].flatMap((row) => {
      const name = row.querySelector('.truncate')

      if (!name || !row.querySelector('[role="img"]')) return []

      return [
        {
          name: name.textContent ?? '',
          title: name.getAttribute('title'),
          whole: name.clientWidth > 0 && name.scrollWidth <= name.clientWidth,
          width: name.clientWidth,
          badge: row.textContent?.includes('Update available') ?? false,
        },
      ]
    }),
  )

const scenario: Scenario = {
  name: "the runtime menu keeps every runtime's name whole beside its update badge",
  run: async (page, stack) => {
    let deviceId: string | undefined
    const uninstall: (() => void)[] = []
    let forget: (() => void) | undefined
    const { antigravity: _scoped, ...unscopedAgents } = agents
    const { seven_day_opus: _opus, ...unscopedClaude } = claude

    await until('the app to open its tunnel', async () => {
      deviceId = appDeviceId(stack)

      return deviceId
    })
    await theme(page, 'light')

    try {
      for (const [, bin, pkg, version] of OLDER)
        uninstall.push(await install(bin, `${pkg}@${version}`))
      const { clis, latest } = await page.evaluate(async () => {
        const { agents } = await window.api.localRuntimeRefresh()

        return {
          clis: { codex: agents.codex.cli, 'claude-code': agents['claude-code'].cli },
          latest: await window.api.localRuntimeLatestAgentVersions(),
        }
      })
      const found = OLDER.map(([provider, , , version]) => ({
        provider,
        pinned: version,
        version: clis[provider]?.version,
        latest: latest[provider],
      }))

      console.log(`#7289 versions: ${JSON.stringify(found)}`)
      check(
        'the app runs the pinned CLIs and knows a newer release of each',
        found.every(
          ({ pinned, version, latest }) =>
            version === pinned && latest !== undefined && newerVersion(latest, pinned),
        ),
        found,
      )
      // Reports usage as this computer, whose own tunnel waits meanwhile.
      forget = await computerWithUsage(
        stack,
        COMPUTER,
        deviceId,
        undefined,
        unscopedClaude,
        unscopedAgents,
      )
      // Registering a computer again keeps the name it has, so this one is renamed.
      const renamed = await fetch(
        `${stack.apiUrl}/agent/devices/${deviceId ?? ''}?teamId=${stack.teamId}`,
        {
          method: 'PATCH',
          headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ label: COMPUTER }),
        },
      )

      if (!renamed.ok) throw new Error(`Renaming answered ${String(renamed.status)}`)
      await newTask(page)
      await openSubmenu(page, COMPUTER)
      await pickInRow(page, COMPUTER, /^Codex/)
      const submenu = await openSubmenu(page, COMPUTER)

      for (const name of ['Codex', 'Claude Code'])
        await submenu
          .getByRole('menuitem', { name: new RegExp(`^${name}`) })
          .getByText('Update available')
          .waitFor({ timeout: 30_000 })
      await settled(page)
      await page.screenshot({ path: `${artifacts}/runtime-menu-names-light.png` })
      await theme(page, 'dark')
      await settled(page)
      await page.screenshot({ path: `${artifacts}/runtime-menu-names-dark.png` })
      await theme(page, 'light')

      const names = await drawnNames(submenu)

      console.log(`#7289 names: ${JSON.stringify(names)}`)
      check(
        'Codex, used up and selected, comes last with its update badge, as Claude Code has one',
        names.at(-1)?.name === 'Codex' &&
          names.at(-1)?.badge === true &&
          names.some((row) => row.name === 'Claude Code' && row.badge),
        names,
      )
      check(
        'every name shows whole',
        NAMES.every((name) => names.some((row) => row.name === name && row.whole)),
        names,
      )
      check(
        'hovering a name reads it in full',
        names.every((row) => row.title?.startsWith(row.name)),
        names,
      )
      await checkFit(submenu, 'with update badges')
      await closeMenus(page)
    } finally {
      for (const undo of uninstall) undo()
      await page.evaluate(() => window.api.localRuntimeRefresh())
      if (forget) {
        forget()
        // The app registers this computer again and takes its tunnel back.
        await until('this computer to be connected again', () =>
          page.evaluate(
            async () => (await window.api.localRuntimeRefresh()).connection === 'online',
          ),
        )
      }
    }
  },
}

export default scenario

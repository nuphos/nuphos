// Adding Claude Code to a computer that does not have it installs it, then signs it in (#3244).
// The installer is fixture-install.sh, so no vendor's CLI is downloaded.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'

import { client, joinAsAdmin, must } from './binding-access-scenarios.ts'
import { artifacts, home, until } from './processes.ts'
import { fixtureBundle, startSecondComputer } from './second-computer.ts'
import { newTask, openComputers, pickInRow, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

/** This computer's own Claude Code as its Desktop finds it now: version, or null when missing. */
async function claudeHere(page: Page) {
  return page.evaluate(async () => {
    const agent = (await window.api.localRuntimeRefresh()).agents['claude-code']

    if (!agent.cli?.installed) return null

    // What the removed card read as "Ready for your Bots and tasks".
    return {
      version: agent.cli.version,
      ready: agent.available && agent.cli.loggedIn === true && agent.online,
    }
  })
}

const REINSTALL =
  "This runtime couldn't start on its computer. Switch this Bot to another runtime, or reinstall it there from its official installer, then resend your message."
const FIXTURE_CLAUDE = resolve(import.meta.dirname, 'fixture-claude.mjs')

/** What the person sees at this step, once anything fading in has settled. */
async function shot(page: Page, name: string) {
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(artifacts, `install-${name}.png`) })
}

/** Claude's authorize page is never opened: its code is typed in, as the person pastes it. */
async function pasteCode(page: Page, name: string) {
  // Claude Code offers its account, an API key or a Vault token first.
  await page
    .getByRole('button', { name: /^Claude account with subscription/u })
    .click({ timeout: 60_000 })
  const code = page.getByPlaceholder('Paste code')

  await code.waitFor({ timeout: 60_000 })
  await shot(page, name)
  await code.fill('e2e-code#e2e-state')
  await page.keyboard.press('Enter')
}

export const installScenarios: Scenario[] = [
  {
    // Yuanlin's case: from one computer, adding an agent to another that lacks its CLI.
    name: 'adding Claude Code to a just-connected computer without it installs it there, signs it in, and runs a turn',
    run: async (page, stack) => {
      const label = 'E2E Mac mini'
      // The fixture agent behind its Claude Code, so the turn below gets the fixture's answer.
      const computer = await startSecondComputer(stack, label, {
        runtimeDir: fixtureBundle(stack, 'install'),
      })

      try {
        await openComputers(page)
        await page.getByRole('button', { name: `New runtime on ${label}` }).click()
        await page.getByRole('menuitem', { name: 'Claude Code', exact: true }).click()
        await shot(page, 'remote-1-settings')
        await page.getByRole('button', { name: 'Continue' }).click()
        await page.getByText('Installing Claude Code', { exact: true }).waitFor({ timeout: 60_000 })
        await shot(page, 'remote-2-installing')
        await pasteCode(page, 'remote-3-sign-in')
        await page.getByText(`Claude Code is ready on ${label}`).waitFor({ timeout: 60_000 })
        await shot(page, 'remote-4-added')
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.getByText('Back to app', { exact: true }).click()

        // The agent it just installed runs a turn there.
        await newTask(page)
        await page.getByRole('button', { name: /^Runtime:/ }).click()
        await pickInRow(page, label, /^Claude Code/)
        await send(page, 'On the computer it was added to E2E_DELIVERY:installed-turn')
        await page.getByText('ACK E2E_DELIVERY:installed-turn').waitFor({ timeout: 60_000 })
      } finally {
        await computer.stop()
      }
    },
  },
  {
    // Whoever a computer is shared with may add an agent to it (#7535), and adding is what installs.
    name: "a teammate the owner's computer is shared with adds Claude Code to it and it is installed there; one it is not shared with is refused",
    run: async (_page, stack) => {
      const computer = await startSecondComputer(stack, 'E2E shared mini')

      try {
        const { member, memberId } = await joinAsAdmin(stack, client(stack.apiUrl, stack.token))
        const share = (userIds: string[]) =>
          client(stack.apiUrl, stack.token)(
            'PUT',
            `/agent/devices/${computer.deviceId}/share?teamId=${stack.teamId}`,
            { level: userIds.length ? 'full' : 'off', everyone: false, userIds, managerIds: [] },
          )
        const add = () =>
          member('POST', `/agent/devices/${computer.deviceId}/agents`, {
            teamId: stack.teamId,
            provider: 'claude-code',
          })
        const installed = () => existsSync(join(computer.home, '.local', 'bin', 'claude'))

        must((await share([])).status === 200, 'the computer to be shared with no one')
        const refused = await add()

        must(
          refused.status === 404,
          `a teammate it is not shared with to be refused, got ${String(refused.status)}`,
        )
        must((await share([memberId])).status === 200, 'the computer to be shared for use')
        const added = await add()

        must(
          added.status === 201,
          `one who uses it to add it, got ${String(added.status)} ${added.text}`,
        )
        await until('the computer to install Claude Code', async () => installed())
      } finally {
        await computer.stop()
      }
    },
  },
  {
    // On the computer itself: its own Claude Code, added with the same + as any other computer
    // (#3848), which installs it there. Last, since the app's computer has Claude Code from here on.
    name: 'this computer without Claude Code installs it from its New runtime, then signs it in',
    run: async (page) => {
      await page.setViewportSize({ width: 1280, height: 880 })
      await openComputers(page)
      await page.getByRole('button', { name: `New runtime on ${hostname()}` }).click()
      await page.getByRole('menuitem', { name: 'Claude Code', exact: true }).click()
      await shot(page, 'local-1-new-runtime')
      await page.getByRole('button', { name: 'Continue' }).click()
      await page.getByText('Installing Claude Code', { exact: true }).waitFor({ timeout: 60_000 })
      await shot(page, 'local-2-installing')
      await pasteCode(page, 'local-3-sign-in')
      await page.getByText(/^Claude Code is ready on /).waitFor({ timeout: 60_000 })
      await shot(page, 'local-4-added')
      await page.getByRole('button', { name: 'Done', exact: true }).click()
      await page.getByText('Back to app', { exact: true }).click()
    },
  },
  {
    // #3804: the Claude app keeps its Claude Code under a folder named for its version and
    // deletes that folder when it updates. A session started after that runs the new copy. Only
    // the e2e fixture is moved or deleted, never a developer's own Claude Code.
    name: "this computer's Claude Code from the Claude app runs the app's new copy after it updates, and Install brings back a deleted one",
    expected: /"event":"agent\.chat\.(?:request\.error|run\.error_frame_appended)"/,
    run: async (page) => {
      const cli = join(home, '.local', 'bin', 'claude')

      if (!readFileSync(cli, 'utf8').includes('fixture-install.sh')) {
        console.log(`SKIP ${cli} is not the fixture`)

        return
      }
      const app = join(home, '.config', 'Claude', 'claude-code')
      const ran = join(app, 'ran-2.1.1')
      const copy = (version: string, script: string) => {
        mkdirSync(join(app, version), { recursive: true })
        writeFileSync(join(app, version, 'claude'), script, { mode: 0o755 })
      }

      const found = (version: string | null) =>
        until(`this computer's Claude Code to read ${version ?? 'missing'}`, async () => {
          const here = await claudeHere(page)

          return version === null ? here === null : here?.version === version && here.ready
        })

      // The runtime New runtime added before has a sign-in of its own; this computer's own Claude
      // Code signs in the way its runtime details do, so the turns below are not refused.
      await page.evaluate(() => window.api.localRuntimeStartClaudeLogin())
      await until('the sign-in to take a code', () =>
        page.evaluate(async () => {
          try {
            await window.api.localRuntimeSubmitClaudeLoginCode('e2e-code#e2e-state')

            return true
          } catch {
            return false
          }
        }),
      )
      await until(
        "this computer's Claude Code to be signed in",
        async () => (await claudeHere(page))?.ready === true,
      )

      // Only the Claude app's copy is left, and the agent runs it.
      copy('2.1.0', readFileSync(cli, 'utf8'))
      rmSync(cli)
      await found('2.1.326')

      // The Claude app updates: 2.1.1 in, 2.1.0 deleted while the agent runs it.
      copy('2.1.1', `#!/bin/sh\ntouch "${ran}"\nexec node "${FIXTURE_CLAUDE}" "$@"\n`)
      rmSync(join(app, '2.1.0'), { recursive: true })
      await newTask(page)
      // This computer's own row lists its agents by name alone.
      await page.getByRole('button', { name: /^Runtime:/ }).click()
      await pickInRow(page, hostname(), /^Claude Code/)
      await send(page, 'Which Claude Code runs this?')
      await until(
        'the session to start the Claude app’s new copy',
        async () => existsSync(ran),
        90_000,
      )

      // Nothing left: Desktop finds no copy, and its installer, which Install runs, brings it back.
      rmSync(join(home, '.config', 'Claude'), { recursive: true })
      await found(null)
      await page.evaluate(() => window.api.localRuntimeInstallAgent('claude-code'))
      await until(
        "this computer's Claude Code to be back",
        async () => (await claudeHere(page))?.ready === true,
      )

      // A copy that is there but will not start: the turn says so in plain words, and this
      // computer's failure line offers its installer.
      const fixture = readFileSync(cli, 'utf8')

      writeFileSync(cli, '#!/nonexistent/interpreter\n', { mode: 0o755 })
      try {
        await newTask(page)
        await page.getByRole('button', { name: /^Runtime:/ }).click()
        await pickInRow(page, hostname(), /^Claude Code/)
        await send(page, 'Start Claude Code')
        await page
          .getByText(REINSTALL)
          .filter({ visible: true })
          .first()
          .waitFor({ timeout: 60_000 })
        // Desktop starts a turn that broke mid-stream again a few times before it gives up.
        // Wait for the last attempt, or its error lands in the next scenario's backend log.
        // Only this chat's Stop: chats opened before stay mounted, hidden.
        await until(
          'the turn to stop retrying',
          async () =>
            (await page.locator('button[title="Stop"]').filter({ visible: true }).count()) === 0,
          60_000,
        )
        await page.getByRole('button', { name: 'Install Claude Code' }).last().waitFor()
        await shot(page, 'local-6-chat-reinstall')
        const raw = await page.getByText(/ENOENT|native binary|-32603/).count()

        if (raw > 0) throw new Error(`The chat shows the raw error ${String(raw)} times`)
      } finally {
        writeFileSync(cli, fixture, { mode: 0o755 })
      }
    },
  },
  {
    // The install sheet names where Antigravity comes from, and a failed install offers its command.
    name: 'adding Antigravity to a computer without it names its download source, and a failed install offers the manual command',
    run: async (page, stack) => {
      const label = 'E2E agy mini'
      const computer = await startSecondComputer(stack, label)

      try {
        await openComputers(page)
        await page.getByRole('button', { name: `New runtime on ${label}` }).click()
        // Antigravity asks for its name like any runtime: Continue adds it, which starts its install.
        await page.getByRole('menuitem', { name: 'Antigravity', exact: true }).click()
        await page.getByRole('button', { name: 'Continue' }).click()
        await page.getByText('Installing Antigravity', { exact: true }).waitFor({ timeout: 60_000 })
        await page.getByText('antigravity.google', { exact: true }).waitFor({ timeout: 10_000 })
        await shot(page, 'agy-1-installing')
        await page
          .getByText('curl -fsSL https://antigravity.google/cli/install.sh | bash')
          .waitFor({ timeout: 60_000 })
        await page.getByRole('button', { name: 'Copy install command' }).waitFor()
        await shot(page, 'agy-2-failed')
        // Leave the sheet, or its backdrop covers the next scenario's first click.
        await page.keyboard.press('Escape')
        await page
          .getByRole('button', { name: 'Copy install command' })
          .waitFor({ state: 'hidden' })
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        await computer.stop()
      }
    },
  },
]

// Removing a person's computer from Settings > Computers, the way its owner does.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { join as joinTeam } from './agent-sign-in-scenarios.ts'
import { client, must } from './binding-access-scenarios.ts'
import { boxRow } from './box-scenarios.ts'
import { shootBothThemes } from './computer-settings-scenarios.ts'
import { instaboxKill, instaboxMachines } from './instabox-stub.ts'
import { artifacts, until } from './processes.ts'
import { openComputers } from './ui.ts'

import type { Scenario } from './ui.ts'

/** `MIN_WINDOW_SIZE` in Desktop's window-session-core.ts. */
const SMALLEST = { width: 900, height: 600 }

export const computerRemoveScenarios: Scenario[] = [
  {
    // Removing a computer while it was online answered "Quit Nuphos on this computer first".
    name: 'an online computer is removed, told so, and does not come back',
    run: async (page, stack) => {
      const deviceId = randomUUID()
      const label = `E2E online computer ${deviceId.slice(0, 8)}`
      const auth = { authorization: `Bearer ${stack.token}` }
      const registered = await fetch(`${stack.apiUrl}/agent/devices`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId, label, platform: 'darwin', allowLocalExec: true }),
      })

      if (!registered.ok) throw new Error(`Registering answered ${String(registered.status)}`)
      const host = new WebSocket(
        `${stack.apiUrl.replace(/^http/, 'ws')}/agent/devices/${deviceId}/runtime-tunnel`,
        { headers: auth } as unknown as string[],
      )
      const closed = new Promise<number>((done) =>
        host.addEventListener('close', (event) => done(event.code)),
      )

      host.addEventListener('message', (event) => {
        if (String(event.data).includes('"ping"')) host.send(JSON.stringify({ t: 'pong' }))
      })
      await new Promise((opened, failed) => {
        host.addEventListener('open', opened)
        host.addEventListener('error', failed)
      })
      host.send(JSON.stringify({ t: 'status', status: { agentInstances: true, agents: {} } }))
      await openComputers(page)
      const card = page.getByText(label, { exact: true })

      await card.first().waitFor()
      await page.getByRole('button', { name: `Manage ${label}` }).click()
      await page.getByRole('menuitem', { name: 'Remove computer' }).click()
      const dialog = page.getByRole('alertdialog')

      await dialog.getByText(`${label} is online.`, { exact: false }).waitFor()
      // The dialog fades in.
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'remove-online-computer-confirm.png') })
      await dialog.getByRole('button', { name: 'Remove computer' }).click()
      await card.first().waitFor({ state: 'detached' })
      // 4003: the backend told it the computer was removed, so it stops instead of redialing.
      const code = await closed

      if (code !== 4003) throw new Error(`The computer's tunnel closed with ${String(code)}`)
      await page.waitForTimeout(5_000)
      if (await card.count()) throw new Error('The removed computer came back')
      const left = await fetch(`${stack.apiUrl}/agent/devices?teamId=${stack.teamId}`, {
        headers: auth,
      })

      if (JSON.stringify(await left.json()).includes(deviceId))
        throw new Error('The backend still lists the removed computer')
      await page.screenshot({ path: join(artifacts, 'remove-online-computer-gone.png') })
      await page.getByText('Back to app', { exact: true }).click()
    },
  },
  {
    // #6385: neither had a way in the app, so both stayed in the team until a script removed them.
    name: 'an administrator deletes a teammate’s Box and removes a former member’s computer',
    run: async (page, stack) => {
      const admin = client(stack.apiUrl, stack.token)
      const teammate = await joinTeam(stack, admin, 'box-creator')
      const leaver = await joinTeam(stack, admin, 'leaver')
      const [boxId, macId] = [randomUUID(), randomUUID()]
      const [box, mac] = [
        `E2E Build Box ${boxId.slice(0, 4)} for nightly integration and release candidate builds`,
        `E2E Studio Mac ${macId.slice(0, 4)}`,
      ]
      const sandboxId = `m_e2e_${boxId.slice(0, 8)}`

      instaboxMachines.set(sandboxId, { id: sandboxId, state: 'running', operations: [] })
      boxRow(stack.mongoUri, {
        userId: teammate.id,
        deviceId: boxId,
        label: box,
        platform: 'linux',
        allowLocalExec: true,
        box: { provider: 'instabox', sandboxId, teamId: stack.teamId, createdBy: teammate.id },
        access: [{ teamId: stack.teamId, everyone: false, userIds: [], managerIds: [] }],
      })
      const registered = await leaver.member('PUT', '/agent/devices', {
        deviceId: macId,
        label: mac,
        platform: 'darwin',
        allowLocalExec: true,
      })
      const shared = await leaver.member(
        'PUT',
        `/agent/devices/${macId}/share?teamId=${stack.teamId}`,
        { level: 'full', everyone: true, userIds: [] },
      )
      const left = await admin('DELETE', `/teams/${stack.teamId}/members/${leaver.id}`)

      must(registered.status < 300, 'the leaver’s computer to register')
      must(shared.status < 300, 'the leaver’s computer to be shared')
      must(left.status < 300, 'the leaver to be removed from the team')

      await openComputers(page)
      // Both name the owner, since labels repeat within a team.
      const deleteBox = page.getByRole('button', {
        name: new RegExp(`^Delete ${box} \\(e2e-box-creator-.+\\)\\?$`),
      })
      const removeMac = page.getByRole('button', {
        name: new RegExp(`^Remove ${mac} \\(e2e-leaver-.+\\)\\?$`),
      })
      // For review: both themes, at the usual size and at the smallest window.
      const heading = page.getByText('Team computers', { exact: true })
      const toTop = () => heading.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      const shoot = async (name: string) => {
        const usual = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))

        await toTop()
        await shootBothThemes(page, name)
        await page.setViewportSize(SMALLEST)
        await toTop()
        await shootBothThemes(page, `${name}-narrow`)
        await page.setViewportSize(usual)
      }
      const confirm = async (name: string, shot: string) => {
        const dialog = page.getByRole('alertdialog')

        await dialog.waitFor()
        await shoot(shot)
        await dialog.getByRole('button', { name }).click()
      }

      await page
        .getByRole('listitem')
        .filter({ has: removeMac })
        .getByText('Former member')
        .waitFor()
      // An error toast from an earlier scenario stays until dismissed. Its button is aria-hidden
      // until the toast is hovered.
      const toast = page
        .getByLabel('Notifications', { exact: true })
        .getByRole('button', { name: 'Dismiss', includeHidden: true })

      await until('earlier toasts to be dismissed', async () => {
        if (await toast.count()) await toast.first().click({ timeout: 1_000 })

        return !(await toast.count())
      })
      await shoot('team-computers')
      instaboxKill.refuse = false
      try {
        await deleteBox.click()
        await confirm('Delete computer', 'team-computers-delete-box')
        await deleteBox.waitFor({ state: 'detached' })
        await removeMac.click()
        await confirm('Remove computer', 'team-computers-remove')
        await removeMac.waitFor({ state: 'detached' })
        await until('the backend to list neither', async () => {
          const { text } = await admin('GET', `/teams/${stack.teamId}/computers`)

          return !text.includes(boxId) && !text.includes(macId)
        })
        await until('its machine to be deleted', () =>
          Promise.resolve(!instaboxMachines.has(sandboxId)),
        )
      } finally {
        instaboxKill.refuse = true
      }
      await page.getByText('Back to app', { exact: true }).click()
    },
  },
]

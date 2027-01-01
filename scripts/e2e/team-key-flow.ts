// Team settings, Encryption, for `run-vault.ts`: the team key is made, asked for, given, taken
// back, changed and recovered in the Desktop app, and the keys this script holds show who can
// open it. Setting it up turns no encryption on.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'

import { generateDeviceKey } from '../../apps/desktop/electron/vault/crypto.ts'
import {
  deviceCode,
  unwrapTeamKey,
  wrapTeamKey,
} from '../../apps/desktop/electron/vault/team-key.ts'

import { artifacts, signInCode, until } from './processes.ts'
import { avatarMenu, openTeamList } from './team-menu.ts'

import type { Page } from 'playwright-core'

type Json = Record<string, any>
type Call = (method: string, path: string, body?: unknown, bearer?: string) => Promise<Json>

/** Changes what no screen or route can, in the vault run's own database. */
export const inDb = (mongoUri: string, change: string, ...args: string[]) =>
  execFileSync(
    'bun',
    [
      '-e',
      `import { MongoClient, ObjectId } from 'mongodb'
      const client = await new MongoClient(process.argv[1]).connect()
      const db = client.db('nuphos_e2e_vault')
      const args = process.argv.slice(2)
      await ${change}
      await client.close()`,
      mongoUri,
      ...args,
    ],
    { cwd: resolve(import.meta.dirname, '../../apps/backend'), timeout: 10_000 },
  )

export async function teamKeyFlow(run: {
  page: Page
  teamId: string
  /** The signed-in administrator, whom `call` acts as unless it is given another token. */
  email: string
  call: Call
  mongoUri: string
  /** The key of `Studio Mac`, the administrator's other vault device. */
  studio: ReturnType<typeof generateDeviceKey>
  check: (label: string, pass: boolean) => void
}) {
  const { page, teamId, call: owner, mongoUri, studio, check } = run
  const path = `/teams/${teamId}/vault/team-key`
  const status = () => owner('GET', path)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const card = (name: string) =>
    page.getByText(name, { exact: true }).locator('xpath=ancestor::div[.//button][1]')
  const confirm = page.getByRole('alertdialog')
  const shots = async (name: string) => {
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(400)
      await page.screenshot({ path: `${artifacts}/team-key-${name}-${colorScheme}.png` })
    }
  }
  const open = async () => {
    await page.reload()
    await avatarMenu(page).click()
    await page.getByRole('menuitem', { name: 'Team settings' }).click()
    await button('Encryption').click()
  }
  /** The versions `privateKey` opens, read as the person who owns that device. */
  const opened = async (as: Call, privateKey: Buffer) =>
    ((await as('GET', path)).versions as Json[])
      .filter((v) =>
        (v.wraps as Json[]).some((w) => {
          try {
            return unwrapTeamKey(w.wrapped as string, teamId, v.version as number, privateKey)
          } catch {
            return false
          }
        }),
      )
      .map((v) => v.version as number)
      .join()
  /** Types `code`, as read on the waiting device, into the approval. */
  const approve = async (name: string, code: string) => {
    await card(name).getByRole('button', { name: 'Approve…' }).click()
    const go = confirm.getByRole('button', { name: 'Approve' })

    check(`${name} cannot be approved without its code`, await go.isDisabled())
    await confirm.getByLabel(`Code shown on ${name}`).fill(code)

    return async () => {
      await go.click()
      await confirm.waitFor({ state: 'hidden' })
    }
  }

  // Made on this computer, then the code: only the right groups finish it.
  await open()
  await page.getByText('This team has no team key yet.').waitFor()
  await shots('1-none')
  await button('Create team key').click()
  const saving = page.getByRole('dialog', { name: 'Save your recovery code' })

  await saving.waitFor()
  await shots('2-recovery-code')
  const groups = await saving.locator('.grid-cols-4 .font-mono').allTextContents()
  const code = groups.join('-')
  const finish = saving.getByRole('button', { name: 'Finish' })

  check('the code has eight groups of four', /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/.test(code))
  await saving.getByLabel('Group 3').fill(groups[2]!.toLowerCase())
  await saving.getByLabel('Group 6').fill('0000')
  check('a wrong group does not confirm the code', await finish.isDisabled())
  check('an unconfirmed code is no backup', (await status()).backup.satisfied === false)
  await saving.getByLabel('Group 6').fill(groups[5]!)
  await finish.click()
  await page.getByText('Saved and checked on').waitFor()
  check('the confirmed code is a backup', Boolean((await status()).backup.recoveryVerifiedAt))
  await button('Replace recovery code').scrollIntoViewIfNeeded()
  await shots('10-backup')

  // The administrator's other device asks from here, and opens the key once it is approved.
  await card('Studio Mac').getByRole('button', { name: 'Request access' }).click()
  await button('Cancel request').waitFor()
  check('a waiting device opens nothing', (await opened(owner, studio.privateKey)) === '')
  const approveStudio = await approve(
    'Studio Mac',
    deviceCode(generateDeviceKey().publicKey, randomBytes(5)),
  )

  await confirm.getByRole('button', { name: 'Approve' }).click()
  await confirm.getByText('That is the code of another device. Nothing was approved.').waitFor()
  check('another device’s code approves nothing', (await opened(owner, studio.privateKey)) === '')
  await confirm
    .getByLabel('Code shown on Studio Mac')
    .fill(deviceCode(studio.publicKey, randomBytes(5)))
  await shots('3-approve')
  await approveStudio()
  check('an approved device opens the key', (await opened(owner, studio.privateKey)) === '1')

  // A teammate's device: declined, asked again, approved, then removed.
  const key = generateDeviceKey()
  const mateEmail = `mate-${run.email}`

  await owner('POST', '/auth/email/request-code', { email: mateEmail })
  await until('the teammate’s code', () => Promise.resolve(signInCode(mateEmail)))
  const { token } = await owner('POST', '/auth/email/verify-code', {
    email: mateEmail,
    code: signInCode(mateEmail),
  })
  const mate: Call = (method, to, body) => owner(method, to, body, String(token))
  const { invitation } = await owner('POST', `/teams/${teamId}/invitations`, {
    inviteeEmail: mateEmail,
  })

  await mate('POST', `/invitations/${String(invitation.id)}/accept`)
  const { device } = await mate('POST', '/vault/devices', {
    name: 'Hiro’s MacBook Air',
    publicKey: key.publicKey.toString('base64'),
  })
  const ask = () => mate('POST', `${path}/recipients`, { deviceId: device.id })

  await ask()
  await open()
  await card('Hiro’s MacBook Air').getByRole('button', { name: 'Decline' }).waitFor()
  await shots('4-request')
  await button('Decline').click()
  await page.getByText('Hiro’s MacBook Air').waitFor({ state: 'hidden' })
  check('a declined device opens nothing', (await opened(mate, key.privateKey)) === '')
  await ask()
  await open()
  await (
    await approve('Hiro’s MacBook Air', deviceCode(key.publicKey, randomBytes(5)))
  )()
  check('a teammate’s approved device opens the key', (await opened(mate, key.privateKey)) === '1')
  await card('Hiro’s MacBook Air').getByRole('button', { name: 'Remove' }).click()
  await confirm.getByText('gets a new version right away').waitFor()
  await shots('5-remove')
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await page.getByText('Version 2').waitFor()
  check('removing a device makes the next version', !(await status()).rotationRequired)
  check('a device that stays opens both', (await opened(owner, studio.privateKey)) === '1,2')
  check(
    'a removed device never opens the new one',
    !(await opened(mate, key.privateKey)).includes('2'),
  )

  // This computer is removed, asks again, and gets back in with the code alone.
  await card('This Mac (Desktop)').getByRole('button', { name: 'Remove' }).click()
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await card('This Mac (Desktop)').getByRole('button', { name: 'Request access' }).click()
  await button('Use recovery code…').waitFor()
  check(
    'a waiting computer shows its code',
    (await page.getByText(/^([0-9A-Z]{4}-){5}[0-9A-Z]{4}$/).count()) === 1,
  )
  await shots('6-waiting')
  await button('Use recovery code…').click()
  const using = page.getByRole('dialog', { name: 'Use the recovery code' })

  await using.getByLabel('Recovery code').fill(Array(8).fill('0000').join('-'))
  await using.getByRole('button', { name: 'Continue' }).click()
  await using.getByRole('alert').waitFor()
  await shots('7-wrong-code')
  await using.getByLabel('Recovery code').fill(code.toLowerCase().replaceAll('-', ' '))
  await using.getByRole('button', { name: 'Continue' }).click()
  await using.waitFor({ state: 'hidden' })
  await until('this computer to hold the key again', () =>
    page.evaluate(async (id) => {
      const { api } = window as unknown as {
        api: { vaultTeamStatus: (id: string) => Promise<Json> }
      }

      return Boolean((await api.vaultTeamStatus(id)).holds)
    }, teamId),
  )
  check('the recovery code lets this computer back in', true)
  await page.getByText('Devices with the team key').waitFor()
  await shots('8-holders')

  // A plain member sees who holds it, and can only act for their own devices.
  await ask()
  const me = await owner('GET', '/auth/me')

  inDb(
    mongoUri,
    `db.collection('teams').updateOne(
      { _id: new ObjectId(args[0]), 'members.userId': new ObjectId(args[1]) },
      { $set: { 'members.$.role': 'EDITOR' } },
    )`,
    teamId,
    String(me.user?.id ?? me.id),
  )
  await open()
  await page.getByText('Hiro’s MacBook Air').waitFor()
  await shots('9-member')
  check(
    'a member can neither approve, decline nor make a code',
    (await page.getByRole('button', { name: /^(Approve…|Decline|.* recovery code)$/ }).count()) ===
      0,
  )

  // A key an older app made, for this computer and the Studio Mac: one new version, by hand.
  const { team } = await owner('POST', '/teams', { name: 'Design' })
  const older = `/teams/${String(team.id)}/vault/team-key`
  const { devices } = await owner('GET', '/vault/devices')
  const key1 = randomBytes(32)
  const wraps = []

  for (const name of ['This Mac (Desktop)', 'Studio Mac']) {
    const { id, publicKey } = (devices as Json[]).find((d) => d.name === name)!
    const { recipient } = await owner('POST', `${older}/recipients`, { deviceId: id })
    const to = Buffer.from(publicKey as string, 'base64')

    wraps.push({
      recipientId: recipient.id,
      wrapped: wrapTeamKey(key1, String(team.id), 1, to),
    })
  }
  await owner('POST', `${older}/versions`, { version: 1, wraps })
  await page.reload()
  await openTeamList(page)
  await page.getByRole('menuitem', { name: /Design$/ }).click()
  await open()
  await page.getByText('An older version of Nuphos made the current one.').waitFor()
  await button('Rotate key').click()
  await confirm.getByText('These get it:').waitFor()
  await shots('11-older-key')
  await confirm.getByRole('button', { name: 'Rotate key' }).click()
  await page.getByText('Version 2').waitFor()
  await page.getByText('Access requests').waitFor()
  const now = await owner('GET', older)

  check(
    'an older app’s key goes on as version 2, and the other device asks again',
    Boolean(now.link) &&
      (now.versions as Json[]).length === 2 &&
      (now.recipients as Json[]).filter((one) => one.state === 'approved').length === 1,
  )
  await shots('12-after-older-key')
  const { teams } = await owner('GET', '/teams')

  check(
    'no encryption was turned on',
    (teams as Json[]).every((one) => one.encryption.state === 'off'),
  )
}

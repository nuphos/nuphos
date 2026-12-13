// The shots of the docs site (apps/docs/images/shots), one test per shot, titled with its id.
import { expect, test } from './fixtures.ts'

// docs: Members and roles, inviting a teammate.
test('members-invite-roles', async ({ app, shot }) => {
  await app.getByRole('button', { name: /Acme Studio/ }).click()
  await app.getByRole('menuitem', { name: /Team settings/ }).click()
  await app.getByRole('button', { name: 'Members', exact: true }).click()
  await app.getByRole('button', { name: 'Invite', exact: true }).click()
  const dialog = app.getByRole('dialog', { name: 'Invite member' })

  await dialog.getByRole('textbox', { name: 'Email' }).fill('dana@example.com')
  await dialog.getByRole('textbox', { name: 'Email' }).blur()
  await expect(dialog.getByRole('radio', { name: /^Editor/ })).toBeChecked()
  await shot(dialog, { alone: true })
})

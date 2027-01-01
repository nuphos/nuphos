// #4022: a Task's question for the member's own Gmail is its Connect card, never "Reply…".
import { createHash } from 'node:crypto'

import { agentLog } from './agent-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { rowOf } from './leave-helpers.ts'
import { inDatabase } from './personal-credential-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

type Listed = {
  conversations: { inputRequests?: { id: string; question: string; status?: string }[] }[]
}

const TASK = 'Read the support mail'
const QUESTION = 'Connect your gmail so the fixture can read support@ mail'
const LOGIN = 'e2e-gmail@example.com'

const light = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })

/** The question's card where it is shown now: the Task's, or the Inbox's. */
const card = (page: Page) => page.locator(`[data-decision-question="${QUESTION}"]:visible`).last()

async function shoot(page: Page, name: string) {
  await light(page)
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${artifacts}/${name}-light.png` })
}

async function openInInbox(page: Page) {
  await page.getByRole('tab', { name: 'Inbox' }).click()
  await page.locator('[data-inbox-question]').filter({ hasText: QUESTION }).first().click()
  await card(page).waitFor()
}

export const personalConnectScenarios: Scenario[] = [
  {
    name: "a Task's question for your own Gmail is its Connect card; Use in task answers it and the Task continues",
    run: async (page, stack) => {
      const owner = client(stack.apiUrl, stack.token)
      const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
      const userId = me.user?.id ?? me.id ?? ''
      const open = async () =>
        (
          (await owner('GET', `/agent/conversations?teamId=${stack.teamId}&pendingDecision=true`))
            .body as Listed
        ).conversations
          .flatMap((row) => row.inputRequests ?? [])
          .find((request) => request.question === QUESTION && (request.status ?? 'open') === 'open')

      try {
        await newTask(page)
        await send(page, `${TASK} E2E_ASK_PERSONAL:gmail E2E_DELIVERY:personal-gmail`)
        await page.getByText('ACK E2E_DELIVERY:personal-gmail').waitFor()
        const asked = agentLog(stack).find((entry) => entry.event === 'asked-personal')

        must(asked?.isError === false, `request_user_decision to take the Gmail question`)
        const requestId = (await open())?.id ?? ''

        must(Boolean(requestId), 'the Gmail question to be open')
        // Gmail is not connected yet: the card offers to connect it, and no words to reply with (#5895).
        await card(page).getByRole('button', { name: 'Connect', exact: true }).waitFor()
        must((await card(page).getByRole('button', { name: 'Other…' }).count()) === 0, 'no Other…')
        await shoot(page, 'personal-gmail-task-not-connected')
        await openInInbox(page)
        await card(page).getByRole('button', { name: 'Connect', exact: true }).waitFor()
        must((await page.getByRole('button', { name: 'Reply…' }).count()) === 0, 'no Reply…')
        await shoot(page, 'personal-gmail-inbox-not-connected')

        // The Google consent can't run here, so the grant it stores is written directly.
        inDatabase(
          stack,
          `await db.collection('personal_credentials').insertOne({
            userId: process.argv[2], provider: 'gmail', providerUserId: 'e2e-gmail',
            login: process.argv[4], teamId: process.argv[3], encryptedRefreshToken: null,
            accessTokenExpiresAt: null, createdAt: new Date(), updatedAt: new Date(),
          })`,
          userId,
          stack.teamId,
          LOGIN,
        )
        // What the app does when the sign-in's deep link lands: the open card reloads its
        // options and offers the grant, with no reopen (#5895).
        await page.evaluate(() => window.dispatchEvent(new Event('personal-credentials:changed')))
        const use = card(page).getByRole('button', { name: 'Use in task', exact: true })

        await use.waitFor()
        await shoot(page, 'personal-gmail-inbox-use')
        await use.click()
        await until('the question to be answered by the selection', async () => !(await open()))
        // Nuphos starts the turn that tells the Task, naming what was selected and which question.
        const told = () =>
          agentLog(stack).find(
            (entry) =>
              entry.event === 'credentials-selected' &&
              entry.detail === `personal gmail ${requestId}`,
          )

        await until('the Task to be told Gmail is selected', async () => Boolean(told()))
        const woken = told()!
        const finished = () =>
          agentLog(stack).find(
            (entry) =>
              entry.event === 'finish' &&
              entry.sessionId === woken.sessionId &&
              entry.marker !== 'E2E_DELIVERY:personal-gmail',
          )

        await until('the woken turn to end', async () => Boolean(finished()))
        await page.getByRole('tab', { name: 'Tasks' }).click()
        await rowOf(page, TASK).click()
        await card(page).getByText('Connected', { exact: true }).waitFor()
        await page.getByText(`ACK ${finished()!.marker}`).filter({ visible: true }).last().waitFor()
        await shoot(page, 'personal-gmail-task-answered')
        // Connecting answered it: the card says so, not that it was answered elsewhere or withdrawn.
        must(
          (await card(page)
            .getByText('This question is no longer open.', { exact: false })
            .count()) === 0,
          'a card answered by connecting to say only Connected',
        )
      } finally {
        inDatabase(
          stack,
          `await db.collection('personal_credentials').deleteMany({ login: process.argv[2] })`,
          LOGIN,
        )
      }
    },
  },
  {
    // #9513: the question closed on the account already connected, so none could be added here.
    name: 'an agent asks for another Outlook account: its card connects one, and the sign-in answers it',
    // This stack has no Microsoft sign-in, which the button's own request is told.
    expected: /"error_code":"personal_credential_not_configured"/,
    run: async (page, stack) => {
      const owner = client(stack.apiUrl, stack.token)
      const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
      const userId = me.user?.id ?? me.id ?? ''
      const question = 'Connect your outlook so the fixture can read support@ mail'
      const another = page.locator(`[data-decision-question="${question}"]:visible`).last()
      const grant = (name: string) => ({
        teamId: stack.teamId,
        providerUserId: `ca_${name}`,
        composioAccountId: `ca_${name}`,
        login: `ada-${name}@example.com`,
        encryptedRefreshToken: null,
        accessTokenExpiresAt: null,
      })
      const asked = () => agentLog(stack).filter((entry) => entry.event === 'asked-personal')

      inDatabase(
        stack,
        `await db.collection('personal_credentials').insertOne({
          ...JSON.parse(process.argv[3]), userId: process.argv[2], provider: 'outlook',
          createdAt: new Date(), updatedAt: new Date(),
        })`,
        userId,
        JSON.stringify(grant('work')),
      )

      try {
        // Options already loaded predate the grant.
        await page.reload()
        await newTask(page)
        await send(page, 'Read my mail E2E_ASK_PERSONAL:outlook E2E_DELIVERY:outlook-same')
        await page.getByText('ACK E2E_DELIVERY:outlook-same').waitFor()
        must(asked().at(-1)?.isError === true, 'no card for the account already connected')

        await send(page, 'Add one E2E_ASK_PERSONAL:outlook:another E2E_DELIVERY:outlook-another')
        await page.getByText('ACK E2E_DELIVERY:outlook-another').waitFor()
        must(asked().at(-1)?.isError === false, 'a card for another account')
        await another.getByText('Connected', { exact: true }).waitFor()
        const connect = another.getByRole('button', { name: 'Connect another account' })

        await connect.waitFor()
        await shoot(page, 'personal-outlook-another')
        await connect.click()
        const toasts = page.getByRole('region', { name: 'Notifications' })

        await toasts.getByText('Not configured on this server yet').waitFor()
        // Error toasts stay until dismissed, over what the next scenarios click.
        await toasts.getByLabel('Dismiss', { exact: true }).click()

        // Microsoft's consent can't run here, so what its callback stages is written directly,
        // and claimed as the app does once the sign-in's deep link lands.
        const [state, code] = ['e2e-outlook-home', 'e2e-outlook-code']

        inDatabase(
          stack,
          `await db.collection('personal_credential_oauth_pending').insertOne({
            _id: process.argv[3], codeHash: process.argv[4], staged: JSON.parse(process.argv[5]),
            userId: process.argv[2], provider: 'outlook', expiresAt: new Date(Date.now() + 600_000),
          })`,
          userId,
          state,
          createHash('sha256').update(code).digest('hex'),
          JSON.stringify(grant('home')),
        )
        const path = '/personal-credentials/outlook/complete'
        const claimed = await owner('POST', path, { state, code })

        must(claimed.status === 200, `the sign-in to complete, got ${claimed.text}`)
        await page.evaluate(() => window.dispatchEvent(new Event('personal-credentials:changed')))
        await until('the Task to be told of the sign-in', async () =>
          agentLog(stack).some(
            (entry) =>
              entry.event === 'credentials-selected' &&
              String(entry.detail).startsWith('personal outlook'),
          ),
        )
        await connect.waitFor({ state: 'detached' })
        const logins = inDatabase(
          stack,
          `const docs = await db.collection('personal_credentials')
            .find({ userId: process.argv[2], provider: 'outlook' }).toArray()
          console.log(docs.map((doc) => doc.login).sort().join())`,
          userId,
        )

        must(logins === 'ada-home@example.com,ada-work@example.com', `both accounts, got ${logins}`)
        await shoot(page, 'personal-outlook-another-answered')
      } finally {
        inDatabase(
          stack,
          `await db.collection('personal_credentials')
            .deleteMany({ userId: process.argv[2], provider: 'outlook' })`,
          userId,
        )
      }
    },
  },
]

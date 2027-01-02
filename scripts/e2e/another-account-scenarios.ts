// #9513: an agent's card connects one more account of a provider that is already connected.
import { createHash } from 'node:crypto'

import { agentLog } from './agent-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { rowOf } from './leave-helpers.ts'
import { shoot } from './personal-connect-scenarios.ts'
import { inDatabase } from './personal-credential-scenarios.ts'
import { until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Locator, Page } from 'playwright-core'

// This stack has no Microsoft sign-in, which the button's own request is told.
const NO_MICROSOFT = /"error_code":"personal_credential_not_configured"/

const lastAsk = (stack: Stack) =>
  agentLog(stack)
    .filter((entry) => entry.event === 'asked-personal')
    .at(-1)

/** Runs `check` with the question for an Outlook account, and removes the accounts after. */
async function withOutlook(
  page: Page,
  stack: Stack,
  check: (outlook: {
    card: Locator
    connect: Locator
    /** Stores a connected account. */
    add: (name: string) => void
    /** Unticks every credential in the Task `title` starts: a new one uses All, later ones too. */
    narrow: (title: string) => Promise<void>
    /** Clicks Connect another account, then completes a sign-in to `name`. */
    signIn: (name: string) => Promise<void>
    /** How often an agent was told, since `check` began, that its question is answered. */
    told: () => number
    logins: () => string
  }) => Promise<void>,
) {
  const owner = client(stack.apiUrl, stack.token)
  const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
  const userId = me.user?.id ?? me.id ?? ''
  const question = 'Connect your outlook so the fixture can read support@ mail'
  const asked = page.locator(`[data-decision-question="${question}"]:visible`).last()
  const connect = asked.getByRole('button', { name: 'Connect another account' })
  const grant = (name: string) =>
    JSON.stringify({
      teamId: stack.teamId,
      providerUserId: `ca_${name}`,
      composioAccountId: `ca_${name}`,
      login: `ada-${name}@example.com`,
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
    })
  const answers = () =>
    agentLog(stack).filter(
      (entry) =>
        entry.event === 'credentials-selected' &&
        String(entry.detail).startsWith('personal outlook'),
    ).length
  const earlier = answers()

  try {
    await check({
      card: asked,
      connect,
      add: (name) =>
        void inDatabase(
          stack,
          `await db.collection('personal_credentials').insertOne({
            ...JSON.parse(process.argv[3]), userId: process.argv[2], provider: 'outlook',
            createdAt: new Date(), updatedAt: new Date(),
          })`,
          userId,
          grant(name),
        ),
      narrow: async (title) => {
        const { teamId } = stack
        const { conversations } = (await owner('GET', `/agent/conversations?teamId=${teamId}`))
          .body as { conversations: { sessionId: string; title?: string }[] }
        const task = conversations.find((row) => row.title?.startsWith(title))
        const credentialAccess = { allCredentials: false, personalCredentialIds: [] }
        const path = `/agent/conversations/${task?.sessionId}/credentials`
        const saved = await owner('PATCH', path, { teamId, credentialAccess })

        must(saved.status === 200, `the selection to be saved, got ${saved.text}`)
      },
      signIn: async (name) => {
        await connect.click()
        const toasts = page.getByRole('region', { name: 'Notifications' })

        await toasts.getByText('Not configured on this server yet').waitFor()
        // Error toasts stay until dismissed, over what the next scenarios click.
        await toasts.getByLabel('Dismiss', { exact: true }).click()

        // Microsoft's consent can't run here, so what its callback stages is written directly,
        // and claimed as the app does once the sign-in's deep link lands.
        const [state, code] = [`e2e-outlook-${Date.now()}`, 'e2e-outlook-code']

        inDatabase(
          stack,
          `await db.collection('personal_credential_oauth_pending').insertOne({
            _id: process.argv[3], codeHash: process.argv[4], staged: JSON.parse(process.argv[5]),
            userId: process.argv[2], provider: 'outlook', expiresAt: new Date(Date.now() + 600_000),
          })`,
          userId,
          state,
          createHash('sha256').update(code).digest('hex'),
          grant(name),
        )
        const path = '/personal-credentials/outlook/complete'
        const claimed = await owner('POST', path, { state, code })

        must(claimed.status === 200, `the sign-in to complete, got ${claimed.text}`)
        await page.evaluate(() => window.dispatchEvent(new Event('personal-credentials:changed')))
      },
      told: () => answers() - earlier,
      logins: () =>
        inDatabase(
          stack,
          `const docs = await db.collection('personal_credentials')
            .find({ userId: process.argv[2], provider: 'outlook' }).toArray()
          console.log(docs.map((doc) => doc.login).sort().join())`,
          userId,
        ),
    })
  } finally {
    inDatabase(
      stack,
      `await db.collection('personal_credentials')
        .deleteMany({ userId: process.argv[2], provider: 'outlook' })`,
      userId,
    )
  }
}

export const anotherAccountScenarios: Scenario[] = [
  {
    name: 'an agent asks for another Outlook account: its card connects one, and the sign-in answers it',
    expected: NO_MICROSOFT,
    run: (page, stack) =>
      withOutlook(page, stack, async ({ card: asked, connect, add, signIn, told, logins }) => {
        add('work')
        // Options already loaded predate the grant.
        await page.reload()
        await newTask(page)
        await send(page, 'Read my mail E2E_ASK_PERSONAL:outlook E2E_DELIVERY:outlook-same')
        await page.getByText('ACK E2E_DELIVERY:outlook-same').waitFor()
        must(lastAsk(stack)?.isError === true, 'no card for the account already connected')

        await send(page, 'Add one E2E_ASK_PERSONAL:outlook:another E2E_DELIVERY:outlook-another')
        await page.getByText('ACK E2E_DELIVERY:outlook-another').waitFor()
        must(lastAsk(stack)?.isError === false, 'a card for another account')
        await asked.getByText('Connected', { exact: true }).waitFor()
        await connect.waitFor()
        await shoot(page, 'personal-outlook-another')
        await signIn('home')
        await until('the Task to be told of the sign-in', async () => told() === 1)
        await connect.waitFor({ state: 'detached' })
        must(logins() === 'ada-home@example.com,ada-work@example.com', `both, got ${logins()}`)
        await shoot(page, 'personal-outlook-another-answered')
      }),
  },
  {
    name: 'another Outlook account for a Task that uses none yet: the sign-in, then Use in task, answers it',
    expected: NO_MICROSOFT,
    run: (page, stack) =>
      withOutlook(page, stack, async ({ card: asked, connect, add, narrow, signIn, told }) => {
        await page.reload()
        await newTask(page)
        // Only this Task has this title: rowOf takes the first row that contains it.
        const title = 'Outlook not used yet'

        await send(page, `${title} E2E_DELIVERY:outlook-none`)
        await page.getByText('ACK E2E_DELIVERY:outlook-none').waitFor()
        await narrow(title)
        add('work')
        await page.reload()
        await rowOf(page, title).click()
        await send(page, 'Add one E2E_ASK_PERSONAL:outlook:another E2E_DELIVERY:outlook-unused')
        await page.getByText('ACK E2E_DELIVERY:outlook-unused').waitFor()
        const use = asked.getByRole('button', { name: 'Use in task', exact: true })

        await use.waitFor()
        await shoot(page, 'personal-outlook-unused')
        await signIn('home')
        await use.waitFor()
        must(told() === 0, 'the question to stay open until the Task may use the account')
        await shoot(page, 'personal-outlook-unused-signed-in')
        await use.click()
        await until('the Task to be told of the selection', async () => told() === 1)
        await connect.waitFor({ state: 'detached' })
        await shoot(page, 'personal-outlook-unused-answered')
      }),
  },
]

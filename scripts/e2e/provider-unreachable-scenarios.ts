// A computer's own setup failing a turn, said as what to do there, never the raw error.
// #3401: an agent that cannot reach its model API is told what to check, not EPROTO.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'

import { inDatabase } from './agent-sign-in-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { newTask, pickAgent, send, turnFailed } from './ui.ts'

import type { Scenario } from './ui.ts'

const SENTENCE =
  "This computer couldn't reach the model provider's API. Check its network, proxy, VPN or API base URL, or switch to another computer if you have one, then resend your message."
const UNCHECKED =
  "Codex couldn't check your ChatGPT account. Resend your message. If it keeps failing, check this computer's network, proxy or VPN, and whether Codex works there on its own."
const REINSTALL =
  "This runtime couldn't start on its computer. Switch this Bot to another runtime, or reinstall it there from its official installer, then resend your message."

export const providerUnreachableScenarios: Scenario[] = [
  {
    name: 'a turn that cannot reach the model API says to check the network, without the raw error',
    run: async (page) => {
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      // The fixture fails it as Claude Code does: -32603, Unable to connect to API (EPROTO).
      await send(page, 'Cannot reach the API E2E_API_UNREACHABLE E2E_DELIVERY:api-unreachable')
      await page.getByText(SENTENCE).filter({ visible: true }).first().waitFor()
      await page.screenshot({ path: `${artifacts}/api-unreachable.png` })
      const raw = await page.getByText(/Unable to connect to API|EPROTO/).count()

      if (raw > 0) throw new Error(`The chat shows the raw error ${raw} times`)
    },
  },
  {
    // #8354: OpenCode words a reset connection its own way, and the chat showed it raw.
    name: 'OpenCode losing its connection says to check the network, live and after a reload',
    // The fixture fails it on purpose; the backend still logs the agent's error.
    expected: /Cannot connect to API: ECONNRESET/,
    run: async (page) => {
      const sentence = page.getByText(SENTENCE).filter({ visible: true }).first()
      const checkNoRaw = async (when: string) => {
        const raw = await page.getByText(/Cannot connect to API|ECONNRESET|verbose: true/).count()

        if (raw > 0) throw new Error(`The chat shows the raw error ${raw} times ${when}`)
      }

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Lose it E2E_OPENCODE_UNREACHABLE E2E_DELIVERY:opencode-unreachable')
      await turnFailed(page, SENTENCE)
      await checkNoRaw('live')
      await page.screenshot({ path: `${artifacts}/opencode-unreachable.png` })
      await page.reload()
      await sentence.waitFor()
      await checkNoRaw('after a reload')
      await page.screenshot({ path: `${artifacts}/opencode-unreachable-reloaded.png` })
    },
  },
  {
    name: 'DeepSeek Harness failing to reach its API says to check the network, live and after a reload',
    // The fixture fails it on purpose; the backend still logs the agent's error.
    expected: /DeepSeek Messages transport failed/,
    run: async (page) => {
      const sentence = page.getByText(SENTENCE).filter({ visible: true }).first()
      const checkNoRaw = async (when: string) => {
        const raw = await page.getByText(/Messages transport failed|turn failed:/).count()

        if (raw > 0) throw new Error(`The chat shows the raw error ${raw} times ${when}`)
      }

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Drop it E2E_DSH_UNREACHABLE E2E_DELIVERY:dsh-unreachable')
      await turnFailed(page, SENTENCE)
      await checkNoRaw('live')
      await page.screenshot({ path: `${artifacts}/dsh-unreachable.png` })
      await page.reload()
      await sentence.waitFor()
      await checkNoRaw('after a reload')
      await page.screenshot({ path: `${artifacts}/dsh-unreachable-reloaded.png` })
    },
  },
  {
    // Nothing listens at the base URL or proxy: Claude Code words a refused connection its own way.
    name: 'a refused connection to the model API says to check the proxy or base URL',
    // The fixture fails it on purpose; the backend still logs the agent's error.
    expected: /Connection refused/,
    run: async (page) => {
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Refused E2E_API_REFUSED E2E_DELIVERY:api-refused')
      await turnFailed(page, SENTENCE)
      await page.screenshot({ path: `${artifacts}/api-refused.png` })
      const raw = await page.getByText(/ECONNREFUSED|firewall or proxy/).count()

      if (raw > 0) throw new Error(`The chat shows the raw error ${raw} times`)
    },
  },
  {
    // #8643: Codex gave up on ChatGPT, and the chat said the agent had not answered in time.
    name: 'Codex timing out on ChatGPT says to check the network, live and after a reload',
    // The fixture fails it on purpose; the backend still logs the agent's error.
    expected: /workspace routing discovery timed out/,
    run: async (page) => {
      const sentence = page.getByText(SENTENCE).filter({ visible: true }).first()
      const checkNoRaw = async (when: string) => {
        const raw = await page
          .getByText(/workspace routing discovery|did not respond in time/)
          .count()

        if (raw > 0) throw new Error(`The chat shows the raw or timeout error ${raw} times ${when}`)
      }

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Time out E2E_CODEX_ROUTING_TIMEOUT E2E_DELIVERY:codex-routing-timeout')
      await turnFailed(page, SENTENCE)
      await checkNoRaw('live')
      await page.screenshot({ path: `${artifacts}/codex-routing-timeout.png` })
      await page.reload()
      await sentence.waitFor()
      await checkNoRaw('after a reload')
      await page.screenshot({ path: `${artifacts}/codex-routing-timeout-reloaded.png` })
    },
  },
  {
    // Codex drops why the lookup failed: the chat showed its raw -32603 and no next step.
    name: 'Codex failing to check the ChatGPT account says what to try, live and after a reload',
    // The fixture fails it on purpose; the backend still logs the agent's error.
    expected: /workspace routing discovery failed/,
    run: async (page) => {
      const sentence = page.getByText(UNCHECKED).filter({ visible: true }).first()
      const checkNoRaw = async (when: string) => {
        const raw = await page.getByText(/workspace routing discovery|-32603/).count()

        if (raw > 0) throw new Error(`The chat shows the raw error ${raw} times ${when}`)
      }

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Check it E2E_CODEX_ROUTING_FAILED E2E_DELIVERY:codex-routing-failed')
      await turnFailed(page, UNCHECKED)
      await checkNoRaw('live')
      await page.screenshot({ path: `${artifacts}/codex-routing-failed.png` })
      await page.reload()
      await sentence.waitFor()
      await checkNoRaw('after a reload')
      await page.screenshot({ path: `${artifacts}/codex-routing-failed-reloaded.png` })
    },
  },
  {
    // Codex's account lookup often fails once and then works: no tool has run yet, so the
    // turn is sent again instead of being handed back to the person.
    name: 'a Codex account check failing once is tried again, and the turn answers',
    expected: /workspace routing discovery failed/,
    run: async (page, stack) => {
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      writeFileSync(`${stack.acpLog}.codex-routing-opening`, '')
      await send(page, 'Open it E2E_DELIVERY:codex-routing-once')
      await page
        .getByText('ACK E2E_DELIVERY:codex-routing-once')
        .or(page.getByText(UNCHECKED))
        .filter({ visible: true })
        .first()
        .waitFor()
      await page.screenshot({ path: `${artifacts}/codex-routing-once.png` })
      if ((await page.getByText(UNCHECKED).filter({ visible: true }).count()) > 0)
        throw new Error('The chat hands the failed account check back to the person')
    },
  },
  {
    name: 'a Codex account check failing after a tool ran is not tried again',
    expected: /workspace routing discovery timed out/,
    run: async (page, stack) => {
      const sent = () =>
        readFileSync(stack.acpLog, 'utf8')
          .split('\n')
          .filter((line) => line.includes('E2E_DELIVERY:codex-routing-tool')).length

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Deploy E2E_CODEX_ROUTING_AFTER_TOOL E2E_DELIVERY:codex-routing-tool')
      await page.getByText(SENTENCE).filter({ visible: true }).first().waitFor()
      await page.screenshot({ path: `${artifacts}/codex-routing-after-tool.png` })
      if (sent() !== 1) throw new Error(`The turn reached the agent ${sent()} times`)
    },
  },
  {
    name: 'a Codex account check failing once on a new Bot’s setup turn is tried again',
    expected: /workspace routing discovery failed/,
    run: async (page, stack) => {
      await page.getByRole('tab', { name: /^Bots/ }).click()
      await page.getByRole('button', { name: 'New', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New Bot', exact: true }).click()
      await page.getByRole('textbox', { name: 'Bot name' }).fill('Routing Once')
      writeFileSync(`${stack.acpLog}.codex-routing-opening`, '')
      await page.getByRole('button', { name: 'Create', exact: true }).click()
      const failed = () =>
        inDatabase(
          stack.mongoUri,
          `const bot = await db.collection('agent_conversations').findOne({ title: 'Routing Once' })
          const row = bot && await db.collection('agent_conversations').findOne({ timelineEvents: { $elemMatch: { kind: 'agent_reply_failed', agentId: bot.sessionId } } })
          console.log(row ? 'yes' : 'no')`,
        ) === 'yes'
      // Its own row in the list, which previews what it posted.
      const reply = page
        .locator('[data-sidebar-row]')
        .filter({ hasText: /Routing Once[\s\S]*POSTED/ })

      await until(
        'the setup turn to answer or fail',
        async () => failed() || (await reply.isVisible()),
        120_000,
      )
      await page.screenshot({ path: `${artifacts}/codex-routing-onboarding.png` })
      if (failed()) throw new Error('The new Bot’s setup turn failed and was left unanswered')
    },
  },
  {
    name: 'a turn that says nothing ends without an error, live and after a reload',
    run: async (page) => {
      const stop = page.locator('button[title="Stop"]').filter({ visible: true })
      const checkQuiet = async (when: string) => {
        const said = await page
          .getByText(/did not respond in time|Turn timed out|Something went wrong|^ACK /)
          .filter({ visible: true })
          .count()

        if (said > 0) throw new Error(`The silent turn shows a reply or an error ${when}`)
      }

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Stay quiet E2E_SAY_NOTHING E2E_DELIVERY:say-nothing')
      await stop.first().waitFor()
      await until('the silent turn to end', async () => (await stop.count()) === 0)
      await checkQuiet('live')
      await page.screenshot({ path: `${artifacts}/silent-turn.png` })
      await page.reload()
      await page.getByText('Stay quiet').filter({ visible: true }).first().waitFor()
      await checkQuiet('after a reload')
      await page.screenshot({ path: `${artifacts}/silent-turn-reloaded.png` })
    },
  },
  {
    name: 'a Codex install missing its binary says to reinstall, without the raw spawn error',
    // The fixture fails these turns on purpose; the backend still logs the agent's error.
    expected: /Codex process has exited with code 1:.*spawn \/Users\/e2e\/[^"]*ENOENT/,
    run: async (page) => {
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      // The fixture fails it as codex-acp does when the computer's npm Codex lost its binary.
      await send(page, 'Start Codex E2E_CODEX_BROKEN E2E_DELIVERY:codex-broken')
      await page.getByText(REINSTALL).filter({ visible: true }).first().waitFor()
      // The agent's own failure: the row that offers Switch runtime, as a signed-out agent's does.
      await page.getByRole('button', { name: 'Switch runtime' }).last().waitFor()
      await page.screenshot({ path: `${artifacts}/codex-broken.png` })
      const raw = await page.getByText(/ENOENT|codex-darwin-arm64|process has exited/).count()

      if (raw > 0) throw new Error(`The chat shows the raw error ${raw} times`)
    },
  },
  {
    // The chat no longer says a Bot couldn't reply: a new Bot whose setup turn fails keeps
    // its plain welcome, and the record stays only to wake it once it is moved.
    name: 'a new Bot whose setup turn fails keeps its plain welcome',
    expected: /Codex process has exited with code 1:.*spawn \/Users\/e2e\/[^"]*ENOENT/,
    run: async (page, stack) => {
      const broken = `${stack.acpLog}.codex-broken-onboarding`

      await page.getByRole('tab', { name: /^Bots/ }).click()
      await page.getByRole('button', { name: 'New', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New Bot', exact: true }).click()
      await page.getByRole('textbox', { name: 'Bot name' }).fill('Onboarding Codex')
      writeFileSync(broken, '')
      try {
        await page.getByRole('button', { name: 'Create', exact: true }).click()
        await until(
          'the setup turn’s couldn’t-reply record',
          async () =>
            inDatabase(
              stack.mongoUri,
              `const bot = await db.collection('agent_conversations').findOne({ title: 'Onboarding Codex' })
              const row = bot && await db.collection('agent_conversations').findOne({ timelineEvents: { $elemMatch: { kind: 'agent_reply_failed', agentId: bot.sessionId } } })
              console.log(row ? 'yes' : 'no')`,
            ) === 'yes',
          120_000,
        )
        await page
          .getByText('You can start by telling Onboarding Codex what you would like to do.')
          .waitFor()
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await page.screenshot({ path: `${artifacts}/bot-onboarding-codex-broken-light.png` })
        const said = await page.getByText(/couldn’t reply|first reply could not be sent/).count()

        if (said > 0) throw new Error(`The chat still says the Bot could not reply ${said} times`)
      } finally {
        rmSync(broken, { force: true })
      }
    },
  },
]

// The Bot's own chat. Like spendLimitScenarios, it needs the Bot created earlier in the chain,
// and leaves that Bot's last turn failed.
export const codexAccountBotScenarios: Scenario[] = [
  {
    name: 'a Bot chat names Codex failing to check the ChatGPT account',
    // The fixture fails it on purpose; the backend still logs the agent's error.
    expected: /workspace routing discovery failed/,
    run: async (page) => {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await page.getByText('Message E2E Bot', { exact: true }).waitFor()
      await send(page, 'Check it E2E_CODEX_ROUTING_FAILED E2E_DELIVERY:codex-routing-bot')
      await page.getByText('Couldn’t reply: Codex couldn’t check the ChatGPT account').waitFor()
      await page.screenshot({ path: `${artifacts}/codex-routing-failed-bot-chat.png` })
    },
  },
]

// Local check for #5870: a named chat with one Bot in it is a channel under its own
// name, not a second row for the Bot. Run with: bun scripts/e2e/run-named-bot-chat.ts
import { agentEvents, agentLog } from './agent-log.ts'
import { updateBot } from './bot-access-db.ts'
import { createBotScenario, finishBotSetupScenario } from './bot-chat-scenarios.ts'
import { startDesktop } from './desktop.ts'
import { rest } from './leave-helpers.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { signInScenarios } from './sign-in-scenarios.ts'
import { startStack } from './stack.ts'

import type { Page } from 'playwright-core'

type Listed = { sessionId: string; title?: string; group?: true; lastActiveAt: string }

let failed = false
const shot = async (page: Page, name: string) => {
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })
  await page.screenshot({ path: `${artifacts}/${name}.png` })
}

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()
  const desktop = await startDesktop(stack.apiUrl)
  const { page } = desktop
  const api = rest(stack, stack.token)
  const team = { teamId: stack.teamId }

  for (const step of [...signInScenarios, createBotScenario, finishBotSetupScenario])
    await step.run(page, stack)
  const dm = agentLog(stack).find((entry) => entry.event === 'channel')?.detail

  if (!dm) throw new Error('The Bot has no chat')
  const { agents } = await api<{ agents: { sessionId: string }[] }>(
    'GET',
    `/agent/conversations/${dm}/agents?teamId=${stack.teamId}`,
  )
  const bot = agents[0]?.sessionId ?? ''
  const post = (chat: string, text: string) =>
    api('POST', `/agent/conversations/${chat}/channel-messages`, { ...team, text })
  // Each chat's first note is in no row's preview, so seeing it says which chat is open.
  const turn = async (chat: string, marker: string) => {
    await post(chat, `Fictional note ${marker} E2E_DELIVERY:${marker}`)
    await until(`the Bot to answer ${marker}`, async () =>
      agentEvents(stack).includes(`finish E2E_DELIVERY:${marker}`),
    )
    await page.waitForTimeout(3_000)
  }
  const chatWith = async (title?: string) => {
    const { sessionId } = await api<{ sessionId: string }>('POST', '/agent/channels', {
      ...team,
      ...(title ? { title } : {}),
    })

    await api('POST', `/agent/conversations/${sessionId}/agents`, { ...team, sessionId: bot })

    return sessionId
  }
  const notes: Record<string, string> = { DM: 'Fictional note dm-first' }
  const report = async (label: string) => {
    const { conversations } = await api<{ conversations: Listed[] }>(
      'GET',
      `/agent/conversations?teamId=${stack.teamId}&scope=mine&kind=channel&archived=exclude`,
    )

    for (const c of conversations)
      console.log(
        `${label} api | ${c.sessionId === dm ? 'DM' : c.sessionId.slice(0, 8)} | title=${JSON.stringify(c.title ?? '')} | group=${String(c.group ?? false)} | ${c.lastActiveAt}`,
      )
    await page.getByRole('tab', { name: 'Bots' }).click()
    const rows = page.getByRole('tabpanel', { name: 'Bots' }).locator('[data-sidebar-row]')

    for (const text of await rows.allInnerTexts())
      console.log(`${label} row: ${JSON.stringify(text.replace(/\s+/g, ' '))}`)
    await shot(page, `${label}-list`)
    for (const text of await rows.allInnerTexts()) {
      const name = text.split('\n')[0]?.trim() ?? ''

      await rows.filter({ hasText: name }).first().click()
      await page.waitForTimeout(2_000)
      const open = []

      for (const [chat, note] of Object.entries(notes))
        if (await page.getByText(note).count()) open.push(chat)
      console.log(`${label} click "${name}" opens: ${open.join(', ') || 'none of the known chats'}`)
      await shot(page, `${label}-open-${name.replace(/\W+/g, '-')}`)
    }
  }

  await turn(dm, 'dm-first')
  await report('0-start')

  // A. The group dialog's calls: a named group, then the Bot added.
  const dialog = await api<{ sessionId: string }>('POST', '/agent/channels', {
    ...team,
    group: true,
    title: 'E2E dialog room',
  })

  await api('POST', `/agent/conversations/${dialog.sessionId}/agents`, { ...team, sessionId: bot })
  notes['dialog room'] = 'Fictional note dialog-post'
  await turn(dialog.sessionId, 'dialog-post')
  await page.waitForTimeout(61_000)
  await turn(dm, 'dm-after-dialog')
  await report('A-dialog')

  // B. The Bot makes the channel with its channel_create tool, posts, and is answered there.
  const me = await api<{ participants: { id: string; agent?: boolean }[] }>(
    'GET',
    `/agent/conversations/${dm}/participants?teamId=${stack.teamId}`,
  )
  const owner = me.participants.find((p) => !p.agent)?.id ?? stack.email
  const listed = async () =>
    (
      await api<{ conversations: Listed[] }>(
        'GET',
        `/agent/conversations?teamId=${stack.teamId}&scope=mine&kind=channel&archived=exclude`,
      )
    ).conversations

  await post(
    dm,
    `Make a room E2E_CALL channel_create ${JSON.stringify({ label: 'Make a room', name: 'E2E bot room', people: [owner], message: 'Fictional bot post in its room' })}`,
  )
  await until('the Bot room', async () => (await listed()).some((c) => c.title === 'E2E bot room'))
  const room = (await listed()).find((c) => c.title === 'E2E bot room')?.sessionId ?? ''

  notes['bot room'] = 'Fictional note bot-room-post'
  await turn(room, 'bot-room-post')
  await page.waitForTimeout(61_000)
  await turn(dm, 'dm-after-bot-room')
  await report('B-bot')

  // C. A named channel without the group mark, as channels made before it existed are.
  const plain = await chatWith('E2E plain room')

  notes['plain room'] = 'Fictional note plain-post'
  await turn(plain, 'plain-post')
  await page.waitForTimeout(61_000)
  await turn(dm, 'dm-after-plain')
  await report('C-plain')

  // Known trade-off: a Bot's own chat renamed before renaming moved to the Bot stores its name.
  const old = await chatWith()

  notes['old Bot chat'] = 'Fictional note old-dm-post'
  await turn(old, 'old-dm-post')
  updateBot(stack, old, { $set: { title: 'E2E renamed Bot chat' } })
  await page.waitForTimeout(61_000)
  await turn(dm, 'dm-after-old')
  await page.reload()
  await page.waitForTimeout(5_000)
  await report('D-renamed')
  await turn(old, 'old-dm-still-answers')
  console.log('D-renamed: the Bot still answers in the renamed chat')

  // Archiving the Bot takes its own chat, and leaves the named ones.
  const moved = await api<{ sessionIds?: string[] }>(
    'PATCH',
    `/agent/conversations/${bot}/archive`,
    { ...team, archived: true },
  )
  const names: Record<string, string> = {
    [bot]: 'Bot',
    [dm]: 'DM',
    [dialog.sessionId]: 'dialog room',
    [room]: 'bot room',
    [plain]: 'plain room',
    [old]: 'renamed Bot chat',
  }

  console.log(
    `archive Bot moved: ${(moved.sessionIds ?? []).map((id) => names[id] ?? id).join(', ')}`,
  )
  await desktop.close(failed)
} catch (err) {
  console.error(err)
  failed = true
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { artifacts, until } from '../processes.ts'
import { newTask, send } from '../ui.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'
import type { Page } from 'playwright-core'

const SUBTASKS = 11
const summary = (page: Page) => page.getByLabel('Task summary', { exact: true })
const region = (page: Page, name: string) =>
  summary(page).getByRole('region', { name, exact: true })
const toggle = (page: Page, name = 'Triggers') =>
  region(page, name).getByRole('button', { name, exact: true })
const handle = (page: Page, name = 'Triggers') =>
  region(page, name).getByRole('button', { name: `Drag to reorder: ${name}`, exact: true })
const order = (page: Page) =>
  summary(page)
    .locator('[data-summary-section]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-summary-section')))
const handleOpacity = (page: Page, name?: string) =>
  handle(page, name).evaluate((node) => Number(getComputedStyle(node).opacity))

/** Gaps between neighbouring cards in list order, skipping the one being carried. */
const restingGaps = (page: Page) =>
  summary(page)
    .locator('[data-summary-section]')
    .evaluateAll((nodes) =>
      nodes.slice(1).flatMap((node, index) => {
        const above = nodes[index]

        if (node.hasAttribute('data-dragging') || above.hasAttribute('data-dragging')) return []

        return [Math.round(node.getBoundingClientRect().top - above.getBoundingClientRect().bottom)]
      }),
    )

async function shoot(page: Page, name: string) {
  await page.waitForTimeout(800)
  await page.screenshot({ path: `${artifacts}/summary-${name}-light.png` })
}

async function api(stack: Stack, method: string, path: string, body?: object) {
  const response = await fetch(`${stack.apiUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  assert.ok(response.ok, `${method} ${path}: ${response.status}`)

  return response.json()
}

async function showSummary(page: Page) {
  if (!(await summary(page).isVisible()))
    await page
      .getByRole('button', { name: /task summary$/ })
      .first()
      .click()
  await region(page, 'Triggers').waitFor()
}

/** Starts a Task with a Trigger and opens its summary. */
async function openTask(page: Page, stack: Stack, teamId: string, marker: string) {
  await newTask(page)
  await send(page, `Plan the release notes E2E_DELIVERY:${marker}`)
  await page.getByText(`ACK E2E_DELIVERY:${marker}`).waitFor()
  const search = encodeURIComponent(`E2E_DELIVERY:${marker}`)
  const found = (await api(
    stack,
    'GET',
    `/agent/conversations?teamId=${teamId}&search=${search}`,
  )) as { conversations: { sessionId: string }[] }
  const sessionId = found.conversations[0]!.sessionId

  await api(stack, 'POST', '/agent/triggers', {
    teamId,
    targetSessionId: sessionId,
    name: 'Weekly release notes',
    triggerType: 'cron',
    cronExpression: '0 9 * * 1',
    messageTemplate: 'Draft the weekly release notes',
  })
  await showSummary(page)

  return sessionId
}

/** A sub-Task seeded as an imported session, so no agent turn runs for it. */
async function subTask(stack: Stack, parentSessionId: string, title: string) {
  const sessionId = randomUUID()

  await api(stack, 'PUT', `/agent/conversations/${sessionId}/transcript`, {
    teamId: stack.teamId,
    title,
    agentRuntime: 'claude-code',
    import: true,
    messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: title }] }],
  })
  await api(stack, 'PUT', `/agent/conversations/${sessionId}/parent`, {
    teamId: stack.teamId,
    parentSessionId,
  })
}

const scenario: Scenario = {
  name: 'summary sections collapse, lift and reorder by pointer and keyboard, kept per team',
  run: async (page, stack) => {
    const task = await openTask(page, stack, stack.teamId, 'summary-layout')

    for (let index = 1; index <= SUBTASKS; index++)
      await subTask(stack, task, `Release check ${index}`)
    // This window hears nothing of the imports; a reload reads them.
    await page.reload()
    await showSummary(page)
    const subtasks = region(page, 'Sub-tasks').getByRole('button', { name: /Release check/ })
    // The list previews ten rows and keeps the eleventh behind its button.
    const more = region(page, 'Sub-tasks').getByRole('button', { name: 'Show 1 more', exact: true })

    await until('preview offers the rest', async () => ((await more.count()) ? true : undefined))
    assert.equal(await subtasks.count(), 10)
    await more.click()
    await until('every sub-task listed', async () =>
      (await subtasks.count()) >= SUBTASKS ? true : undefined,
    )
    await page.evaluate(() => {
      document.documentElement.classList.replace('dark', 'light')
      localStorage.setItem('theme', 'light')
    })
    const initial = await order(page)

    assert.ok(initial.indexOf('triggers') < initial.indexOf('sub-agents'), initial.join())
    // Collapsible titles share the left edge of the fixed cards; the grip waits for hover.
    const fixed = await summary(page)
      .getByRole('region', { name: 'Needs your input', exact: true })
      .getByRole('heading')
      .boundingBox()
    const titled = await toggle(page).locator('span').first().boundingBox()

    assert.ok(fixed && titled && Math.abs(fixed.x - titled.x) < 1, 'section titles align')
    await page.mouse.move(0, 0)
    await until('handle hidden at rest', async () => (await handleOpacity(page)) === 0)
    await shoot(page, 'expanded')
    await page.waitForTimeout(800)
    await region(page, 'Sub-tasks').screenshot({ path: `${artifacts}/summary-subtasks-light.png` })
    await toggle(page).click()
    assert.equal(await toggle(page).getAttribute('aria-expanded'), 'false')
    await shoot(page, 'collapsed')
    await toggle(page).click()
    await handle(page).focus()
    await until('focused handle shows', async () => (await handleOpacity(page)) === 1)
    await handle(page).press('ArrowDown')
    await until('keyboard reorder', async () => {
      const now = await order(page)

      return now.indexOf('triggers') > now.indexOf('sub-agents') ? true : undefined
    })
    assert.ok(await handle(page).evaluate((node) => node === document.activeElement))
    await handle(page).press('ArrowUp')
    assert.deepEqual(await order(page), initial)
    await handle(page).blur()
    // Carry Sub-tasks above Triggers by its grip.
    await toggle(page).scrollIntoViewIfNeeded()
    const source = await handle(page, 'Sub-tasks').boundingBox()
    const target = await region(page, 'Triggers').boundingBox()

    assert.ok(source && target)
    const x = source.x + source.width / 2

    await page.mouse.move(x, source.y + source.height / 2)
    await until('hovered handle shows', async () => (await handleOpacity(page, 'Sub-tasks')) === 1)
    await page.mouse.down()
    await page.mouse.move(x, source.y - 12, { steps: 4 })
    await page.waitForTimeout(150)
    await page.mouse.move(x, target.y + 12, { steps: 30 })
    await shoot(page, 'mid-drag')
    assert.ok(
      await region(page, 'Sub-tasks').evaluate((node) => node.hasAttribute('data-dragging')),
    )
    const gaps = await restingGaps(page)

    assert.ok(
      gaps.every((gap) => gap === 12),
      `resting gaps: ${gaps.join()}`,
    )
    await page.mouse.up()
    await until('pointer reorder', async () => {
      const now = await order(page)

      return now.indexOf('sub-agents') < now.indexOf('triggers') ? true : undefined
    })
    await page.mouse.move(0, 0)
    await shoot(page, 'reordered')
    const savedOrder = await order(page)

    await toggle(page).click()
    await page.reload()
    await showSummary(page)
    assert.deepEqual(await order(page), savedOrder)
    assert.equal(await toggle(page).getAttribute('aria-expanded'), 'false')
    await shoot(page, 'reloaded')
    // Another team starts from the default layout; returning restores this team's.
    const other = await api(stack, 'POST', '/teams', { name: 'Layout Second Team' })
    const fixtureUrl = execFileSync(
      'bun',
      [
        '-e',
        `
      import { MongoClient } from 'mongodb'
      const client = await new MongoClient(process.argv[1]).connect()
      const runtime = await client.db('nuphos_e2e').collection('claude_code_runtimes')
        .findOne({ teamId: process.argv[2], label: 'E2E fixture agent' })
      console.log(runtime.url)
      await client.close()`,
        stack.mongoUri,
        stack.teamId,
      ],
      { cwd: resolve(import.meta.dirname, '../../../apps/backend') },
    )
      .toString()
      .trim()

    assert.equal(new URL(fixtureUrl).hostname, '127.0.0.1')
    await api(stack, 'POST', `/teams/${other.team.id}/agent-runtimes/external`, {
      url: fixtureUrl,
      provider: 'claude-code',
      label: 'Layout fixture agent',
      authKey: 'local-e2e-openab-transport-key-123456789',
      controlKey: 'local-e2e-openab-control-key-123456789',
    })
    const switchTeam = async (name: string) => {
      await page
        .getByText(/^(?:E2E|Layout Second Team)$/)
        .first()
        .click()
      await page.getByRole('menuitem', { name: 'Switch team' }).click()
      await page.getByRole('menuitem', { name: new RegExp(`${name}$`) }).click()
    }

    await switchTeam('Layout Second Team')
    await openTask(page, stack, other.team.id, 'summary-layout-other')
    assert.equal(await toggle(page).getAttribute('aria-expanded'), 'true')
    await switchTeam('E2E')
    await page.getByRole('tab', { name: 'Tasks' }).click()
    await page
      .locator('[data-sidebar-row]')
      .filter({ hasText: 'Plan the release notes' })
      .first()
      .click()
    await showSummary(page)
    assert.deepEqual(await order(page), savedOrder)
    assert.equal(await toggle(page).getAttribute('aria-expanded'), 'false')
    await shoot(page, 'team-return')
    // Leave later scenarios with the default layout and the summary closed.
    await page.evaluate(
      (teamId) => localStorage.removeItem(`chat-summary-layout:${teamId}`),
      stack.teamId,
    )
    await page
      .getByRole('button', { name: /task summary$/ })
      .first()
      .click()
  },
}

export default scenario

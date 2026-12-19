import { randomUUID } from 'node:crypto'

import { expect, test } from 'bun:test'

import { consumeBoardWakeQuota, WAKES_PER_BOT, WAKES_PER_MEMBER } from './board-wake-quota'

const limited = { code: 'rate_limited', status: 429 }

test('a member runs out of wakes while a teammate still has theirs', async () => {
  const team = randomUUID()

  for (let n = 0; n < WAKES_PER_MEMBER.limit; n += 1) await consumeBoardWakeQuota(team, 'a', 'bot')
  await expect(consumeBoardWakeQuota(team, 'a', 'bot')).rejects.toMatchObject(limited)
  await expect(consumeBoardWakeQuota(team, 'a', 'other-bot')).rejects.toMatchObject(limited)
  await consumeBoardWakeQuota(team, 'b', 'bot')
})

test('a Bot is protected from many members together', async () => {
  const team = randomUUID()

  for (let n = 0; n < WAKES_PER_BOT.limit; n += 1)
    await consumeBoardWakeQuota(team, `member-${String(n)}`, 'bot')
  await expect(consumeBoardWakeQuota(team, 'one-more', 'bot')).rejects.toMatchObject(limited)
  await consumeBoardWakeQuota(team, 'one-more', 'other-bot')
})

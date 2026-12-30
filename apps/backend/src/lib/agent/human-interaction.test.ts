import { expect, test } from 'bun:test'

import { captureHumanInteraction } from '@/lib/agent/human-interaction'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePosthog } from '@/lib/test/doubles/posthog'

const captured: unknown[] = []
let teamName = 'Example Team'
let lookupFails = false
let lookups = 0
let configured = true

usePosthog({
  capture: (_event, options) => captured.push(options?.properties),
  isPostHogConfigured: () => configured,
})
useIdentity({
  getTeamsByIds: () => {
    lookups += 1

    return lookupFails
      ? Promise.reject(new Error('database unavailable'))
      : Promise.resolve([{ name: teamName }])
  },
})

const context = {
  get: (key: string) => (key === 'userId' ? 'user-1' : undefined),
  req: { header: () => '' },
} as unknown as Parameters<typeof captureHumanInteraction>[0]

async function interact() {
  captured.length = 0
  captureHumanInteraction(context, 'chat', 'team-1')
  await Bun.sleep(0)

  return captured
}

test('sends the current team name, including after a rename', async () => {
  expect(await interact()).toMatchObject([{ team_id: 'team-1', team_name: 'Example Team' }])

  teamName = 'Renamed Team'
  expect(await interact()).toMatchObject([{ team_id: 'team-1', team_name: 'Renamed Team' }])
})

test('still counts the action when the team cannot be read', async () => {
  lookupFails = true
  const events = await interact()

  expect(events).toHaveLength(1)
  expect(events[0]).not.toHaveProperty('team_name')
})

test('does not read the team when PostHog is not configured', async () => {
  configured = false
  lookups = 0
  await interact()

  expect(lookups).toBe(0)
})

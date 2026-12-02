// Break the pre-existing routes/agent constants ↔ run-pump-helpers init-order
// cycle the composer's imports would otherwise trip (same as the sibling
// preview tests).
import '@/routes/agent'

import { expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'

import { buildPreviewSystemPrompt } from './preview-prompt'

import type { AgentDevice } from '@/lib/agent/devices/store'

const devices: Record<string, Partial<AgentDevice>> = {
  linux: { label: 'Linux PC', platform: 'linux' },
}

useAgentDeviceStore({
  getAgentDevice: async (_userId, deviceId) => (devices[deviceId] ?? null) as AgentDevice | null,
})

// A `computer` card may name another selected computer in `device` (#5593, #5610), so a computer
// with no screen of its own does not rule the card out.
test('a computer with no screen is told it can hand over another selected computer', async () => {
  const prompt = await buildPreviewSystemPrompt({
    userId: 'user-1',
    teamId: 'team-1',
    sessionId: 'conv-1',
    locale: 'en',
    provider: 'codex',
    runtimeId: localRuntimeId({ userId: 'user-1', deviceId: 'linux', provider: 'codex' }),
  })

  expect(prompt).toContain('this computer has no screen to hand over')
  expect(prompt).not.toContain('card is refused here')
  expect(prompt).toContain('another computer selected for this conversation')
  expect(prompt).toContain('its deviceId in `device`')
})

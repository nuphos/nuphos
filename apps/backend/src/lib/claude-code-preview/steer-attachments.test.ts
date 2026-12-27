import { afterEach, expect, spyOn, test } from 'bun:test'

import { takeSteerSender } from '@/lib/agent/steer-senders'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'

import { OpenAbAcpClient } from './openab-acp-client'
import * as runtimeFiles from './runtime-attachments'
import { steerConversationRuntime } from './session-execution-state'

import type { AgentConversation } from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const sealed = `e2e1.1.${'A'.repeat(59)}`
let encryption: { state: 'on' } | undefined
let sent = ''

useDb({
  db: () =>
    ({
      collection: () => ({ findOne: async () => ({ encryption }) }),
    }) as unknown as ReturnType<typeof dbActual.db>,
})
useConversationChatRoute({
  resolveConversationChatRuntime: async () =>
    ({ endpoint: { url: 'ws://runtime.test', authKey: 'k' } }) as never,
})

let spies: { mockRestore: () => void }[] = []

afterEach(() => spies.forEach((spy) => spy.mockRestore()))

async function steerWithFile(text: string) {
  spies = [
    spyOn(runtimeFiles, 'runtimeAttachments').mockResolvedValue([{ name: 'a.png' }] as never),
    spyOn(runtimeFiles, 'materializeRuntimeAttachments').mockResolvedValue([]),
    spyOn(OpenAbAcpClient, 'connect').mockResolvedValue({
      initialize: async () => ({}),
      steerSession: async (_session: string, value: string) => {
        sent = value

        return { outcome: 'injected' }
      },
      close: () => {},
    } as never),
  ]

  return steerConversationRuntime(
    {
      sessionId: 's1',
      userId: 'owner',
      teamId,
      claudeCodePreview: { runtimeUrl: 'ws://runtime.test', openabSessionId: 'o1' },
    } as AgentConversation,
    { text, groupId: 'b'.repeat(24), userId: 'owner', metadata: {} as never },
    'm1',
  )
}

test('an encrypted team’s steer with files sends the sealed text as it came', async () => {
  encryption = { state: 'on' }
  await steerWithFile(sealed)

  expect(sent).toBe(sealed)
  expect((await takeSteerSender('s1', 'm1')).fileNames).toEqual(['a.png'])
})

test('an encrypted team’s attachment-only steer puts no file name in the text', async () => {
  encryption = { state: 'on' }
  await steerWithFile('')

  expect(sent).toBe('')
  expect((await takeSteerSender('s1', 'm1')).text).toBe('')
})

test('an unencrypted team’s steer still names its files in the text', async () => {
  encryption = undefined
  await steerWithFile('Look')

  expect(sent).toBe('Look\n\n[Attached: a.png]')
  await takeSteerSender('s1', 'm1')
})

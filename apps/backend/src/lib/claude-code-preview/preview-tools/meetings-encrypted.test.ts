// The server writes a meeting Task's first message itself, so it has nothing sealed to store.
import { afterAll, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as meetings from '@/lib/meetings/meetings'
import { useDb } from '@/lib/test/doubles/db'

import { meetingToolModule } from './meetings'

import type { PreviewToolContext } from '../preview-tool-context'
import type { EncryptionState } from '@/lib/identity/encryption'

let state: EncryptionState = 'off'

useDb({
  db: () => ({ collection: () => ({ findOne: async () => ({ encryption: { state } }) }) }),
})
const joined = spyOn(meetings, 'joinMeeting').mockResolvedValue({ threadId: 't' } as never)
const { recall } = config.meetings

config.meetings.recall = {} as typeof recall
afterAll(() => {
  config.meetings.recall = recall
  joined.mockRestore()
})

const ctx = { userId: 'owner', teamId: new ObjectId().toHexString(), sessionId: 'bot' }
const join = async () =>
  JSON.stringify(
    await meetingToolModule()
      .handlers(ctx as PreviewToolContext)
      .meeting_join?.({ label: 'x', url: 'https://meet.example.com/abc' }),
  )

test('an end-to-end encrypted team joins no meeting', async () => {
  for (const encrypted of ['enabling', 'on'] as const) {
    state = encrypted
    expect(await join()).toContain('end-to-end encrypted')
  }
  expect(joined).not.toHaveBeenCalled()
  state = 'off'
  await join()
  expect(joined).toHaveBeenCalledTimes(1)
})

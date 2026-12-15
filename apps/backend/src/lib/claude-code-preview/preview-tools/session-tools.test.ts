import { afterAll, expect, spyOn, test } from 'bun:test'

import { capabilities } from '@/lib/identity/encryption'
import * as teamEncryption from '@/lib/team-encryption'

import { sessionTools } from './index'

import type { PreviewToolContext } from '../preview-tool-context'

const ctx = { userId: 'u1', sessionId: 'conv-1', teamId: 't1' } as PreviewToolContext
const state = spyOn(teamEncryption, 'teamCapabilities')

afterAll(() => state.mockRestore())

test("an end-to-end encrypted team's agent is not offered rename_conversation", async () => {
  state.mockResolvedValue(capabilities())
  expect(Object.keys(await sessionTools(ctx))).toContain('rename_conversation')

  state.mockResolvedValue(capabilities('on'))
  const tools = Object.keys(await sessionTools(ctx))

  expect(tools).not.toContain('rename_conversation')
  expect(tools).toContain('read_conversation')
})

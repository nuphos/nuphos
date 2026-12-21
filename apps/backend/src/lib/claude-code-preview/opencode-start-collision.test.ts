import { expect, test } from 'bun:test'

import { OpenAbRpcError } from './openab-acp-errors'
import { userSetupFailure } from './plain-failure'
import { classifyPreviewInterruption } from './preview-transcript'

import { formatAgentStreamError } from '@/routes/agent/errors'

// OpenCode 2.x on Windows, whose `opencode acp` lost the race for its database migration to
// another OpenCode starting at the same time, as logged on 2026-12-18: openab passes on the start
// of its stderr, a Bun stack (path shortened).
const collision = new OpenAbRpcError(
  '**Agent Output**\nError: Standalone server exited before reporting readiness\n    at <anonymous> (B:/~BUN/root/chunk-6ba1690c.js:2:1020)\n    at cli.standalone.endpoint (B:/~BUN/root/chunk-h490bvfy.js:9:6469)\n…',
)
const live = () => formatAgentStreamError(collision)
const stored = () => classifyPreviewInterruption(collision, false).message

test('an OpenCode server that exits before it is ready is one plain sentence, live and stored alike', () => {
  expect(live()).toStartWith("OpenCode couldn't start")
  expect(stored()).toBe(live())
})

test('its Bun stack never reaches the user', () => {
  for (const message of [live(), stored()]) {
    expect(message).not.toContain('Standalone server')
    expect(message).not.toContain('B:/~BUN')
  }
})

// A resend gets past the race, and the install is not broken.
test('the sentence says a resend usually works and does not ask for a reinstall', () => {
  expect(live()).toContain('Resend your message')
  expect(live()).not.toMatch(/reinstall/iu)
})

test('a collision is not a lasting setup failure or a broken CLI', () => {
  expect(userSetupFailure(collision)).toBeUndefined()
  expect(classifyPreviewInterruption(collision, false).cause).not.toBe('cli')
})

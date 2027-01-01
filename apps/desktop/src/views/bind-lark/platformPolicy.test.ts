import assert from 'node:assert/strict'
import { test } from 'node:test'

import { larkPlatformPolicyMessage } from './platformPolicy.ts'

// The shape the atlas IPC helper rethrows a backend error in.
function backendError(payload: { code: string; message: string; details?: unknown }): Error {
  return new Error(`__ATLAS_API_ERROR__${JSON.stringify(payload)}`)
}

test('a platform-policy refusal tells the user to switch accounts and carries the log id', () => {
  const message = larkPlatformPolicyMessage(
    backendError({
      code: 'lark_platform_policy',
      message: 'Feishu / Lark refused this app under its platform policy (code 21001)',
      details: { larkCode: 21001, logId: '20261221173300ABCDEF' },
    }),
  )

  assert.ok(message?.includes('Feishu organization account'), String(message))
  assert.ok(message?.includes('log ID 20261221173300ABCDEF'), String(message))
})

test('without a log id the refusal still names the next step', () => {
  const message = larkPlatformPolicyMessage(
    backendError({
      code: 'lark_platform_policy',
      message: 'refused',
      details: { larkCode: 21001 },
    }),
  )

  assert.ok(message?.includes('Feishu organization account'), String(message))
  assert.ok(!message?.includes('log ID'), String(message))
})

test('every other bind failure is left to the generic error toast', () => {
  assert.equal(
    larkPlatformPolicyMessage(
      backendError({ code: 'lark_api_error', message: 'invalid param (code 10003)' }),
    ),
    null,
  )
  assert.equal(larkPlatformPolicyMessage(new Error('fetch failed')), null)
})

test('tells the admin to enable an app the organization has not enabled', () => {
  const message = larkPlatformPolicyMessage(
    backendError({ code: 'lark_app_not_enabled', message: 'from the server' }),
  )

  assert.match(message ?? '', /code 232034/)
})

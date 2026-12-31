// Binding a Lark app first mints a tenant_access_token. When Feishu's platform
// policy refuses the app (code 21001), retrying cannot help, so the bind must
// fail as the user's to fix (4xx, no exception report) and say what to do.
import { afterEach, describe, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'

import { larkApi, verifyLarkCredentials } from './api-core'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function larkAnswers(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json', ...headers },
      }),
    )) as unknown as typeof fetch
}

async function bindError(appId: string): Promise<AppError> {
  const failure: unknown = await verifyLarkCredentials({
    appId,
    appSecret: 'secret',
    domain: 'feishu',
  }).then(
    () => null,
    (err: unknown) => err,
  )

  expect(failure).toBeInstanceOf(AppError)

  return failure as AppError
}

const POLICY_MSG =
  'Access denied due to platform policy. If you have questions, contact customer support for help.'

describe('verifyLarkCredentials', () => {
  test('a platform-policy refusal is the user’s to fix, with the next step and Lark log id', async () => {
    larkAnswers({ code: 21001, msg: POLICY_MSG }, { 'x-tt-logid': '20261221173300ABCDEF' })

    const err = await bindError('cli_policy_with_logid')

    expect(err.status).toBe(422)
    expect(err.code).toBe('lark_platform_policy')
    expect(err.message).toContain('Feishu organization account')
    expect(err.message).toContain('20261221173300ABCDEF')
    expect(err.details).toEqual({ larkCode: 21001, logId: '20261221173300ABCDEF' })
  })

  test('without a log id header the refusal still explains the next step', async () => {
    larkAnswers({ code: 21001, msg: POLICY_MSG })

    const err = await bindError('cli_policy_without_logid')

    expect(err.status).toBe(422)
    expect(err.code).toBe('lark_platform_policy')
    expect(err.message).not.toContain('log ID')
    expect(err.details).toEqual({ larkCode: 21001 })
  })

  test('other Lark error codes keep passing Lark’s message through as before', async () => {
    larkAnswers({ code: 10003, msg: 'invalid param' }, { 'x-tt-logid': 'unused' })

    const err = await bindError('cli_bad_secret')

    expect(err.status).toBe(502)
    expect(err.code).toBe('lark_api_error')
    expect(err.message).toBe('invalid param (code 10003)')
  })
})

describe('larkApi', () => {
  test('an app not enabled in the tenant is the user’s to fix, with the next step', async () => {
    larkAnswers({ code: 0, tenant_access_token: 'token' })
    const ctx = { appId: 'cli_not_enabled', appSecret: 'secret', domain: 'larksuite' } as const

    await verifyLarkCredentials(ctx)
    larkAnswers({ code: 232034, msg: 'The app is unavailable or inactivated by the tenant.' })

    const err = (await larkApi({ ctx, method: 'GET', path: '/open-apis/im/v1/chats' }).then(
      () => null,
      (failure: unknown) => failure,
    )) as AppError

    expect(err.status).toBe(422)
    expect(err.code).toBe('lark_app_not_enabled')
    expect(err.message).toContain('Publish and enable it')
    expect(err.details).toEqual({ larkCode: 232034 })
  })
})

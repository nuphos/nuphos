import { afterEach, describe, expect, it } from 'bun:test'

import { getLarkGroup } from '@/lib/lark/destinations'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function larkAnswers(code: number) {
  globalThis.fetch = (async (input: unknown) =>
    String(input).includes('tenant_access_token')
      ? Response.json({ code: 0, tenant_access_token: 't', expire: 7200 })
      : Response.json({ code, msg: 'refused' }, { status: 400 })) as unknown as typeof fetch
}

const ctx = { appId: 'cli_destinations_test', appSecret: 's', domain: 'larksuite' } as const

describe('getLarkGroup', () => {
  it('reports a disabled app instead of a missing chat', async () => {
    larkAnswers(232034)

    await expect(getLarkGroup(ctx, 'oc_example')).rejects.toMatchObject({
      code: 'lark_app_not_enabled',
    })
  })

  it('answers null for a chat the bot cannot read', async () => {
    larkAnswers(232011)

    expect(await getLarkGroup(ctx, 'oc_example')).toBeNull()
  })
})

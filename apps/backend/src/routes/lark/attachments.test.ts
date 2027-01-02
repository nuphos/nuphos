import { afterEach, describe, expect, it } from 'bun:test'

import { INBOUND_FILE_FAILURE_NOTE } from '@/lib/agent/inbound-files'

import { ingestLarkAttachments } from './attachments'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

// An image sent to the bot, when Feishu refuses its download with `refusal`.
async function noteWhenRefused(refusal: { code: number; msg: string }) {
  globalThis.fetch = (async (input: unknown) =>
    String(input).includes('tenant_access_token')
      ? Response.json({ code: 0, tenant_access_token: 't', expire: 7200 })
      : Response.json(refusal, { status: 400 })) as unknown as typeof fetch

  const { note } = await ingestLarkAttachments({
    ctx: { appId: 'cli_inbound_test', appSecret: 's', domain: 'feishu' },
    message: {
      message_id: 'om_1',
      message_type: 'image',
      content: JSON.stringify({ image_key: 'img_v3_1' }),
    },
    teamId: 'team',
    userId: 'user',
    sessionId: 'session',
  })

  return note
}

describe('ingestLarkAttachments', () => {
  it('names the permission to add when the app may not download', async () => {
    const note = await noteWhenRefused({
      code: 99991672,
      msg: 'Access denied. One of the following scopes is required: [im:message, im:message:readonly, im:message.history:readonly]',
    })

    expect(note).toContain(INBOUND_FILE_FAILURE_NOTE)
    expect(note).toContain('im:message:readonly')
    expect(note).toContain('publishing a new version')
  })

  it('does not blame a permission for any other download failure', async () => {
    const note = await noteWhenRefused({ code: 234003, msg: 'File not in message.' })

    expect(note).toBe(INBOUND_FILE_FAILURE_NOTE)
  })
})

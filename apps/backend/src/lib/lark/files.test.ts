import { afterEach, describe, expect, it } from 'bun:test'

import { shareTransferGroupsToLarkChat } from './files'

import type { TransferGroupView } from '@/lib/file-transfer/service'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

// Feishu, answering every upload with `upload`. Returns the replies it was sent.
function larkAnswersUploads(upload: { code: number; msg: string }) {
  const replies: { msgType: string; text: string }[] = []

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)

    if (url.includes('tenant_access_token')) {
      return Response.json({ code: 0, tenant_access_token: 't', expire: 7200 })
    }
    if (url.startsWith('https://files.example.com/')) return new Response('bytes')
    if (url.endsWith('/im/v1/images') || url.endsWith('/im/v1/files')) {
      return Response.json(upload, { status: 400 })
    }
    const body = JSON.parse(init?.body as string) as { msg_type: string; content: string }

    replies.push({
      msgType: body.msg_type,
      text: (JSON.parse(body.content) as { text: string }).text,
    })

    return Response.json({ code: 0, data: { message_id: 'om_reply' } })
  }) as unknown as typeof fetch

  return replies
}

async function shareImageAndFile() {
  await shareTransferGroupsToLarkChat({
    ctx: { appId: 'cli_files_test', appSecret: 's', domain: 'feishu' },
    rootMessageId: 'om_root',
    replyInThread: false,
    groups: [
      {
        groupId: 'g',
        files: [
          { fileName: 'chart.png', contentType: 'image/png' },
          { fileName: 'report.pdf', contentType: 'application/pdf' },
        ].map((file) => ({
          ...file,
          size: 5,
          status: 'ready',
          downloadUrl: `https://files.example.com/${file.fileName}`,
        })),
      },
    ] as unknown as TransferGroupView[],
  })
}

describe('shareTransferGroupsToLarkChat', () => {
  it('names the permission to add when the app may not upload', async () => {
    const replies = larkAnswersUploads({
      code: 99991672,
      msg: 'Access denied. One of the following scopes is required: [im:resource, im:resource:upload]',
    })

    await shareImageAndFile()

    expect(replies).toHaveLength(1)
    expect(replies[0]?.text).toContain('chart.png, report.pdf')
    expect(replies[0]?.text).toContain('im:resource')
    expect(replies[0]?.text).toContain('publish a new version')
  })

  it('does not blame a permission for any other upload failure', async () => {
    const replies = larkAnswersUploads({ code: 234006, msg: 'The file size exceed the max value.' })

    await shareImageAndFile()

    expect(replies).toHaveLength(1)
    expect(replies[0]?.text).toContain('chart.png, report.pdf')
    expect(replies[0]?.text).not.toContain('im:resource')
  })
})

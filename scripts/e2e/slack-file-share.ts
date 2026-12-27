import { until } from './processes.ts'
import { pushed } from './media-viewer-scenarios.ts'
import { slackFileUrl, slackPosts, slackUploads } from './slack-stub.ts'

import type { Stack } from './stack.ts'

// #6993: a screenshot posted without words reaches the Bot as an upload, and a file Slack did
// not share with the app (no files:read, or refused) as a note saying so. #7855: a Slack
// Connect stub (file_access: check_file_info) reaches it as an upload through files.info.
export async function verifySlackFileShare(
  stack: Stack,
  channel: string,
  mongo: (stack: Stack, body: string, args: unknown) => unknown,
  message: (stack: Stack, user: string, text: string, extra: object) => Promise<string>,
  botPosts: () => number,
) {
  const send = (files: object[]) => message(stack, 'UNEW', '', { subtype: 'file_share', files })
  // The message as the Bot's chat stored it: its text and the names of its uploaded files.
  const stored = (ts: string) =>
    mongo(
      stack,
      `const post = await db.collection('agent_messages').findOne({ messageId: args.id })
      return post && {
        text: post.parts.filter((part) => part.type === 'text').map((part) => part.text).join(''),
        uploads: post.parts.filter((part) => part.type === 'transfer-upload')
          .flatMap((part) => part.files.map((file) => file.fileName)) }`,
      { id: `slack:${channel}:${ts}` },
    ) as { text: string; uploads: string[] } | null
  const before = botPosts()
  const shot = await send([
    {
      id: 'FE2ESHOT',
      name: 'screenshot.png',
      mimetype: 'image/png',
      url_private: slackFileUrl('TE2E-FE2ESHOT/screenshot.png'),
    },
  ])
  const connect = await send([
    {
      id: 'FE2ECONNECT',
      name: 'connect.png',
      mimetype: 'image/png',
      file_access: 'check_file_info',
    },
  ])
  const hidden = await send([
    { id: 'FE2EHIDDEN', name: 'hidden.png', mimetype: 'image/png', file_access: 'check_file_info' },
  ])

  await until('the file-only messages to reach the Bot', async () =>
    Boolean(stored(shot) && stored(connect) && stored(hidden)),
  )
  const withFile = stored(shot)!
  const fromConnect = stored(connect)!
  const unshared = stored(hidden)!

  if (withFile.uploads.join() !== 'screenshot.png' || withFile.text)
    throw new Error(`The screenshot-only message reached the Bot as ${JSON.stringify(withFile)}`)
  if (fromConnect.uploads.join() !== 'connect.png' || fromConnect.text)
    throw new Error(`The Slack Connect file reached the Bot as ${JSON.stringify(fromConnect)}`)
  if (unshared.uploads.length > 0 || !unshared.text.includes('Slack did not share 1 attached'))
    throw new Error(`The unshared file reached the Bot as ${JSON.stringify(unshared)}`)
  await until('the Bot to answer the file-only messages', async () => botPosts() > before)
  await verifySlackFilePost(stack, channel, message, botPosts)
}

// #7731: a Bot's channel_post with files sends them to the Slack channel as uploads in the thread
// of its message, and the chat's record keeps the post.
async function verifySlackFilePost(
  stack: Stack,
  channel: string,
  message: (stack: Stack, user: string, text: string, extra: object) => Promise<string>,
  botPosts: () => number,
) {
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
  const groupId = await pushed(stack, 'chart.svg', bytes, 'image/svg+xml')
  const before = botPosts()

  await message(
    stack,
    'UNEW',
    `Send the chart E2E_POST_FILE:${groupId} E2E_DELIVERY:slack-post-file`,
    {},
  )
  await until('the Bot to post the file', async () => slackUploads().length > 0)
  const [upload] = slackUploads()
  const posts = slackPosts()
  const index = posts.findIndex((post) =>
    post.text?.includes('POSTED E2E_DELIVERY:slack-post-file'),
  )

  if (
    upload?.fileName !== 'chart.svg' ||
    upload.bytes !== bytes.length ||
    upload.channel !== channel ||
    // The stub numbers a message's ts by its place among the posts.
    upload.threadTs !== `1900000000.${String(index + 1).padStart(6, '0')}`
  )
    throw new Error(`The file reached Slack as ${JSON.stringify({ upload, index })}`)
  await until('the Bot post to be recorded', async () => botPosts() > before)
}

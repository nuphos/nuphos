import { until } from './processes.ts'
import { slackFileUrl } from './slack-stub.ts'

import type { Stack } from './stack.ts'

// #6993: a screenshot posted without words reaches the Bot as an upload, and a file Slack did
// not share with the app (no files:read, or another organization's) as a note saying so.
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
  const hidden = await send([
    { id: 'FE2EHIDDEN', name: 'hidden.png', mimetype: 'image/png', file_access: 'check_file_info' },
  ])

  await until('the file-only messages to reach the Bot', async () =>
    Boolean(stored(shot) && stored(hidden)),
  )
  const withFile = stored(shot)!
  const unshared = stored(hidden)!

  if (withFile.uploads.join() !== 'screenshot.png' || withFile.text)
    throw new Error(`The screenshot-only message reached the Bot as ${JSON.stringify(withFile)}`)
  if (unshared.uploads.length > 0 || !unshared.text.includes('Slack did not share 1 attached'))
    throw new Error(`The unshared file reached the Bot as ${JSON.stringify(unshared)}`)
  await until('the Bot to answer the file-only messages', async () => botPosts() > before)
}

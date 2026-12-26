// Slack as the backend sees it: a Web API that knows only the users a scenario adds, and the
// secrets that sign its events. Nothing here reaches Slack.
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

import type { Stack } from './stack.ts'

// Made per run, as only this process signs events for the backend it starts.
const SIGNING_SECRET = randomBytes(32).toString('hex')

export const E2E_JWT_SECRET = 'local-e2e-jwt-secret-not-a-production-credential'
/** Hex, so the backend reads it as the 32-byte key it seals Slack tokens with. */
const SLACK_TOKEN_KEY = '6c6f63616c2d6532652d736c61636b2d6b65792d6e6f742d666f722d70726f64'

type SlackUser = { team_id: string; email: string; name: string }

const slackUsers = new Map<string, SlackUser>()

/** Who users.info reports for this Slack user id: their home workspace, email and name. */
export function addSlackUser(id: string, user: SlackUser) {
  slackUsers.set(id, user)
}
const posts: Record<string, string>[] = []

/** What the backend posted with chat.postMessage, oldest first. */
export const slackPosts = () => [...posts]

function postMessage(params: Record<string, string>) {
  posts.push(params)

  return {
    ok: true,
    channel: params.channel,
    ts: `1900000000.${String(posts.length).padStart(6, '0')}`,
  }
}

function usersInfo(id: string) {
  const user = slackUsers.get(id)

  if (!user) return { ok: false, error: 'user_not_found' }
  const profile = { email: user.email, real_name: user.name }

  return { ok: true, user: { id, team_id: user.team_id, real_name: user.name, profile } }
}

// A 1×1 PNG, the screenshot a channel message carries; Slack serves it only with the bot token.
export const SLACK_SCREENSHOT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
let origin = ''

/** A url_private the stub serves SLACK_SCREENSHOT at. */
export const slackFileUrl = (name: string) => `${origin}/files-pri/${name}`

type SlackUpload = {
  fileId: string
  fileName: string
  bytes: number
  channel?: string
  threadTs?: string
}
const uploads: SlackUpload[] = []

/** What the backend uploaded with files.getUploadURLExternal and completed into a channel, oldest first. */
export const slackUploads = () => uploads.filter((upload) => upload.channel)

const METHODS: Record<string, (params: Record<string, string>) => object> = {
  'users.info': (params) => usersInfo(params.user ?? ''),
  'chat.postMessage': postMessage,
  'files.getUploadURLExternal': (params) => {
    const fileId = `FUP${String(uploads.length + 1)}`

    uploads.push({ fileId, fileName: params.filename ?? '', bytes: 0 })

    return { ok: true, file_id: fileId, upload_url: `${origin}/upload/${fileId}` }
  },
  'files.completeUploadExternal': (params) => {
    for (const { id } of (params as { files?: { id: string }[] }).files ?? []) {
      const upload = uploads.find((candidate) => candidate.fileId === id)

      if (upload) Object.assign(upload, { channel: params.channel_id, threadTs: params.thread_ts })
    }

    return { ok: true }
  },
  // A Slack Connect file the app may read; Slack refuses any other.
  'files.info': (params) =>
    params.file === 'FE2ECONNECT'
      ? { ok: true, file: { url_private: slackFileUrl('TE2E-FE2ECONNECT/connect.png') } }
      : { ok: false, error: 'access_denied' },
  // The connected channel, as the settings describe it.
  'conversations.info': (params) => ({
    ok: true,
    channel: { id: params.channel, name: 'e2e-deploys', is_member: true, is_private: false },
  }),
}

/** Starts it on a free port; the backend's environment to reach it. */
export async function startSlackStub(): Promise<Record<string, string>> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://slack')

    if (url.pathname.startsWith('/files-pri/')) {
      const signed = request.headers.authorization?.startsWith('Bearer xoxb-') === true

      response.writeHead(signed ? 200 : 302, signed ? { 'content-type': 'image/png' } : {})
      response.end(signed ? SLACK_SCREENSHOT : undefined)

      return
    }
    const method = url.pathname.split('/').at(-1) ?? ''
    const chunks: Buffer[] = []

    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      // The bytes of an upload the backend was granted a URL for.
      if (url.pathname.startsWith('/upload/')) {
        const upload = uploads.find((candidate) => candidate.fileId === method)

        if (upload) upload.bytes = Buffer.concat(chunks).length
        response.writeHead(200)
        response.end('OK')

        return
      }
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString()) as object) : {}
      const params = { ...Object.fromEntries(url.searchParams), ...body } as Record<string, string>

      const answer =
        CHANNEL_METHODS[method]?.(params) ?? (METHODS[method] ?? (() => ({ ok: true })))(params)

      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(answer))
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  server.unref()
  origin = `http://127.0.0.1:${String(port)}`

  return {
    SLACK_API_BASE_URL: `${origin}/api`,
    SLACK_SIGNING_SECRET: SIGNING_SECRET,
    SLACK_TOKEN_ENCRYPTION_KEY: SLACK_TOKEN_KEY,
  }
}

type SlackMessage = {
  ts: string
  text: string
  user?: string
  thread_ts?: string
  files?: { id: string; name: string; mimetype: string; url_private: string }[]
}
type SlackPerson = { id: string; name: string; real_name: string }
type SlackChannel = {
  name: string
  private?: boolean
  joined: boolean
  messages: SlackMessage[]
  members?: SlackPerson[]
}

const slackChannels = new Map<string, SlackChannel>()

/** A channel conversations.* knows, with its messages oldest first (a thread reply has thread_ts)
 *  and its members, whom users.list names. */
export function addSlackChannel(id: string, channel: SlackChannel) {
  slackChannels.set(id, channel)
}

// Answer only for a channel a scenario added; any other falls through to METHODS.
const CHANNEL_METHODS: Record<string, (params: Record<string, string>) => object | undefined> = {
  'conversations.info': (params) => {
    const channel = slackChannels.get(params.channel ?? '')

    return (
      channel && {
        ok: true,
        channel: {
          id: params.channel,
          name: channel.name,
          is_private: channel.private === true,
          is_member: channel.joined,
        },
      }
    )
  },
  'conversations.history': (params) => {
    const channel = slackChannels.get(params.channel ?? '')
    const roots = channel?.messages.filter(
      (message) => (message.thread_ts ?? message.ts) === message.ts,
    )

    return channel && { ok: true, messages: roots?.toReversed(), has_more: false }
  },
  'conversations.replies': (params) => {
    const channel = slackChannels.get(params.channel ?? '')
    const thread = channel?.messages.filter(
      (message) => (message.thread_ts ?? message.ts) === params.ts,
    )

    return channel && { ok: true, messages: thread, has_more: false }
  },
  'conversations.members': (params) => {
    const channel = slackChannels.get(params.channel ?? '')

    return channel && { ok: true, members: channel.members?.map((person) => person.id) ?? [] }
  },
  'users.list': () => {
    const people = [...slackChannels.values()].flatMap((channel) => channel.members ?? [])

    return people.length > 0 ? { ok: true, members: people } : undefined
  },
}

/** A bot token sealed the way the backend stores it, under the stub's key. */
export function sealSlackToken(token: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(SLACK_TOKEN_KEY, 'hex'), iv)
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])

  return {
    v: 1,
    alg: 'A256GCM',
    keyId: 'default',
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

/** Delivers one Events API callback to the backend, signed as Slack signs it. */
export async function sendSlackEvent(stack: Stack, envelope: object): Promise<void> {
  const body = JSON.stringify(envelope)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signed = ['v0', timestamp, body].join(':')
  const signature = `v0=${createHmac('sha256', SIGNING_SECRET).update(signed).digest('hex')}`
  const response = await fetch(`${stack.apiUrl}/slack/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-Slack-Request-Timestamp': timestamp,
      'X-Slack-Signature': signature,
    },
    body,
  })

  if (!response.ok) throw new Error(`Slack event answered ${String(response.status)}`)
}

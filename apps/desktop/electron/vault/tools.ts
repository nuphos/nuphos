// The Nuphos tools of an end-to-end encrypted team's agent session (nuphos/nuphos#7259). The
// agent calls them over HTTP, not through its turn's socket, so its turn points them at a
// loopback endpoint here. It forwards every request as it came, except that the text a messaging
// tool carries is sealed for the conversation that stores it, and a chat's posts in an answer are
// opened. A messaging call it cannot seal is answered here and never sent, so its text does not
// leave unsealed whatever the backend checks.

import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'

import { openPost, openRuns, sealField } from './envelope.ts'
import { parse, record } from './turn-frames.ts'

import type { Fields } from './turn-frames.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A turn's place and keys, with the conversation above it when the session is a Task's. */
export type Sealing = {
  teamId: string
  version: number
  key: Buffer
  keys: Map<number, Buffer>
  parentId?: unknown
}
type Tool = { field: string; at: (args: Fields, turn: Sealing) => unknown; unsealed?: string }

/** Each messaging tool's text, the conversation it is stored in, and what it cannot carry. */
const TEXT = new Map<string, Tool>([
  ['send_message_to_thread', { field: 'prompt', at: (args) => args.threadId }],
  ['channel_post', { field: 'text', at: (args) => args.channelId }],
  // Nothing seals `data`, which is stored and sent to webhooks.
  ['report_task', { field: 'summary', at: (_, turn) => turn.parentId, unsealed: 'data' }],
])
const SERVERS = 'dev.openab/mcpServers'
const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'])

/** A JSON-RPC error answered here, in place of a call that would leave unsealed. */
const refused = (id: unknown, message: string) => ({
  refusal: JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code: -32602, message } }),
})

/** A tool call's body with its messaging text sealed, anything else as it came, or a refusal. */
function sealed(body: string, turn: Sealing): { body: string } | { refusal: string } {
  const call = parse(body)

  // The backend reads some bodies JSON.parse does not, such as one with a byte order mark.
  if (!call || Array.isArray(call))
    return refused(null, 'Send one JSON-RPC call at a time in an encrypted team.')
  const params = record(call.params)
  const args = record(params?.arguments)
  const tool = TEXT.get(String(params?.name))

  if (call.method !== 'tools/call' || !tool || !args) return { body }
  const { field, at, unsealed } = tool
  const text = args[field]
  const recordId = at(args, turn)

  if (unsealed && args[unsealed] !== undefined)
    return refused(call.id, `\`${unsealed}\` cannot be sealed: leave it out in an encrypted team.`)
  if (text === undefined) return { body }
  if (typeof text !== 'string' || typeof recordId !== 'string')
    return refused(call.id, `\`${field}\` could not be sealed here, so nothing was sent.`)
  const place = { teamId: turn.teamId, kind: 'message' as const, recordId, field: 'text' }
  const value = sealField(turn.key, turn.version, place, text)

  const sent = { ...call, params: { ...params, arguments: { ...args, [field]: value } } }

  return { body: JSON.stringify(sent) }
}

/** A tool's JSON answer with the chat posts in it opened, for the chats they name. */
function openedPosts(answer: string, { keys, teamId }: Sealing): string {
  if (!answer.includes('sealed-for:')) return answer

  return JSON.stringify(
    JSON.parse(answer, (_, value: unknown) =>
      typeof value === 'string'
        ? openRuns(value, (run, chatId) => (chatId ? openPost(keys, teamId, chatId, run) : run))
        : value,
    ),
  )
}

async function read(request: IncomingMessage) {
  const chunks: Buffer[] = []

  for await (const chunk of request) chunks.push(chunk as Buffer)

  return Buffer.concat(chunks).toString('utf-8')
}

/** A loopback endpoint, listening from the first encrypted turn, for every session it routes. */
export function toolsEndpoint() {
  // An agent session's path stays put, so the agent is not respawned.
  const secret = randomBytes(32)
  const routes = new Map<string, { url: string; turn: Sealing }>()
  let port: Promise<number> | undefined

  async function forward(request: IncomingMessage, response: ServerResponse) {
    const route = routes.get(request.url ?? '')

    if (!route) return response.writeHead(404).end()
    const abort = new AbortController()

    response.on('close', () => abort.abort())
    try {
      const call = request.method === 'POST' ? sealed(await read(request), route.turn) : undefined

      if (call && 'refusal' in call)
        return response.writeHead(200, { 'content-type': 'application/json' }).end(call.refusal)
      const headers = Object.entries(request.headers).flatMap(([name, value]) =>
        HOP.has(name) || value === undefined ? [] : [[name, String(value)] as [string, string]],
      )
      const answer = await fetch(route.url, {
        method: request.method,
        headers,
        body: call?.body,
        signal: abort.signal,
      })
      // fetch has already decoded the body, so its length and encoding no longer hold.
      const kept = [...answer.headers].filter(
        ([name]) => !HOP.has(name) && name !== 'content-encoding',
      )

      response.writeHead(answer.status, Object.fromEntries(kept))
      if (!answer.body) return response.end()
      if (call && answer.headers.get('content-type')?.startsWith('application/json'))
        return response.end(openedPosts(await answer.text(), route.turn))
      Readable.fromWeb(answer.body as never)
        .on('error', () => response.destroy())
        .pipe(response)
    } catch (error) {
      if (!response.headersSent) response.writeHead(502)
      response.end(error instanceof Error ? error.message : String(error))
    }
  }

  function listen() {
    port ??= new Promise((resolve, reject) => {
      const server = createServer((request, response) => void forward(request, response))

      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.unref()
        resolve((server.address() as AddressInfo).port)
      })
    })

    return port
  }

  /** The turn's `_meta` with its nuphos-tools server at this endpoint, sealing for `turn`. */
  return async function routed(meta: Fields | undefined, sessionId: string, turn: Sealing) {
    const servers = meta?.[SERVERS]

    if (!Array.isArray(servers)) return meta
    const at = await listen()
    const path = `/${createHmac('sha256', secret).update(sessionId).digest('base64url')}`

    return {
      ...meta,
      [SERVERS]: servers.map((server: unknown) => {
        const { name, url } = record(server) ?? {}

        if (name !== 'nuphos-tools' || typeof url !== 'string') return server
        routes.set(path, { url, turn })

        return { ...record(server), url: `http://127.0.0.1:${String(at)}${path}` }
      }),
    }
  }
}

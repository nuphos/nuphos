// The Nuphos tools of an end-to-end encrypted team's agent session (nuphos/nuphos#7259). The
// agent calls them over HTTP, not through its turn's socket, so its turn points them at a
// loopback endpoint here. It forwards every request as it came, except that the text a messaging
// tool carries is sealed for the conversation that stores it. The backend refuses it unsealed.

import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'

import { sealField } from './envelope.ts'
import { parse, record } from './turn-frames.ts'

import type { Fields } from './turn-frames.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A turn's place and key, with the conversation above it when the session is a Task's. */
export type Sealing = { teamId: string; version: number; key: Buffer; parentId?: unknown }

/** Each messaging tool's text, and the conversation it is stored in. */
const TEXT = new Map<string, [field: string, at: (args: Fields, turn: Sealing) => unknown]>([
  ['send_message_to_thread', ['prompt', (args) => args.threadId]],
  ['channel_post', ['text', (args) => args.channelId]],
  ['report_task', ['summary', (_, turn) => turn.parentId]],
])
const SERVERS = 'dev.openab/mcpServers'
const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'])

/** A tool call's body with its messaging text sealed; anything else as it came. */
function sealed(body: string, turn: Sealing) {
  const call = parse(body)
  const params = record(call?.params)
  const args = record(params?.arguments)
  const tool = TEXT.get(String(params?.name))

  if (call?.method !== 'tools/call' || !tool || !args) return body
  const [field, at] = tool
  const text = args[field]
  const recordId = at(args, turn)

  if (typeof text !== 'string' || typeof recordId !== 'string') return body
  const place = { teamId: turn.teamId, kind: 'message' as const, recordId, field: 'text' }
  const value = sealField(turn.key, turn.version, place, text)

  return JSON.stringify({ ...call, params: { ...params, arguments: { ...args, [field]: value } } })
}

async function read(request: IncomingMessage) {
  const chunks: Buffer[] = []

  for await (const chunk of request) chunks.push(chunk as Buffer)

  return Buffer.concat(chunks).toString('utf-8')
}

/** A loopback endpoint, listening from the first encrypted turn, for every session it routes. */
export function toolsEndpoint() {
  // Agent session → the path of its route, which stays put so the agent is not respawned.
  const paths = new Map<string, string>()
  const routes = new Map<string, { url: string; turn: Sealing }>()
  let port: Promise<number> | undefined

  async function forward(request: IncomingMessage, response: ServerResponse) {
    const route = routes.get(request.url ?? '')

    if (!route) return response.writeHead(404).end()
    const abort = new AbortController()

    response.on('close', () => abort.abort())
    try {
      const body = request.method === 'POST' ? sealed(await read(request), route.turn) : undefined
      const headers = Object.entries(request.headers).flatMap(([name, value]) =>
        HOP.has(name) || value === undefined ? [] : [[name, String(value)] as [string, string]],
      )
      const answer = await fetch(route.url, {
        method: request.method,
        headers,
        body,
        signal: abort.signal,
      })
      // fetch has already decoded the body, so its length and encoding no longer hold.
      const kept = [...answer.headers].filter(
        ([name]) => !HOP.has(name) && name !== 'content-encoding',
      )

      response.writeHead(answer.status, Object.fromEntries(kept))
      if (!answer.body) return response.end()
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
    const path = paths.get(sessionId) ?? `/${randomBytes(32).toString('base64url')}`

    paths.set(sessionId, path)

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

// The Nuphos tools of an end-to-end encrypted team's agent session (nuphos/nuphos#7259). The
// agent calls them over HTTP, not through its turn's socket, so its turn points them at a
// loopback endpoint here. It forwards every request as it came, except that the text a messaging
// tool carries has its keys redacted and is sealed for the conversation that stores it, and a name
// a tool gives as names are. The posts of a chat the agent reads, what the desktop app answered a
// call with, and names are opened. A call it cannot seal is answered here and never sent.

import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'

import { redactTokenShapesSync } from '../../../backend/src/lib/secrets/scan-sync.ts'

import { ANSWERED, CARDS, cardSealed } from './card-seal.ts'
import {
  NAME,
  holdsName,
  newestVersion,
  openPost,
  openRuns,
  sealField,
  sealName,
} from './envelope.ts'
import { parse } from './turn-frames.ts'
import { at, eachText, record } from './turn-seal.ts'

import type { Fields } from './turn-seal.ts'
import type { Bound, Keys } from './turns.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** What a call's answer opens: the posts that name `chatId`, or the envelopes that name no place. */
type Opens = { recordId: string; chatId?: string }
type Tool = { field: string; at: (args: Fields, turn: Bound) => unknown; unsealed?: string }

const NAMING: Tool = { field: 'name', at: () => NAME }
/** Each tool's text or name, the conversation it is stored in, and what it cannot carry. */
const TEXT = new Map<string, Tool>([
  ['send_message_to_thread', { field: 'prompt', at: (args) => args.threadId }],
  // Nothing seals `decision`, the card a post carries.
  ['channel_post', { field: 'text', at: (args) => args.channelId, unsealed: 'decision' }],
  // Nothing seals `data`, which is stored and sent to webhooks.
  ['report_task', { field: 'summary', at: (_, turn) => turn.parentId, unsealed: 'data' }],
  ['update_self', NAMING],
  ['create_bot', NAMING],
  ['channel_create', NAMING],
  ['todos', { field: 'title', at: (_, turn) => turn.conversationId }],
])
/** Tools answered with text sealed for the turn's conversation: notes, answers, what the app ran. */
const OWN = new Set([
  'todos',
  'port_forward_start',
  'port_forward_stop',
  'port_forward_list',
  ...ANSWERED,
])
/** A computer's tools, and what they are told: the computer that runs one opens it (tool-streams.ts). */
const RUN = new Map([
  ['local_exec', ['command']],
  ['local_terminal', ['data', 'cwd']],
  ['local_browser', ['url', 'script']],
  ['local_cua', ['code', 'title', 'arguments']],
])
/** The Enter the backend ends a terminal's input with itself, sealed or not. */
const ENTER = /(?:[\r\n]|\\[rn])$/
const SERVERS = 'dev.openab/mcpServers'
const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'])

/** A JSON-RPC error answered here, in place of a call that would leave unsealed. */
const refused = (id: unknown, message: string) => ({
  refusal: JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code: -32602, message } }),
})

/** A call's arguments with what the computer that runs it opens sealed, exactly as given. */
function runSealed(args: Fields, told: string[], turn: Bound): Fields {
  const seal = (text: string, field: string) =>
    sealField(turn.key, turn.version, at(turn, field), text)
  let { data } = args

  while (typeof data === 'string' && ENTER.test(data)) data = data.replace(ENTER, '')

  return Object.fromEntries(
    Object.entries({ ...args, data }).map(([name, value]) => [
      name,
      told.includes(name) ? eachText(value, seal, name) : value,
    ]),
  )
}

/**
 * A tool call's body with its messaging text sealed, anything else as it came, or a refusal.
 * `opens` is what its answer holds sealed for the agent to read.
 */
function sealed(body: string, turn: Bound): { body: string; opens?: Opens } | { refusal: string } {
  const call = parse(body)

  // The backend reads some bodies JSON.parse does not, such as one with a byte order mark.
  if (!call || Array.isArray(call))
    return refused(null, 'Send one JSON-RPC call at a time in an encrypted team.')
  const params = record(call.params)
  const args = record(params?.arguments)
  const tool = TEXT.get(String(params?.name))

  if (params?.name === 'channel_read' && typeof args?.channelId === 'string')
    return { body, opens: { recordId: args.channelId, chatId: args.channelId } }
  const run = RUN.get(String(params?.name))
  const opens = run || OWN.has(String(params?.name)) ? { recordId: turn.conversationId } : undefined

  if (call.method !== 'tools/call' || !args) return { body, opens }
  const sent = (sealedArgs: Fields) => ({
    body: JSON.stringify({ ...call, params: { ...params, arguments: sealedArgs } }),
    opens,
  })

  if (run && args.fields !== undefined)
    return refused(call.id, '`fields` cannot be sealed: leave it out in an encrypted team.')
  if (run) return sent(runSealed(args, run, turn))
  if (CARDS.has(String(params?.name))) return sent(cardSealed(args, turn))
  if (!tool) return { body, opens }
  const { field, at, unsealed } = tool
  const text = args[field]
  const recordId = at(args, turn)

  if (unsealed && args[unsealed] !== undefined)
    return refused(call.id, `\`${unsealed}\` cannot be sealed: leave it out in an encrypted team.`)
  // The backend refuses a blank one, which it could not tell once sealed.
  if (text === undefined || (typeof text === 'string' && !text.trim())) return { body, opens }
  if (typeof text !== 'string' || typeof recordId !== 'string')
    return refused(call.id, `\`${field}\` could not be sealed here, so nothing was sent.`)
  const { teamId, version, key } = turn
  const said = redactTokenShapesSync(text)
  const value =
    recordId === NAME
      ? sealName(key, version, teamId, said.trim())
      : sealField(key, version, { teamId, kind: 'message', recordId, field: 'text' }, said)

  return sent({ ...args, [field]: value })
}

/**
 * A tool's answer with its names and what it `opens` opened; an envelope for any other place stays
 * as it is. The answer carries its page twice, as JSON text and as the object itself. One sealed
 * with a newer key than the turn began with has `load` look again.
 */
async function openedAnswer(
  answer: string,
  opens: Opens | undefined,
  { keys: began, teamId }: Bound,
  load: Keys,
) {
  if (!opens && !holdsName(answer)) return answer
  const version = newestVersion(answer)
  const keys =
    !version || began.has(version) ? began : await load(teamId, version).catch(() => began)
  const message = JSON.parse(answer) as Fields
  const result = record(message.result)

  if (!result) return answer
  const open = (json: string) =>
    openRuns(json, (run, named) => {
      if (named === NAME) return openPost(keys, teamId, NAME, run)
      if (!opens || named !== opens.chatId) return named ? `sealed-for:${named}:${run}` : run
      const text = openPost(keys, teamId, opens.recordId, run)

      // openRuns escapes only a post that names its chat. One that is all of a text is in no JSON.
      return named || run === json ? text : JSON.stringify(text).slice(1, -1)
    })
  const block = (value: unknown) => {
    const { text, data } = record(value) ?? {}

    return {
      ...record(value),
      ...(typeof text === 'string' && { text: open(text) }),
      ...(typeof data === 'string' && { data: open(data) }),
    }
  }

  return JSON.stringify({
    ...message,
    result: {
      ...result,
      ...(Array.isArray(result.content) && { content: result.content.map(block) }),
      ...(result.structuredContent !== undefined && {
        structuredContent: JSON.parse(open(JSON.stringify(result.structuredContent))) as unknown,
      }),
    },
  })
}

/** An answer's text. The spaces that keep a waiting call alive are passed on as they come. */
async function textOf(answer: Response, alive: () => void) {
  const decoder = new TextDecoder()
  let text = ''

  for await (const chunk of answer.body ?? []) {
    text += decoder.decode(chunk, { stream: true })
    if (!text.trim()) alive()
  }

  return text + decoder.decode()
}

async function read(request: IncomingMessage) {
  const chunks: Buffer[] = []

  for await (const chunk of request) chunks.push(chunk as Buffer)

  return Buffer.concat(chunks).toString('utf-8')
}

/** A loopback endpoint, listening from the first encrypted turn, for every session it routes. */
export function toolsEndpoint(keys: Keys) {
  // An agent session's path stays put, so the agent is not respawned.
  const secret = randomBytes(32)
  const routes = new Map<string, { url: string; turn: Bound }>()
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

      const out = () =>
        response.headersSent
          ? response
          : response.writeHead(answer.status, Object.fromEntries(kept))

      if (call && answer.headers.get('content-type')?.startsWith('application/json')) {
        const text = await textOf(answer, () => out().write(' '))
        const page = await openedAnswer(text, call.opens, route.turn, keys)

        return out().end(page)
      }
      if (!answer.body) return out().end()
      out()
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
  return async function routed(meta: Fields | undefined, sessionId: string, turn: Bound) {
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

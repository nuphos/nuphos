import { pinnedFetch } from '@/lib/net/safe-outbound'

import { declarationBytes } from './declaration-budget'

import type { McpToolDeclaration } from './declaration-budget'

export type McpHttpResponse = {
  status: number
  contentType: string
  text: string
  sessionId?: string
}

export type McpPost = (
  url: string,
  headers: Record<string, string>,
  body: unknown,
) => Promise<McpHttpResponse>

const PROTOCOL = '2025-03-26'
const MAX_DECLARATION_RESPONSE_BYTES = 512 * 1024
const TOO_LARGE = 'the response was larger than 512 KiB'
const MAX_TOOL_LIST_PAGES = 20
const ENDLESS = 'its tools/list pages did not end'

/** A failed tool list. `message` says only what went wrong, never a header or body. */
export class McpListError extends Error {
  constructor(
    message: string,
    /** The HTTP status, when the server refused the request with one. */
    readonly status?: number,
  ) {
    super(message)
  }
}

function statusReason(status: number): string {
  if (status === 405) {
    return (
      'the server answered HTTP 405 to POST, as a legacy HTTP+SSE endpoint does. Only ' +
      'Streamable HTTP is supported: use its Streamable HTTP endpoint (often /mcp) instead'
    )
  }
  if (status >= 300 && status < 400) {
    return `the server redirected (HTTP ${String(status)}), which is not followed`
  }

  return `the server answered HTTP ${String(status)}`
}

/** An aborted request wraps the timeout as its cause. */
export function isMcpTimeout(err: unknown): boolean {
  const { name, cause } = (err ?? {}) as { name?: unknown; cause?: { name?: unknown } }

  return name === 'TimeoutError' || cause?.name === 'TimeoutError'
}

/** Why a tool list could not be read, safe to show and log. */
export function mcpListFailure(err: unknown): string {
  if (err instanceof McpListError) return err.message
  if (isMcpTimeout(err)) return 'the server did not answer within 8 seconds'
  const { code } = (err ?? {}) as { code?: unknown }

  return typeof code === 'string' && /^[A-Z_]+$/.test(code)
    ? `the connection failed (${code})`
    : 'the connection failed'
}

function messageIdOf(message: unknown): unknown {
  return message && typeof message === 'object' ? (message as { id?: unknown }).id : undefined
}

/** One JSON-RPC message from a streamable-HTTP or SSE response body. */
export function mcpMessageFromHttp(
  contentType: string,
  text: string,
  expectedId?: number | string,
): unknown {
  const body = text.trim()

  if (!body) return undefined
  if (contentType.toLowerCase().includes('text/event-stream')) {
    const messages = body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0 && line !== '[DONE]')
      .map((payload) => JSON.parse(payload) as unknown)

    if (expectedId !== undefined) {
      return messages.find((message) => messageIdOf(message) === expectedId)
    }

    return (
      messages.findLast(
        (message) =>
          Boolean(message && typeof message === 'object') &&
          ('result' in (message as object) || 'error' in (message as object)),
      ) ?? messages.at(-1)
    )
  }

  return JSON.parse(body) as unknown
}

function resultOf(message: unknown): Record<string, unknown> | undefined {
  if (!message || typeof message !== 'object') return undefined
  const result = (message as { result?: unknown }).result

  return result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined
}

export function instructionsOf(message: unknown): string {
  const instructions = resultOf(message)?.instructions

  return typeof instructions === 'string' ? instructions : ''
}

export function toolsOf(message: unknown): McpToolDeclaration[] {
  const tools = resultOf(message)?.tools

  if (!Array.isArray(tools)) return []

  return tools.flatMap((tool) => {
    if (!tool || typeof tool !== 'object') return []
    const record = tool as Record<string, unknown>

    if (typeof record.name !== 'string' || !record.name) return []

    return [
      {
        name: record.name,
        ...(typeof record.description === 'string' ? { description: record.description } : {}),
        ...(record.inputSchema !== undefined ? { inputSchema: record.inputSchema } : {}),
      },
    ]
  })
}

function nextCursorOf(message: unknown): string | undefined {
  const cursor = resultOf(message)?.nextCursor

  return typeof cursor === 'string' && cursor.length > 0 ? cursor : undefined
}

function readMessage(response: McpHttpResponse, expectedId?: number | string): unknown {
  if (response.status < 200 || response.status >= 300) {
    throw new McpListError(statusReason(response.status), response.status)
  }
  let message: unknown

  try {
    message = mcpMessageFromHttp(response.contentType, response.text, expectedId)
  } catch {
    throw new McpListError('the response was not valid JSON')
  }
  if (!message || typeof message !== 'object') {
    throw new McpListError('the response had no JSON-RPC message')
  }
  if (expectedId !== undefined && messageIdOf(message) !== expectedId) {
    throw new McpListError('the response had no JSON-RPC message')
  }
  const error = (message as { error?: unknown }).error

  if (error) {
    const code = (error as { code?: unknown }).code

    throw new McpListError(
      typeof code === 'number'
        ? `the server returned JSON-RPC error ${String(code)}`
        : 'the server returned a JSON-RPC error',
    )
  }

  return message
}

async function readBoundedText(response: Response, limit: number): Promise<string> {
  const contentLength = Number(response.headers.get('content-length') ?? '')

  if (Number.isFinite(contentLength) && contentLength > limit) {
    throw new McpListError(TOO_LARGE)
  }
  if (!response.body) {
    const text = await response.text()

    if (Buffer.byteLength(text) > limit) throw new McpListError(TOO_LARGE)

    return text
  }
  const stream: ReadableStream<Uint8Array> = response.body
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  while (true) {
    const { done, value } = await reader.read()

    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => false)
      throw new McpListError(TOO_LARGE)
    }
    chunks.push(value)
  }

  return Buffer.concat(chunks).toString('utf8')
}

/** Posts one message. `deadline` ends a request in flight and refuses any later one. */
export async function pinnedPost(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  deadline?: AbortSignal,
): Promise<McpHttpResponse> {
  deadline?.throwIfAborted()
  const signal = AbortSignal.any([AbortSignal.timeout(8_000), ...(deadline ? [deadline] : [])])
  const response = await pinnedFetch(url, {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  })

  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    // A body cut off by the limit fails as a stream error that does not say it timed out.
    text: await readBoundedText(response, MAX_DECLARATION_RESPONSE_BYTES).catch((err: unknown) => {
      signal.throwIfAborted()
      throw err
    }),
    sessionId: response.headers.get('mcp-session-id') ?? undefined,
  }
}

/**
 * `initialize` plus `tools/list` for one remote server. Failures name no header
 * and no response body: both can echo a credential. See `mcpListFailure`.
 */
export async function listRemoteMcpDeclaration(
  url: string,
  headers: { name: string; value: string }[],
  post: McpPost = pinnedPost,
  maxBytes?: number,
): Promise<{ tools: McpToolDeclaration[]; instructions: string }> {
  const base = Object.fromEntries(headers.map((header) => [header.name, header.value]))
  const opened = await post(url, base, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'nuphos', version: '0' },
    },
  })
  const init = readMessage(opened, 1)
  const instructions = instructionsOf(init)
  const follow = opened.sessionId ? { ...base, 'mcp-session-id': opened.sessionId } : base

  await post(url, follow, { jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => null)

  const tools: McpToolDeclaration[] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined

  for (let page = 0; page < MAX_TOOL_LIST_PAGES; page++) {
    const id = page + 2
    const listed = readMessage(
      await post(url, follow, {
        jsonrpc: '2.0',
        id,
        method: 'tools/list',
        ...(cursor ? { params: { cursor } } : {}),
      }),
      id,
    )

    tools.push(...toolsOf(listed))
    if (maxBytes !== undefined && declarationBytes(tools, instructions) > maxBytes) {
      return { tools, instructions }
    }
    const nextCursor = nextCursorOf(listed)

    if (!nextCursor) return { tools, instructions }
    if (seenCursors.has(nextCursor)) throw new McpListError(ENDLESS)
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  throw new McpListError(ENDLESS)
}

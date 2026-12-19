import { mcpMessageFromHttp, readBoundedText } from '@/lib/mcp/remote-declaration'

type RecordValue = Record<string, unknown>

function record(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined
}

// The grant belongs to the hosted MCP server. Never replay it against another
// resource or follow a redirect. Provider responses may contain credentials.
export async function currentPlaudAccount(url: string, accessToken: string): Promise<RecordValue> {
  const signal = AbortSignal.timeout(30_000)
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  }

  async function rpc(method: string, id?: number, params?: RecordValue): Promise<RecordValue> {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal,
      redirect: 'error',
      body: JSON.stringify({ jsonrpc: '2.0', method, id, params }),
    })

    if (!res.ok) {
      await res.body?.cancel()
      throw new PlaudMcpError(res.status)
    }
    if (id === undefined) {
      await res.body?.cancel()

      return {}
    }
    const session = res.headers.get('mcp-session-id')

    if (method === 'initialize' && session) headers['Mcp-Session-Id'] = session
    const msg = record(
      mcpMessageFromHttp(
        res.headers.get('content-type') ?? '',
        await readBoundedText(res, 512 * 1024),
        id,
      ),
    )
    const result = record(msg?.result)

    if (!msg || msg.jsonrpc !== '2.0' || msg.id !== id || msg.error || !result || result.isError)
      throw new PlaudMcpError()

    return result
  }

  const init = await rpc('initialize', 1, {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'nuphos', version: '1' },
  })
  const version = init.protocolVersion

  if (typeof version !== 'string' || !['2025-03-26', '2025-06-18', '2025-11-25'].includes(version))
    throw new PlaudMcpError()
  headers['MCP-Protocol-Version'] = version
  await rpc('notifications/initialized')
  const result = await rpc('tools/call', 2, { name: 'get_current_user', arguments: {} })
  const blocks = result.content
  let account = record(result.structuredContent)

  if (!account && Array.isArray(blocks) && blocks.length === 1) {
    const block = record(blocks[0])

    if (block?.type === 'text' && typeof block.text === 'string')
      account = record(JSON.parse(block.text))
  }
  if (!account) throw new PlaudMcpError()

  return record(account.data) ?? account
}

export class PlaudMcpError extends Error {
  constructor(public status?: number) {
    super('Plaud MCP account lookup failed')
  }
}

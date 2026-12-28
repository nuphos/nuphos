// Stdio MCP server that forwards each JSON-RPC message to one Nuphos MCP
// endpoint (Streamable HTTP, JSON-response mode) and authorizes every request
// with the conversation token OpenAB keeps current in OPENAB_CREDENTIALS_DIR.
import { readFileSync, realpathSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

// A missing file means OpenAB revoked the credential: send no authorization.
export function currentAuthorization(env) {
  try {
    const token = readFileSync(join(env.OPENAB_CREDENTIALS_DIR, 'NUPHOS_TOKEN'), 'utf8').trim()
    return token ? `Bearer ${token}` : undefined
  } catch {
    return undefined
  }
}

// Calls can be far apart, by when the backend or a proxy may have closed an idle connection,
// and a call sent on it fails. So no connection is kept; the rest of the default agent's
// options, the proxy among them, stay.
const oneShot = (transport) =>
  new transport.Agent({ ...transport.globalAgent.options, keepAlive: false })
const agents = { 'http:': oneShot(http), 'https:': oneShot(https) }

// Decision waits can hold a tool call open for many minutes, so no timeouts.
export function postJson(url, headers, body, agent = agents[url.protocol]) {
  const transport = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: 'POST',
        agent,
        headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          }),
        )
        response.on('error', reject)
      },
    )
    request.on('error', reject)
    request.end(body)
  })
}

// The proxy in the system settings can carry the app's own connection and still fail here, where
// the direct one works. So a session's opening requests, which are safe to send twice, are tried
// directly when the proxy fails them, and the bridge stays on the connection that answered. A
// tool call is never sent again: the backend may have run it.
export function postAroundProxy() {
  const direct = { 'http:': new http.Agent(), 'https:': new https.Agent() }
  let agent
  return async (url, headers, body) => {
    try {
      return await postJson(url, headers, body, agent)
    } catch (error) {
      if (agent || !['initialize', 'tools/list'].includes(JSON.parse(body).method)) throw error
      const response = await postJson(url, headers, body, direct[url.protocol]).catch(() => {
        throw error
      })
      agent = direct[url.protocol]
      return response
    }
  }
}

// The error's code, then the step and address Node names for it ("connect 127.0.0.1:8080",
// "read"), so a refused or reset request says whether it reached the backend, a proxy or
// neither. A host with several addresses fails with an AggregateError holding one per address.
function requestFailure(error) {
  const where = (Array.isArray(error?.errors) ? error.errors : [error]).flatMap((cause) => {
    const host = cause?.address ?? cause?.hostname
    const target =
      host && cause.port ? `${host.includes(':') ? `[${host}]` : host}:${String(cause.port)}` : host
    const step = [cause?.syscall, target].filter(Boolean).join(' ')
    return step ? [step] : []
  })
  const code = error?.code ?? error?.message ?? 'network error'
  return where.length ? `${code} (${[...new Set(where)].join(', ')})` : code
}

function requestIds(message) {
  return (Array.isArray(message) ? message : [message])
    .filter((entry) => entry && typeof entry.method === 'string' && entry.id != null)
    .map((entry) => entry.id)
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export async function relay(line, { url, env, post = postJson, write }) {
  const message = parseJson(line)
  if (message === undefined) {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  const fail = (text) => {
    for (const id of requestIds(message))
      write({ jsonrpc: '2.0', id, error: { code: -32000, message: text } })
  }
  const authorization = currentAuthorization(env)
  let response
  try {
    response = await post(
      url,
      {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(authorization ? { authorization } : {}),
      },
      JSON.stringify(message),
    )
  } catch (error) {
    fail(`Nuphos MCP request failed: ${requestFailure(error)}`)
    return
  }
  const text = response.text.trim()
  const body = text ? parseJson(text) : undefined
  if (body && (Array.isArray(body) || body.jsonrpc === '2.0')) {
    write(body)
    return
  }
  fail(`Nuphos MCP HTTP ${String(response.status)}${text ? `: ${text.slice(0, 500)}` : ''}`)
}

// Each request's lifecycle on stderr, structure only (#4521): a call that starts and never
// ends, or ends without an answer to its id, is visible without the call's content.
export async function tracedRelay(line, { post = postJson, write, log, ...options }) {
  const message = parseJson(line)
  const ids = message === undefined ? [] : requestIds(message)
  const method = Array.isArray(message) ? 'batch' : message?.method
  const started = Date.now()
  let status
  let bytes
  let outcome = 'no answer'
  if (ids.length) log({ event: 'start', ids, method })
  await relay(line, {
    ...options,
    post: async (...args) => {
      const response = await post(...args)
      status = response.status
      bytes = Buffer.byteLength(response.text)
      return response
    },
    write: (answer) => {
      outcome = answer.error ? 'error' : 'answered'
      write(answer)
    },
  })
  if (!ids.length) return
  log({ event: 'end', ids, method, status, bytes, ms: Date.now() - started, outcome })
}

// Node resolves symlinks in the module's own path but not in argv[1], so compare real paths:
// a bridge started through a symlink (Android's /data/user/0, a linked app folder) must not exit.
function isMain() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) {
  const url = new URL(process.argv[2])
  const post = process.env.NUPHOS_PROXY_OPTIONAL ? postAroundProxy() : postJson
  const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
  const log = (entry) => process.stderr.write(`mcp-http-bridge: ${JSON.stringify(entry)}\n`)
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (line.trim()) void tracedRelay(line, { url, env: process.env, post, write, log })
  })
}

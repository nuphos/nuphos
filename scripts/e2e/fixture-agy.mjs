#!/usr/bin/env node
// The `agy` the Antigravity provider scenario puts on its computer, signed in with Google. As
// `agy acp` does, it asks the Gemini API only when its settings.json switches to it and the key
// is in its environment, at GOOGLE_GEMINI_BASE_URL with the key in `x-goog-api-key`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)

if (args.includes('--version')) console.log('1.5.28')
else if (args[0] !== 'acp') process.exit(args[0] === 'models' ? 0 : 1)
else {
  const dir = args[args.indexOf('--gemini-dir') + 1]
  const send = (message) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

  const reply = async () => {
    const settings = JSON.parse(readFileSync(join(dir, 'antigravity-cli', 'settings.json'), 'utf8'))
    const key = process.env.GEMINI_API_KEY

    if (settings.modelProvider !== 'gemini' || !key) throw new Error('Not on the Gemini API')
    const base = process.env.GOOGLE_GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com'
    const response = await fetch(
      `${base.replace(/\/$/u, '')}/v1beta/models/gemini-e2e:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Say hello' }] }] }),
      },
    )
    const body = await response.text()

    if (!response.ok) throw new Error(`The Gemini API answered ${String(response.status)}`)

    return body
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .flatMap((line) => JSON.parse(line.slice(6)).candidates[0].content.parts)
      .map((part) => part.text)
      .join('')
  }

  const answer = async ({ method, params }) => {
    if (method === 'initialize')
      return {
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: 'agy' },
        authMethods: [],
      }
    if (method === 'session/new') return { sessionId: crypto.randomUUID() }
    if (method !== 'session/prompt') return {}
    const text = await reply()

    send({
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      },
    })

    return { stopReason: 'end_turn' }
  }

  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line)

    if (request.id === undefined || request.method === undefined) continue
    answer(request).then(
      (result) => send({ id: request.id, result }),
      (error) => send({ id: request.id, error: { code: -32603, message: error.message } }),
    )
  }
}

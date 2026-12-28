// Temporary evidence only: a stand-in for the model API that notes when each turn reaches it.
import http from 'node:http'
import { appendFileSync } from 'node:fs'
const [, , port, out] = process.argv
const text = (c) => (typeof c === 'string' ? c : (c ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'))
http.createServer((req, res) => {
  let b = ''
  req.on('data', (d) => (b += d))
  req.on('end', () => {
    let q = {}
    try { q = JSON.parse(b) } catch {}
    if (req.url === '/refresh') {
      appendFileSync(out + '.refresh', b + '\n')
      return res.end()
    }
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      const count = req.url.includes('count_tokens')
      res.writeHead(count ? 200 : 404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify(count ? { input_tokens: 10 } : { type: 'error', error: { type: 'not_found_error', message: 'stub' } }))
    }
    const last = (q.messages ?? []).filter((m) => m.role === 'user' && /E2E_TURN:\w+/.test(text(m.content))).at(-1)
    if (last && q.tools?.length) {
      const said = text(last.content)
      appendFileSync(out, JSON.stringify({ at: Date.now(), turn: [...said.matchAll(/E2E_TURN:(\w+)/g)].at(-1)[1], list: said.includes('- quarterly-report: ') }) + '\n')
    }
    const base = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: q.model ?? 'stub', usage: { input_tokens: 10, output_tokens: 10 } }
    const block = { type: 'text', text: 'Reply from the stand-in model.' }
    if (!q.stream) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ ...base, content: [block], stop_reason: 'end_turn', stop_sequence: null }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const ev = (type, x) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...x })}\n\n`)
    ev('message_start', { message: { ...base, content: [], stop_reason: null, stop_sequence: null } })
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: block.text } })
    ev('content_block_stop', { index: 0 })
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } })
    ev('message_stop', {})
    res.end()
  })
}).listen(Number(port), '127.0.0.1')

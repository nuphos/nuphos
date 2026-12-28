import { createServer } from 'node:http'
for (const how of ['res.destroy', 'socket.destroy']) {
  const s = createServer((q, r) => { setTimeout(() => how === 'res.destroy' ? r.destroy() : q.socket.destroy(), 200) })
  await new Promise<void>((k) => s.listen(0, '127.0.0.1', () => k()))
  const u = `http://127.0.0.1:${(s.address() as any).port}`
  try { const r = await fetch(u); console.log(how, 'client got', r.status, JSON.stringify(await r.text())) } catch (e: any) { console.log(how, 'client error', e.code ?? e.message) }
  s.closeAllConnections(); s.close()
}
process.exit(0)

// Temporary evidence only: passes connections to storage, or accepts them and never answers.
import { connect, createServer } from 'node:net'

export const stall = { on: false, held: 0, since: [] as string[] }

export async function throughStall(settings: Record<string, string>): Promise<Record<string, string>> {
  const target = Number(new URL(settings.ATLAS_SKILLS_S3_ENDPOINT).port)
  const server = createServer((from) => {
    const to = connect(target, '127.0.0.1')
    from.on('error', () => to.destroy())
    to.on('error', () => from.destroy())
    from.on('close', () => to.destroy())
    to.on('close', () => { if (!stall.on) from.destroy() })
    // Also on a connection that was opened earlier: the request is read, and nothing comes back.
    from.on('data', (d) => {
      if (!stall.on) return void to.write(d)
      const line = /^(GET|PUT|HEAD|POST|DELETE) [^?\s]*(\?\S*)?/.exec(d.toString('latin1'))?.[0]
      if (line) { stall.held += 1; stall.since.push(line.replace(/teams%2F\S*?(?=&|$)/g, '<scope>').slice(0, 160)) }
    })
    to.on('data', (d) => { if (!stall.on) from.write(d) })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const endpoint = `http://127.0.0.1:${String((server.address() as { port: number }).port)}`
  return { ...settings, ATLAS_SKILLS_S3_ENDPOINT: endpoint, NUPHOS_FILE_TRANSFER_S3_ENDPOINT: endpoint }
}

// A stand-in for the WhatsApp Agent API, a stub written from the assumed contract and never
// checked against the real service: GET /updates answers 204 to one known key and 401 to any other.
import { createServer } from 'node:http'

export const WHATSAPP_GOOD_KEY = 'e2e-whatsapp-key-not-a-real-credential'

const keysSeen: string[] = []

/** The Bearer key of every request the backend made, oldest first. */
export const whatsappKeysSeen = () => [...keysSeen]

export async function startWhatsAppStub(): Promise<Record<string, string>> {
  const server = createServer((request, response) => {
    const key = request.headers.authorization?.replace(/^Bearer /, '') ?? ''

    keysSeen.push(key)
    if (key !== WHATSAPP_GOOD_KEY) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 190, message: 'Invalid key' } }))

      return
    }
    // A poll that finds nothing, held briefly as the real one would.
    setTimeout(() => {
      response.writeHead(204)
      response.end()
    }, 500)
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  server.unref()

  return { WHATSAPP_API_BASE_URL: `http://127.0.0.1:${String(port)}` }
}

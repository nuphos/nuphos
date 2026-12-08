// OpenRouter's key API, answered here: the first free Box's gift is a key with a hash, as in
// production, without a real key minted or revoked (run-free-box-reissue.ts).
import './cli-release-stub.ts'

const realFetch = globalThis.fetch

globalThis.fetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)

    if (!url.startsWith('https://openrouter.ai/api/v1/keys')) return realFetch(input, init)
    if (init?.method === 'POST')
      return Promise.resolve(
        Response.json({
          key: `sk-or-e2e-${crypto.randomUUID()}`,
          data: { hash: crypto.randomUUID() },
        }),
      )

    return Promise.resolve(Response.json({ data: {} }))
  },
  { preconnect: realFetch.preconnect },
)

import { EnvHttpProxyAgent } from 'undici'

import type { Dispatcher } from 'undici'

const isHttpUrl = (value?: string) => /^https?:$/.test(URL.parse(value ?? '')?.protocol ?? '')

/**
 * The proxy in `env` for Node's `fetch` and `WebSocket`, which ignore it by themselves. It reads
 * the variables as the Nuphos tools do (mcp-bridge-config.mjs): one that is not an http(s) URL is
 * ignored, and ALL_PROXY stands in for a missing one. The host's own calls to its agents on
 * loopback never go through it.
 */
export function envProxy(env: NodeJS.ProcessEnv): Dispatcher | undefined {
  const proxy = (key: string) => [env[key.toLowerCase()], env[key]].find(isHttpUrl)
  const all = proxy('ALL_PROXY')
  const httpsProxy = proxy('HTTPS_PROXY') ?? all ?? ''
  const httpProxy = proxy('HTTP_PROXY') ?? all ?? ''
  const noProxy = env.no_proxy ?? env.NO_PROXY ?? ''

  if ((!httpsProxy && !httpProxy) || noProxy.trim() === '*') return undefined

  return new EnvHttpProxyAgent({
    httpsProxy,
    httpProxy,
    noProxy: `${noProxy},localhost,127.0.0.1`,
  })
}

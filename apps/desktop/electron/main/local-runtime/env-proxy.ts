import { EnvHttpProxyAgent } from 'undici'

import type { Dispatcher } from 'undici'

const isHttpUrl = (value = '') => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol)

/**
 * The proxy in `env` for Node's `fetch` and `WebSocket`, which ignore it by themselves. It reads
 * the variables as the Nuphos tools do (mcp-bridge-config.mjs): one that is not an http(s) URL is
 * ignored, and ALL_PROXY stands in for a missing one. HTTP_PROXY alone changes nothing, as undici
 * would use it for HTTPS too. The host's own calls to its agents on loopback never go through it.
 */
export function envProxy(env: NodeJS.ProcessEnv): Dispatcher | undefined {
  const all = [env.ALL_PROXY, env.all_proxy].find(isHttpUrl)
  const httpsProxy = [env.https_proxy, env.HTTPS_PROXY, all].find(isHttpUrl)
  const httpProxy = [env.http_proxy, env.HTTP_PROXY, all].find(isHttpUrl) ?? ''
  const noProxy = env.no_proxy || env.NO_PROXY || ''

  if (!httpsProxy || noProxy.split(/[,\s]/).includes('*')) return undefined

  return new EnvHttpProxyAgent({
    httpsProxy,
    httpProxy,
    noProxy: `${noProxy},localhost,127.0.0.1,[::1]`,
  })
}

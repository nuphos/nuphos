// How a sign-in CLI reaches its provider from behind a proxy or a TLS-inspecting gateway.
// Each login wrapper starts its CLI with an environment it builds itself, so no transport
// key or session token leaks in; these names alone are carried over, as the agent itself
// gets them (AGENT_ENV_PASSTHROUGH in the desktop's local-runtime/config.ts).
export const NETWORK_ENV = [
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  ...['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((key) => [
    key,
    key.toLowerCase(),
  ]),
]

export const networkEnv = (env = process.env) =>
  Object.fromEntries(NETWORK_ENV.flatMap((key) => (env[key] ? [[key, env[key]]] : [])))

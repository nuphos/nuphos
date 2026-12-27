// The backend as the e2e stack runs it, on `port` and `mongoUri`; nothing here is a real credential.
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'

import { LOCAL_STACK_TIMERS } from '../../apps/backend/src/config/local-stack-timers.ts'
import { NO_REDIS } from './processes.ts'
import { E2E_JWT_SECRET } from './slack-stub.ts'

/** The runtime tunnel's timers, as the backend's local-stack preset sets them (NUPHOS_LOCAL_STACK).
 *  The backend pings; the Desktop, told how often, gives up after 2.4 pings (4.8 s here), and the
 *  backend after that. */
export const E2E_TUNNEL = {
  heartbeatMs: LOCAL_STACK_TIMERS.tunnelHeartbeatMs,
  backendIdleMs: LOCAL_STACK_TIMERS.tunnelIdleTimeoutMs,
}

export function backendEnv(
  port: number,
  apiUrl: string,
  mongoUri: string,
  options: { publicOrigin?: boolean } = {},
) {
  return {
    NODE_ENV: 'development',
    PORT: String(port),
    // Loopback only, as MongoDB is: other machines on the network cannot reach the stack.
    NUPHOS_LISTEN_HOST: '127.0.0.1',
    NUPHOS_JWT_SECRET: E2E_JWT_SECRET,
    MONGODB_URI: mongoUri,
    MONGODB_DB: 'nuphos_e2e',
    ...NO_REDIS,
    NUPHOS_DEV_EMAIL_OTP_LOG: 'true',
    // Also switches on the backend's fast timers (config/local-stack-timers.ts).
    NUPHOS_LOCAL_STACK: 'true',
    // A viewer and a computer on this machine find each other by their own addresses; no STUN answers.
    WEBRTC_STUN_URLS: 'stun:127.0.0.1:3478',
    // Cloudflare is never reached: a scenario answers for it on this redirect.
    CLOUDFLARE_OAUTH_CLIENT_ID: 'e2e-cloudflare-client',
    CLOUDFLARE_OAUTH_CLIENT_SECRET: 'e2e-cloudflare-secret-not-a-production-credential',
    CLOUDFLARE_OAUTH_SETUP_REDIRECT: `${apiUrl}/cloudflare-app/setup`,
    // GitLab: a scenario serves the instance on this computer and answers its redirect.
    GITLAB_OAUTH_SETUP_REDIRECT: `${apiUrl}/gitlab-app/setup`,
    GITLAB_TOKEN_ENCRYPTION_KEY: 'bG9jYWwtZTJlLWdpdGxhYi1rZXktbm90LXByb2R1Y3Q=',
    OUTBOUND_ALLOW_PRIVATE_HOSTS: 'true',
    // Seals two-factor secrets (sealers.mfa).
    LINODE_BYOK_ENCRYPTION_KEY: 'bG9jYWwtZTJlLWxpbm9kZS1rZXktbm90LXByb2R1Y3Q=',
    SONARQUBE_BYOK_ENCRYPTION_KEY: 'bG9jYWwtZTJlLXNvbmFycXViZS1rZXktbm90LXByb2Q=',
    // Where the agent reaches the backend's tools, as a runtime on this computer would.
    NUPHOS_BACKEND_URL: apiUrl,
    // Voice input as on Nuphos Cloud, for a subscription the e2e team lacks; never reached.
    NUPHOS_BILLING_URL: `${apiUrl}/e2e-billing`,
    OPENAI_API_KEY: 'e2e-openai-key-not-a-production-credential',
    // Managed Monid connector: default monthly budget stays 0 so unrelated scenarios stay unchanged.
    MONID_API_KEY: 'e2e-monid-key-not-a-production-credential',
    // Managed Google Meet connector: uncapped monthly metering by default.
    RECALL_API_KEY: 'e2e-recall-key-not-a-production-credential',
    RECALL_WEBHOOK_SECRET: 'whsec_ZTJlLXJlY2FsbC1zZWNyZXQ=',
    // Desktop shows an uploaded avatar only from the API origin it talks to (#7453). This wins
    // over NUPHOS_PUBLIC_URL and over apps/backend/.env, which .env.example points at localhost.
    // Opt-in: a public base off localhost also offers Boxes, which other stacks keep off.
    ...(options.publicOrigin ? { NUPHOS_AUTH_BASE_URL: apiUrl } : {}),
  }
}

// Throws if the backend on `port` also answers on this computer's network address.
export async function assertLoopbackOnly(port: number) {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((nic) => nic?.family === 'IPv4' && !nic.internal)?.address

  if (!address) return
  const reached = await new Promise<boolean>((done) => {
    const socket = connect(port, address, () => {
      socket.destroy()
      done(true)
    })

    socket.once('error', () => done(false))
  })

  if (reached) {
    throw new Error(`The backend answers on ${address}:${String(port)}, not only on 127.0.0.1`)
  }
}

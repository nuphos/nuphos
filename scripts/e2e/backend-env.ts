// The backend as the e2e stack runs it, on `port` and `mongoUri`; nothing here is a real credential.
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'

import { NO_REDIS } from './processes.ts'
import { E2E_JWT_SECRET } from './slack-stub.ts'

/** The runtime tunnel's timers, shortened in the same order as the defaults (5 s, 12 s, 15 s).
 *  The backend pings; the Desktop, told how often, gives up after 2.4 pings (4.8 s here), and the
 *  backend after that. */
export const E2E_TUNNEL = { heartbeatMs: 2_000, backendIdleMs: 6_000 }

export function backendEnv(port: number, apiUrl: string, mongoUri: string) {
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
    NUPHOS_LOCAL_STACK: 'true',
    // An agent host that went away: a turn waits 20 s for it instead of a minute, and its sessions'
    // reattach back-off sums to 33 s instead of 108 s. The order holds: 20 < 33 < 40. The longest
    // planned outage outside channel-away is about 8 s (question-scenarios).
    NUPHOS_TURN_OFFLINE_GRACE_MS: '20000',
    NUPHOS_SESSION_REATTACH_DELAYS_MS: '0,1000,2000,5000,10000,15000',
    NUPHOS_TUNNEL_HEARTBEAT_MS: String(E2E_TUNNEL.heartbeatMs),
    NUPHOS_TUNNEL_IDLE_TIMEOUT_MS: String(E2E_TUNNEL.backendIdleMs),
    // The dashboard refresh scheduler looks for due slots every 2 s instead of once a minute.
    NUPHOS_DASHBOARD_SCHEDULE_SWEEP_MS: '2000',
    // A failed webhook delivery is first retried after about 1 s instead of 10 s.
    NUPHOS_WEBHOOK_FIRST_RETRY_MS: '1000',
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

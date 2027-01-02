import { bool, boundedInt, optional, optionalList, required } from './env'

/** Where a request's client IP is read from — see CLIENT_IP_SOURCE in .env.example. */
export type ClientIpSource =
  { kind: 'socket' } | { kind: 'cloudflare' } | { kind: 'forwarded'; hops: number }

/**
 * Parse CLIENT_IP_SOURCE. Anything unrecognised throws rather than falling back:
 * a silent default would put a misconfigured deployment on a source it did not
 * ask for, and the whole point of the setting is that the wrong source is what
 * lets a caller reach the backend and forge its own address.
 */
export function parseClientIpSource(raw: string | undefined): ClientIpSource {
  const value = (raw ?? '').trim()

  if (value === '' || value === 'socket') return { kind: 'socket' }
  if (value === 'cloudflare') return { kind: 'cloudflare' }

  const forwarded = /^forwarded:(\d+)$/.exec(value)

  if (forwarded) {
    const hops = Number(forwarded[1])

    if (hops < 1) {
      throw new Error(
        `CLIENT_IP_SOURCE=forwarded:<N> needs N to be at least 1 (got: ${JSON.stringify(raw)})`,
      )
    }

    return { kind: 'forwarded', hops }
  }

  throw new Error(
    `CLIENT_IP_SOURCE must be "socket", "cloudflare" or "forwarded:<N>" (got: ${JSON.stringify(raw)})`,
  )
}

// Process identity, datastore, admin access, sign-in and the dev TLS pair —
// the settings the process cannot boot without.
export function coreConfig() {
  return {
    port: Number(process.env.PORT ?? 3000),
    // Node runtime environment. Used to gate dev-only middleware; strict equality
    // to 'development' means an unset value reads as non-development (prod-safe).
    nodeEnv: optional('NODE_ENV'),
    // Injected by the local dev launcher; never applies to production backends.
    devLauncherPid:
      process.env.NODE_ENV === 'production' ? undefined : optional('NUPHOS_DEV_LAUNCHER_PID'),
    // Set by deploy/compose and `bun run dev`: runtimes on this machine or the
    // compose network count as internal. Never applies to production backends.
    localStack: process.env.NODE_ENV !== 'production' && bool('NUPHOS_LOCAL_STACK', false),
    // Whether a stalled event loop's log line names the code it was running (samples it always).
    eventLoopStallStacks: bool('EVENT_LOOP_STALL_STACKS', true),
    // Whether an administrator may turn on end-to-end encryption for a team. Off by default while
    // it is being built; a team that already has it on keeps it.
    teamEncryptionEnabled: bool('NUPHOS_TEAM_ENCRYPTION_ENABLED', false),
    // Pod name in k8s (injected by the platform); unset on a dev machine. Used to
    // derive a stable replica identity for the redis pub/sub channel.
    hostname: optional('HOSTNAME'),
    mongoUri: required('MONGODB_URI'),
    mongoDb: process.env.MONGODB_DB ?? 'atlas',
    admin: {
      // Admin access = Administrator of this team. No default: unset denies admin
      // access rather than handing it to whichever team a hardcoded id named.
      teamId: optional('ATLAS_ADMIN_TEAM_ID')?.toLowerCase(),
      cookieNames: optionalList('ATLAS_ADMIN_COOKIE_NAMES'),
    },
    // Administrators of this one team can read the instance-wide sign-in region counts, and
    // nothing else through it. Unset: nothing is counted and nobody can read them.
    signInRegionsTeamId: optional('SIGN_IN_REGIONS_TEAM_ID')?.toLowerCase(),
    // The service asked whether a team may use a feature (lib/entitlements). Unset: every team may.
    entitlementsUrl: optional('NUPHOS_ENTITLEMENTS_URL')?.replace(/\/$/, ''),
    auth: {
      jwtSecret: optional('NUPHOS_JWT_SECRET') ?? optional('JWT_SECRET_KEY'),
      publicBaseUrl: (
        optional('NUPHOS_AUTH_BASE_URL') ??
        optional('NUPHOS_PUBLIC_URL') ??
        `http://localhost:${String(process.env.PORT ?? 3000)}`
      ).replace(/\/$/, ''),
      // Browser-facing OAuth authorize base (e.g. https://nuphos.ai, which
      // proxies /oauth/authorize* to the API). Empty = same as publicBaseUrl.
      oauthAuthorizeBaseUrl: optional('NUPHOS_OAUTH_AUTHORIZE_BASE_URL')?.replace(/\/$/, ''),
      // ES256 conversation tokens from a dedicated internal issuer, kept apart
      // from the cloud federation issuer. With no key set they stay HS256.
      internalTokens: {
        // Defaults to `<publicBaseUrl>/internal`.
        issuer: optional('NUPHOS_INTERNAL_TOKEN_ISSUER')?.replace(/\/$/, ''),
        // Production: an AWS KMS ECC_NIST_P256 SIGN_VERIFY key, so the private
        // key never enters this process. Wins over the local key.
        kmsKeyId: optional('NUPHOS_INTERNAL_TOKEN_KMS_KEY_ID'),
        kmsRegion: optional('NUPHOS_INTERNAL_TOKEN_KMS_REGION'),
        // Or a Cloud KMS EC_SIGN_P256_SHA256 key version (full resource name),
        // called with Application Default Credentials. Set only one KMS.
        gcpKmsKeyVersion: optional('NUPHOS_INTERNAL_TOKEN_GCP_KMS_KEY_VERSION'),
        // Self-hosted / dev: a PKCS#8 P-256 private key PEM, base64-encoded.
        privateKeyBase64: optional('NUPHOS_INTERNAL_TOKEN_PRIVATE_KEY_BASE64'),
        // Public key PEMs (base64, comma-separated) still served and accepted
        // after a rotation, until tokens signed with them have expired.
        previousPublicKeysBase64: optionalList('NUPHOS_INTERNAL_TOKEN_PREVIOUS_PUBLIC_KEYS_BASE64'),
      },
      apple: {
        clientId: optional('APPLE_OAUTH_CLIENT_ID'),
        teamId: optional('APPLE_OAUTH_TEAM_ID'),
        keyId: optional('APPLE_OAUTH_KEY_ID'),
        privateKey: optional('APPLE_OAUTH_PRIVATE_KEY'),
      },
      google: {
        clientId: optional('GOOGLE_OAUTH_CLIENT_ID'),
        clientSecret: optional('GOOGLE_OAUTH_CLIENT_SECRET'),
      },
      // Any OpenID Connect provider (e.g. Logto); endpoints come from its discovery document.
      oidc: {
        issuer: optional('OIDC_ISSUER')?.replace(/\/$/, ''),
        clientId: optional('OIDC_CLIENT_ID'),
        clientSecret: optional('OIDC_CLIENT_SECRET'),
        name: optional('OIDC_DISPLAY_NAME') ?? 'SSO',
      },
    },
    // Passkeys as a second factor (lib/identity/mfa-passkeys.ts). The RP ID is the
    // domain passkeys belong to; the origins are where a ceremony may run: the
    // website, plus `android:apk-key-hash:…` for the Android app.
    webauthn: {
      rpId: optional('WEBAUTHN_RP_ID') ?? 'nuphos.ai',
      origins: (optional('WEBAUTHN_ORIGINS') ?? 'https://nuphos.ai')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    },
    email: {
      // Resend key and `from` must both be set for email OTP sign-in; `from`
      // must use a domain verified in Resend.
      resendApiKey: optional('RESEND_API_KEY'),
      from: optional('NUPHOS_EMAIL_FROM'),
      // Local stacks only: print sign-in codes to the log instead of sending them.
      devLogOtp: process.env.NODE_ENV !== 'production' && bool('NUPHOS_DEV_EMAIL_OTP_LOG', false),
    },
    server: {
      // Address to listen on; unset = every interface. The e2e stack sets 127.0.0.1.
      listenHost: optional('NUPHOS_LISTEN_HOST'),
      tlsCertPath: optional('ATLAS_DEV_TLS_CERT'),
      tlsKeyPath: optional('ATLAS_DEV_TLS_KEY'),
      // Local stacks only: a second, plain-HTTP listener for local containers
      // that cannot trust the dev TLS certificate. 0 = off.
      devHttpPort:
        process.env.NODE_ENV === 'production'
          ? 0
          : boundedInt('NUPHOS_DEV_HTTP_PORT', 0, { min: 0, max: 65_535 }),
    },
    // Which hop a request's client IP comes from. Defaults to the TCP peer,
    // because every forwarding header is caller-written unless this deployment
    // says something trustworthy in front of it sets it. Hosted sets cloudflare.
    clientIpSource: parseClientIpSource(optional('CLIENT_IP_SOURCE')),
  }
}

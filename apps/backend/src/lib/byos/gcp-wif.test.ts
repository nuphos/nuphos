import { generateKeyPairSync } from 'node:crypto'

import { ClusterManagerClient } from '@google-cloud/container'
import { afterAll, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test'
import { Impersonated } from 'google-auth-library'

import * as configActual from '@/config'

// The pool lives in Nuphos's own GCP project, so these are deploy constants
// rather than anything a customer supplies.
const PROJECT_NUMBER = '548156476377'
const POOL_ID = 'nuphos'
const PROVIDER_ID = 'nuphos-oidc'
const TEAM_ID = '68b0f1f77bcf86cd79943901'
const OTHER_TEAM_ID = '68b0f1f77bcf86cd79943902'
const CUSTOMER_SA = 'nuphos@customer-project.iam.gserviceaccount.com'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

const realConfig = { ...configActual.config }
const realByos = { ...configActual.config.byos }
const configModuleSnapshot = { ...configActual }

// Federation is off unless a test turns it on.
const wifOverrides: {
  projectNumber?: string
  poolId?: string
  providerId?: string
} = {}
let oidcKey: string | undefined

// Getters, not a snapshot: the module factory runs once, so a plain object would
// freeze whatever the overrides happened to be at import time and every test
// would see the same (empty) config.
await mock.module('@/config', () => ({
  ...configActual,
  config: {
    ...realConfig,
    byos: {
      ...realByos,
      get aws() {
        return {
          ...realByos.aws,
          oidc: { ...realByos.aws.oidc, privateKey: oidcKey, privateKeyBase64: undefined },
        }
      },
      get gcp() {
        return {
          ...realByos.gcp,
          wif: {
            projectNumber: wifOverrides.projectNumber,
            poolId: wifOverrides.poolId,
            providerId: wifOverrides.providerId,
          },
        }
      },
    },
  },
}))

afterAll(async () => {
  await mock.module('@/config', () => configModuleSnapshot)
})

const { gcpWifAudience, gcpWifConfigured, gcpWifPrincipalForTeam, resetGcpWifClientsForTest } =
  await import('@/lib/byos/gcp-wif')
const {
  IMPERSONATED_CLIENT_CACHE_SIZE,
  getGkeAdminAccess,
  impersonateSa,
  resetImpersonatedClientsForTest,
} = await import('@/lib/byos/gcp')
const { impersonatedTokenExpiry } = await import('@/lib/byos/gcp-token')

function enableWif(): void {
  wifOverrides.projectNumber = PROJECT_NUMBER
  wifOverrides.poolId = POOL_ID
  wifOverrides.providerId = PROVIDER_ID
  oidcKey = privateKey
}

beforeEach(() => {
  delete wifOverrides.projectNumber
  delete wifOverrides.poolId
  delete wifOverrides.providerId
  oidcKey = undefined
  resetGcpWifClientsForTest()
  resetImpersonatedClientsForTest()
})

describe('gcpWifConfigured', () => {
  test('is false until both the pool and the signing key are present', () => {
    expect(gcpWifConfigured()).toBe(false)

    wifOverrides.projectNumber = PROJECT_NUMBER
    wifOverrides.poolId = POOL_ID
    wifOverrides.providerId = PROVIDER_ID
    // Pool coordinates alone are useless: without the shared Nuphos signing key
    // there is no token to present to it.
    expect(gcpWifConfigured()).toBe(false)

    oidcKey = privateKey
    expect(gcpWifConfigured()).toBe(true)
  })
})

describe('the values customers paste', () => {
  // These two strings are the whole integration surface: the audience is what
  // Google matches the token against, and the principal is what the customer
  // types into "New principals". A change here silently breaks every new bind,
  // so they are pinned verbatim.
  test('audience is the provider resource path', () => {
    enableWif()
    expect(gcpWifAudience()).toBe(
      '//iam.googleapis.com/projects/548156476377/locations/global/workloadIdentityPools/nuphos/providers/nuphos-oidc',
    )
  })

  test('principal names the pool and this team, and no other', () => {
    enableWif()
    expect(gcpWifPrincipalForTeam(TEAM_ID)).toBe(
      `principal://iam.googleapis.com/projects/548156476377/locations/global/workloadIdentityPools/nuphos/subject/nuphos:team:${TEAM_ID}`,
    )
    // The per-team subject is the confused-deputy mitigation — Google refuses a
    // grant made for one team when presented another team's token — so the two
    // must never collapse to the same string.
    expect(gcpWifPrincipalForTeam(OTHER_TEAM_ID)).not.toBe(gcpWifPrincipalForTeam(TEAM_ID))
  })

  test('both fail loudly when federation is not configured', () => {
    expect(() => gcpWifAudience()).toThrow(/not configured/)
    expect(() => gcpWifPrincipalForTeam(TEAM_ID)).toThrow(/not configured/)
  })
})

const delegatesOf = (imp: unknown) => (imp as { delegates?: string[] }).delegates
const sourceClientOf = (imp: unknown) => (imp as { sourceClient?: unknown }).sourceClient

describe('impersonateSa', () => {
  test('impersonates directly from the team WIF client without delegates', async () => {
    enableWif()
    const imp = await impersonateSa(CUSTOMER_SA, TEAM_ID)

    expect(delegatesOf(imp)).toEqual([])
  })

  test('fails at the deploy boundary when WIF is unavailable', async () => {
    const err = await impersonateSa(CUSTOMER_SA, TEAM_ID).then(
      () => null,
      (e: unknown) => e as Error,
    )

    expect(err?.message).toContain('workload identity federation is not configured')
  })

  test('each team federates under its own client', async () => {
    enableWif()
    const mine = await impersonateSa(CUSTOMER_SA, TEAM_ID)
    const theirs = await impersonateSa(CUSTOMER_SA, OTHER_TEAM_ID)

    // Sharing one source client across teams would hand every team whichever
    // team's token happened to be minted first.
    expect(sourceClientOf(mine)).not.toBe(sourceClientOf(theirs))
  })
})

const sa = (index: number) => `sa-${String(index)}@customer-project.iam.gserviceaccount.com`

describe('impersonateSa client cache', () => {
  test('reuses the client for the same team and service account', async () => {
    enableWif()
    const warn = spyOn(console, 'warn').mockImplementation(() => null)

    try {
      const first = await impersonateSa(CUSTOMER_SA, TEAM_ID)

      expect(await impersonateSa(CUSTOMER_SA, TEAM_ID)).toBe(first)
      // google-auth-library warns on every Impersonated it builds.
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  test('never shares a client across teams or service accounts', async () => {
    enableWif()
    const mine = await impersonateSa(CUSTOMER_SA, TEAM_ID)
    const otherTeam = await impersonateSa(CUSTOMER_SA, OTHER_TEAM_ID)
    const otherSa = await impersonateSa('other@customer-project.iam.gserviceaccount.com', TEAM_ID)

    expect(otherTeam).not.toBe(mine)
    expect(otherSa).not.toBe(mine)
    expect(sourceClientOf(otherTeam)).not.toBe(sourceClientOf(mine))
    expect(sourceClientOf(otherSa)).toBe(sourceClientOf(mine))
  })

  test('builds a new client when the team federates under a new source client', async () => {
    enableWif()
    const before = await impersonateSa(CUSTOMER_SA, TEAM_ID)

    resetGcpWifClientsForTest()
    const after = await impersonateSa(CUSTOMER_SA, TEAM_ID)

    expect(after).not.toBe(before)
    expect(sourceClientOf(after)).not.toBe(sourceClientOf(before))
  })

  test('drops the least recently used client once full', async () => {
    enableWif()
    const warn = spyOn(console, 'warn').mockImplementation(() => null)

    try {
      const oldest = await impersonateSa(sa(0), TEAM_ID)
      const used = await impersonateSa(sa(1), TEAM_ID)

      for (let index = 2; index < IMPERSONATED_CLIENT_CACHE_SIZE; index++) {
        await impersonateSa(sa(index), TEAM_ID)
      }
      // Using sa(1) again makes sa(0) the least recently used.
      expect(await impersonateSa(sa(1), TEAM_ID)).toBe(used)
      await impersonateSa(sa(IMPERSONATED_CLIENT_CACHE_SIZE), TEAM_ID)

      expect(await impersonateSa(sa(1), TEAM_ID)).toBe(used)
      expect(await impersonateSa(sa(0), TEAM_ID)).not.toBe(oldest)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('fresh impersonated tokens', () => {
  const lifetimeMs = realByos.gcp.tokenLifetimeSec * 1000
  const handle = {
    projectId: 'customer-project',
    serviceAccountEmail: CUSTOMER_SA,
    teamId: TEAM_ID,
  }

  /** Stands in for IAM Credentials: each exchange mints a new token valid for the lifetime. */
  function mintTokens() {
    let minted = 0
    const refresh = spyOn(Impersonated.prototype, 'refreshToken' as never).mockImplementation(
      async function (this: Impersonated) {
        minted++
        this.credentials.access_token = `minted-${String(minted)}`
        this.credentials.expiry_date = Date.now() + lifetimeMs

        return { tokens: this.credentials, res: null }
      } as never,
    )

    return { refresh, minted: () => minted }
  }

  /** A cached client whose token was minted 50 minutes ago, still short of its refresh. */
  async function agedCachedClient(): Promise<{ cached: Impersonated; mintedAt: number }> {
    const cached = await impersonateSa(CUSTOMER_SA, TEAM_ID)
    const mintedAt = Date.now()

    setSystemTime(new Date(mintedAt))
    expect((await cached.getAccessToken()).token).toBe('minted-1')
    setSystemTime(new Date(mintedAt + 50 * 60_000))
    expect((await cached.getAccessToken()).token).toBe('minted-1')

    return { cached, mintedAt }
  }

  test('a fresh client bypasses the cache and gets a token with its full lifetime', async () => {
    enableWif()
    const warn = spyOn(console, 'warn').mockImplementation(() => null)
    const { refresh, minted } = mintTokens()

    try {
      const { cached, mintedAt } = await agedCachedClient()

      expect(impersonatedTokenExpiry(cached).getTime()).toBe(mintedAt + lifetimeMs)

      const fresh = await impersonateSa(CUSTOMER_SA, TEAM_ID, { fresh: true })

      expect(fresh).not.toBe(cached)
      expect((await fresh.getAccessToken()).token).toBe('minted-2')
      expect(impersonatedTokenExpiry(fresh).getTime()).toBe(Date.now() + lifetimeMs)
      expect(minted()).toBe(2)
      // Internal callers keep the cached client.
      expect(await impersonateSa(CUSTOMER_SA, TEAM_ID)).toBe(cached)
    } finally {
      setSystemTime()
      refresh.mockRestore()
      warn.mockRestore()
    }
  })

  test('GKE admin access hands out a fresh token and reports when it expires', async () => {
    enableWif()
    const warn = spyOn(console, 'warn').mockImplementation(() => null)
    const { refresh } = mintTokens()
    const getCluster = spyOn(ClusterManagerClient.prototype, 'getCluster').mockImplementation(
      (async () => [
        { endpoint: '203.0.113.10', masterAuth: { clusterCaCertificate: 'ca' } },
      ]) as never,
    )

    try {
      await agedCachedClient()
      const access = await getGkeAdminAccess(handle, 'us-central1', 'prod')

      expect(access?.adminToken).toBe('minted-2')
      expect(access?.expiresAt.getTime()).toBe(Date.now() + lifetimeMs)
    } finally {
      setSystemTime()
      getCluster.mockRestore()
      refresh.mockRestore()
      warn.mockRestore()
    }
  })
})

describe('impersonatedTokenExpiry', () => {
  test('falls back to the configured lifetime when the client has no expiry', () => {
    const now = Date.now()

    setSystemTime(new Date(now))
    try {
      const client = { credentials: {} } as Impersonated

      expect(impersonatedTokenExpiry(client).getTime()).toBe(
        now + realByos.gcp.tokenLifetimeSec * 1000,
      )
    } finally {
      setSystemTime()
    }
  })
})

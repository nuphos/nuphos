// The BYOS GCP clients authenticate with an `Impersonated` client from the
// backend's google-auth-library, while the clients themselves are built on
// google-gax and its google-auth-library. These tests run that path end to end
// against a local server, so a version split between the two libraries shows up
// as a missing or wrong token instead of hiding behind the types.
import http from 'node:http'

import { InstancesClient } from '@google-cloud/compute'
import { ClusterManagerClient } from '@google-cloud/container'
import { OsLoginServiceClient } from '@google-cloud/os-login'
import { afterAll, beforeAll, expect, setSystemTime, test } from 'bun:test'
import { Impersonated, OAuth2Client } from 'google-auth-library'

import { clientOptionsFor } from './gcp-compute-shared'

import type { AddressInfo } from 'node:net'

const SERVICE_ACCOUNT = 'byos@customer-project.iam.gserviceaccount.com'

let server: http.Server
let port = 0
const requests: { url: string; authorization: string | undefined }[] = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []

    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const url = req.url ?? ''

      requests.push({ url, authorization: req.headers.authorization })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (url.endsWith(':generateAccessToken')) {
        // The token depends on the requested lifetime, so the test can tell it
        // came from this exchange.
        const { lifetime } = JSON.parse(Buffer.concat(chunks).toString()) as { lifetime: string }

        res.end(
          JSON.stringify({
            accessToken: `impersonated-${lifetime}`,
            expireTime: new Date(Date.now() + 3_600_000).toISOString(),
          }),
        )

        return
      }
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server.close()
})

// Built like impersonateSa, with the source token fixed and IAM Credentials
// pointed at the local server.
function impersonated(): Impersonated {
  const sourceClient = new OAuth2Client()

  // Valid for a day, so a test can let the impersonated token expire first.
  sourceClient.setCredentials({
    access_token: 'source-token',
    expiry_date: Date.now() + 86_400_000,
  })

  return new Impersonated({
    sourceClient,
    targetPrincipal: SERVICE_ACCOUNT,
    targetScopes: ['https://www.googleapis.com/auth/cloud-platform'],
    lifetime: 900,
    endpoint: `http://127.0.0.1:${String(port)}`,
  })
}

function options() {
  return {
    ...clientOptionsFor(impersonated()),
    apiEndpoint: '127.0.0.1',
    port,
    protocol: 'http',
    fallback: true,
  } as const
}

function expectImpersonatedCall(apiPath: string): void {
  const exchange = requests.findLast((r) => r.url.endsWith(':generateAccessToken'))
  const call = requests.findLast((r) => r.url.includes(apiPath))

  expect(exchange).toEqual({
    url: `/v1/projects/-/serviceAccounts/${SERVICE_ACCOUNT}:generateAccessToken`,
    authorization: 'Bearer source-token',
  })
  expect(call?.authorization).toBe('Bearer impersonated-900s')
}

test('compute sends the impersonated service account token', async () => {
  await new InstancesClient(options()).get({ project: 'p', zone: 'z', instance: 'i' })
  expectImpersonatedCall('/projects/p/zones/z/instances/i')
})

test('container sends the impersonated service account token', async () => {
  await new ClusterManagerClient(options()).getCluster({
    name: 'projects/p/locations/l/clusters/c',
  })
  expectImpersonatedCall('/projects/p/locations/l/clusters/c')
})

test('os-login sends the impersonated service account token', async () => {
  await new OsLoginServiceClient(options()).getLoginProfile({ name: 'users/u' })
  expectImpersonatedCall('/users/u/loginProfile')
})

function exchanges(): number {
  return requests.filter((r) => r.url.endsWith(':generateAccessToken')).length
}

test('a reused client keeps its token until it is about to expire, then mints a new one', async () => {
  const client = impersonated()
  const before = exchanges()

  expect((await client.getAccessToken()).token).toBe('impersonated-900s')
  expect((await client.getAccessToken()).token).toBe('impersonated-900s')
  expect(exchanges()).toBe(before + 1)

  // The local server issues one-hour tokens; the client refreshes within five
  // minutes of expiry.
  setSystemTime(new Date(Date.now() + 56 * 60_000))
  try {
    expect((await client.getAccessToken()).token).toBe('impersonated-900s')
  } finally {
    setSystemTime()
  }
  expect(exchanges()).toBe(before + 2)
})

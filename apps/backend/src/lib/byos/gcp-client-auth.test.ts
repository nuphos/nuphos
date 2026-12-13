// The GCP clients bundle their own google-auth-library, newer than the one the
// backend uses to build `authClient`. These tests keep a client bump from
// silently dropping the token that client carries.
import http from 'node:http'

import { InstancesClient } from '@google-cloud/compute'
import { ClusterManagerClient } from '@google-cloud/container'
import { OsLoginServiceClient } from '@google-cloud/os-login'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { OAuth2Client } from 'google-auth-library'

import type { AddressInfo } from 'node:net'

let server: http.Server
let port = 0
const authorizations: (string | undefined)[] = []

beforeAll(async () => {
  server = http.createServer((req, res) => {
    authorizations.push(req.headers.authorization)
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server.close()
})

function authClient(token: string): OAuth2Client {
  const client = new OAuth2Client()

  client.setCredentials({ access_token: token, expiry_date: Date.now() + 3_600_000 })

  return client
}

function options(token: string) {
  return {
    // Same cast as the production callers: the types differ, the runtime shape does not.
    authClient: authClient(token) as never,
    apiEndpoint: '127.0.0.1',
    port,
    protocol: 'http',
    fallback: true,
  } as const
}

test('compute sends the backend auth client token', async () => {
  await new InstancesClient(options('compute-token')).get({
    project: 'p',
    zone: 'z',
    instance: 'i',
  })
  expect(authorizations.at(-1)).toBe('Bearer compute-token')
})

test('container sends the backend auth client token', async () => {
  await new ClusterManagerClient(options('container-token')).getCluster({
    name: 'projects/p/locations/l/clusters/c',
  })
  expect(authorizations.at(-1)).toBe('Bearer container-token')
})

test('os-login sends the backend auth client token', async () => {
  await new OsLoginServiceClient(options('oslogin-token')).getLoginProfile({
    name: 'users/u',
  })
  expect(authorizations.at(-1)).toBe('Bearer oslogin-token')
})

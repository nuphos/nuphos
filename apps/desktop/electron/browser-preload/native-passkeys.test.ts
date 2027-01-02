import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bridgeNativePasskeys, onlyWhenVisible } from './native-passkeys.ts'

import type { PasskeyReply } from '../main/native-passkeys.ts'

function page() {
  const chromium: unknown[] = []

  class Container {
    get(options?: unknown) {
      chromium.push(options)

      return Promise.resolve('chromium')
    }

    create(_options?: unknown) {
      return Promise.resolve('chromium')
    }
  }
  const PublicKeyCredential = function () {}
  // Like the real prototypes, members the reply does not set throw on an object we made.
  const illegal = () => {
    throw new TypeError('Illegal invocation')
  }
  const native = (...keys: string[]) => {
    const type = function () {}

    for (const key of keys) Object.defineProperty(type.prototype, key, { get: illegal })

    return type
  }
  const AuthenticatorAssertionResponse = native('userHandle')
  const AuthenticatorAttestationResponse = native(
    'getAuthenticatorData',
    'getPublicKey',
    'getPublicKeyAlgorithm',
  )

  return {
    chromium,
    navigator: { credentials: new Container() },
    PublicKeyCredential,
    AuthenticatorAssertionResponse,
    AuthenticatorAttestationResponse,
  }
}

const options = { publicKey: { challenge: new Uint8Array([1, 2, 3]), rpId: 'example.com' } }

test('an assertion comes back as the credential a page expects', async () => {
  const target = page()
  const sent: unknown[] = []
  const reply: PasskeyReply = {
    credential: {
      id: 'BAUG',
      attachment: 'platform',
      clientDataJSON: 'e30',
      authenticatorData: 'BwgJ',
      signature: 'CgsM',
    },
  }

  bridgeNativePasskeys(
    (_id, request) => {
      sent.push(request)

      return Promise.resolve(reply)
    },
    () => {},
    target,
  )
  const result = (await target.navigator.credentials.get(options)) as unknown as {
    rawId: ArrayBuffer
    response: { signature: ArrayBuffer }
    toJSON(): { response: { signature: string } }
  }

  assert.equal((sent[0] as { challenge: string }).challenge, 'AQID')
  assert.ok(result instanceof target.PublicKeyCredential)
  assert.ok(result.response instanceof target.AuthenticatorAssertionResponse)
  assert.deepEqual([...new Uint8Array(result.rawId)], [4, 5, 6])
  assert.deepEqual([...new Uint8Array(result.response.signature)], [10, 11, 12])
  assert.equal(result.toJSON().response.signature, 'CgsM')
  assert.equal(target.chromium.length, 0)
})

test('members the reply does not carry read as absent instead of throwing', async () => {
  const target = page()
  let credential: Record<string, unknown> = { authenticatorData: 'BwgJ', signature: 'CgsM' }

  bridgeNativePasskeys(
    () =>
      Promise.resolve({
        credential: { id: 'BAUG', attachment: 'platform', clientDataJSON: 'e30', ...credential },
      }),
    () => {},
    target,
  )
  const read = async (method: 'get' | 'create') =>
    ((await target.navigator.credentials[method](options)) as unknown as { response: object })
      .response as Record<string, unknown>

  assert.equal((await read('get')).userHandle, null)
  credential = { attestationObject: 'BwgJ' }
  const registration = await read('create')

  for (const key of ['getAuthenticatorData', 'getPublicKey', 'getPublicKeyAlgorithm'])
    assert.equal(registration[key], undefined)
})

test("a refusal rejects with the browser's error, and an abort cancels the sheet", async () => {
  const target = page()
  const aborted: number[] = []
  let answer: Promise<PasskeyReply> = Promise.resolve({
    error: { name: 'NotAllowedError', message: 'no' },
  })

  bridgeNativePasskeys(
    () => answer,
    (id) => aborted.push(id),
    target,
  )
  await assert.rejects(target.navigator.credentials.get(options), { name: 'NotAllowedError' })

  answer = new Promise(() => {})
  const stop = new AbortController()
  const request = target.navigator.credentials.get({ ...options, signal: stop.signal } as never)

  stop.abort()
  await assert.rejects(request, { name: 'AbortError' })
  assert.deepEqual(aborted, [2])
})

test('autofill and appid requests stay with Chromium', async () => {
  const target = page()

  bridgeNativePasskeys(
    () => assert.fail('not bridged'),
    () => {},
    target,
  )
  await target.navigator.credentials.get({ ...options, mediation: 'conditional' } as never)
  await target.navigator.credentials.get({
    publicKey: { ...options.publicKey, extensions: { appid: 'https://example.com' } },
  } as never)
  assert.equal(target.chromium.length, 2)
})

test('a hidden page cannot reach the app', async () => {
  const document = { visibilityState: 'hidden' }
  let sent = 0
  const send = onlyWhenVisible(() => {
    sent++

    return Promise.resolve({})
  }, document)

  assert.equal((await send(1, {})).error?.name, 'NotAllowedError')
  assert.equal(sent, 0)
  document.visibilityState = 'visible'
  await send(2, {})
  assert.equal(sent, 1)
})

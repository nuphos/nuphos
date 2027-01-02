import type { PasskeyReply } from '../main/native-passkeys.ts'

// The Electron tsconfig has no DOM types.
type BufferSource = ArrayBuffer | ArrayBufferView
type Descriptor = { id: BufferSource }
type PublicKeyOptions = {
  challenge: BufferSource
  rpId?: string
  rp?: { id?: string }
  user?: { id: BufferSource; name: string; displayName: string }
  allowCredentials?: Descriptor[]
  excludeCredentials?: Descriptor[]
  pubKeyCredParams?: { alg: number }[]
  userVerification?: string
  attestation?: string
  authenticatorSelection?: {
    authenticatorAttachment?: string
    userVerification?: string
    residentKey?: string
    requireResidentKey?: boolean
  }
  extensions?: { appid?: string }
}
type Options = { publicKey?: PublicKeyOptions; mediation?: string; signal?: AbortSignal }
type Call = (this: unknown, options?: Options) => Promise<unknown>
type Constructor = { prototype: object } | undefined

export type NativePasskeyPage = {
  navigator: { credentials?: object }
  PublicKeyCredential?: {
    prototype: object
    getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>
    isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>
  }
  AuthenticatorAssertionResponse?: Constructor
  AuthenticatorAttestationResponse?: Constructor
}

type Credential = {
  id: string
  attachment: string
  clientDataJSON: string
  authenticatorData?: string
  signature?: string
  userHandle?: string
  attestationObject?: string
  transports?: string[]
}

/**
 * A tab nobody is looking at must not put a system sheet over the window. Only the page's own
 * visibility tells: the main process reports every loaded webview as focused. Runs in the
 * preload's isolated world, out of the page's reach.
 */
export function onlyWhenVisible(
  send: (id: number, request: unknown) => Promise<PasskeyReply>,
  page = (globalThis as unknown as { document: { visibilityState: string } }).document,
) {
  return (id: number, request: unknown): Promise<PasskeyReply> =>
    page.visibilityState === 'visible'
      ? send(id, request)
      : Promise.resolve({
          error: { name: 'NotAllowedError', message: 'The page must be visible to use a passkey.' },
        })
}

/**
 * Sends a page's passkey requests to the app, which runs them through macOS, and hands the
 * answer back in the shape the page expects from the browser.
 *
 * Runs in the page's main world through `contextBridge.executeInMainWorld`, which serializes the
 * function, so it must not reference anything outside its own body.
 */
export function bridgeNativePasskeys(
  send: (id: number, request: unknown) => Promise<PasskeyReply>,
  abort: (id: number) => void,
  page = globalThis as unknown as NativePasskeyPage,
): void {
  const container = page.navigator.credentials
    ? (Object.getPrototypeOf(page.navigator.credentials) as Record<string, Call>)
    : undefined
  const credential = page.PublicKeyCredential
  let last = 0

  const encode = (source: BufferSource): string => {
    const view = ArrayBuffer.isView(source)
      ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
      : new Uint8Array(source)
    let binary = ''

    for (const byte of view) binary += String.fromCharCode(byte)

    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  }
  const decode = (text: string): ArrayBuffer => {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))

    return Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer
  }
  // An object that passes `instanceof`; own properties hide the prototype's native getters.
  const shaped = (type: Constructor, values: Record<string, unknown>): object => {
    const target = Object.create(type?.prototype ?? Object.prototype) as object

    for (const [key, value] of Object.entries(values))
      Object.defineProperty(target, key, { value, enumerable: true })

    return target
  }
  const toCredential = (result: Credential) => {
    const json: Record<string, unknown> = { clientDataJSON: result.clientDataJSON }
    const values: Record<string, unknown> = { clientDataJSON: decode(result.clientDataJSON) }

    const registration = result.attestationObject !== undefined

    // A property left off would reach the prototype's native getter or method, which throws
    // "Illegal invocation" on an object we made. Shadow what the reply does not carry.
    if (registration)
      for (const key of ['getAuthenticatorData', 'getPublicKey', 'getPublicKeyAlgorithm'])
        values[key] = undefined
    else values.userHandle = null
    for (const key of [
      'authenticatorData',
      'signature',
      'userHandle',
      'attestationObject',
    ] as const) {
      const value = result[key]

      if (value === undefined) continue
      json[key] = value
      values[key] = decode(value)
    }
    if (registration) {
      json.transports = result.transports ?? []
      values.getTransports = () => [...(result.transports ?? [])]
    }
    const response = shaped(
      registration ? page.AuthenticatorAttestationResponse : page.AuthenticatorAssertionResponse,
      values,
    )
    const common = {
      type: 'public-key',
      id: result.id,
      authenticatorAttachment: result.attachment,
    }

    return shaped(credential, {
      ...common,
      rawId: decode(result.id),
      response,
      getClientExtensionResults: () => ({}),
      toJSON: () => ({ ...common, rawId: result.id, response: json, clientExtensionResults: {} }),
    })
  }
  const describe = (method: 'get' | 'create', options: PublicKeyOptions) => {
    const selection = options.authenticatorSelection
    const descriptors = method === 'get' ? options.allowCredentials : options.excludeCredentials

    return {
      type: method,
      rpId: method === 'get' ? options.rpId : options.rp?.id,
      challenge: encode(options.challenge),
      credentialIds: (descriptors ?? []).map((each) => encode(each.id)),
      userVerification: method === 'get' ? options.userVerification : selection?.userVerification,
      attachment: selection?.authenticatorAttachment,
      residentKey:
        selection?.residentKey ?? (selection?.requireResidentKey ? 'required' : undefined),
      attestation: options.attestation,
      user: options.user && {
        id: encode(options.user.id),
        name: options.user.name,
        displayName: options.user.displayName,
      },
      algorithms: (options.pubKeyCredParams ?? []).map((each) => each.alg),
    }
  }

  for (const method of ['get', 'create'] as const) {
    const native = container?.[method]

    if (!native) continue
    const bridged: Call = function (options) {
      const publicKey = options?.publicKey

      // Autofill requests stay with Chromium, as does `appid` (old U2F keys), which the
      // bridge does not carry; `watchPasskeyRequests`, installed first, covers those.
      if (!publicKey || options.mediation === 'conditional' || publicKey.extensions?.appid)
        return native.call(this, options)
      const signal = options.signal

      return new Promise((resolve, reject) => {
        signal?.throwIfAborted()
        const id = ++last
        const stop = () => {
          abort(id)
          const reason: unknown = signal?.reason

          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the page's own abort reason
          reject(reason)
        }

        signal?.addEventListener('abort', stop, { once: true })
        send(id, describe(method, publicKey))
          .then((reply) => {
            if (reply.credential) resolve(toCredential(reply.credential as Credential))
            else reject(new DOMException(reply.error?.message, reply.error?.name))
          })
          .catch(reject)
          .finally(() => signal?.removeEventListener('abort', stop))
      })
    }

    Object.defineProperty(bridged, 'name', { value: method })
    Object.defineProperty(container, method, { value: bridged, configurable: true, writable: true })
  }
  if (!credential) return
  const capabilities = credential.getClientCapabilities?.bind(credential)

  credential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(true)
  if (capabilities)
    credential.getClientCapabilities = async () => ({
      ...(await capabilities()),
      hybridTransport: false,
      passkeyPlatformAuthenticator: true,
      userVerifyingPlatformAuthenticator: true,
    })
}

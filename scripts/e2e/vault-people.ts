import { generateDeviceKey } from '../../apps/desktop/electron/vault/crypto.ts'

import { signInCode, until } from './processes.ts'

export type Json = Record<string, any>

/** A person signed in to the backend at `apiUrl`, as the calls they make. */
export async function person(apiUrl: string, name: string) {
  const email = `${name}-${String(Date.now())}@example.com`
  let token = ''
  const call = async (method: string, path: string, body?: object): Promise<Json> => {
    const response = await fetch(apiUrl + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      ...(body && { body: JSON.stringify(body) }),
    })

    if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

    return response.status === 204 ? {} : ((await response.json()) as Json)
  }

  await call('POST', '/auth/email/request-code', { email })
  await until(`${name}'s sign-in code`, async () => signInCode(email))
  token = (await call('POST', '/auth/email/verify-code', { email, code: signInCode(email) })).token
  const me = await call('GET', '/auth/me')

  return { email, token, id: String(me.user?.id ?? me.id), call }
}

/** Their first vault device, which needs nobody's approval, asking for the team key. */
export async function computer(
  who: Awaited<ReturnType<typeof person>>,
  name: string,
  teamKey: string,
  key = generateDeviceKey(),
) {
  const { device } = await who.call('POST', '/vault/devices', {
    name,
    publicKey: key.publicKey.toString('base64'),
  })
  const { recipient } = await who.call('POST', `${teamKey}/recipients`, { deviceId: device.id })

  return { ...key, recipientId: String(recipient.id) }
}

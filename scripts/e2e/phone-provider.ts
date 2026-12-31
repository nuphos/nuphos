// Sets a computer's custom provider the way a phone does: over HTTP with the user's session.
import type { Stack } from './stack.ts'

/** What a phone asks the backend about the provider of one of this computer's agents. */
async function phone(stack: Stack, method: string, path: string, body?: object) {
  const query = body ? '' : `?teamId=${stack.teamId}`
  const response = await fetch(`${stack.apiUrl}/agent/devices${path}${query}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify({ teamId: stack.teamId, ...body }) }),
  })

  return `${String(response.status)} ${await response.text()}`
}

/** The provider of `instanceId` on `deviceId` moved from `from` to `to`, tested first, all from a phone. */
export async function moveFromPhone(
  stack: Stack,
  deviceId: string | undefined,
  instanceId: string,
  from: string,
  to: string,
) {
  const listed = JSON.parse((await phone(stack, 'GET', '')).slice(4)) as {
    devices: { deviceId: string; customProviders?: string[] }[]
  }
  const device = listed.devices.find((one) => one.deviceId === deviceId)

  if (!device?.customProviders?.includes('claude-code'))
    throw new Error(`This computer takes no custom provider: ${JSON.stringify(listed)}`)
  const path = `/${device.deviceId}/agents/${instanceId}/custom-provider`
  const provider = { baseUrl: to, models: ['claude-e2e-model'] }
  const apiKey = 'e2e-fictional-key'
  const expect = async (answer: Promise<string>, expected: RegExp) => {
    const got = await answer

    if (!expected.test(got) || got.includes(apiKey))
      throw new Error(`Expected ${String(expected)}, got ${got}`)
  }

  await expect(phone(stack, 'GET', path), new RegExp(`^200 .*"${from}".*"hasKey":true`, 'u'))
  await expect(phone(stack, 'POST', `${path}/check`, { ...provider, apiKey }), /"reached":true/u)
  // The saved key belongs to the first gateway, so another one is never sent it.
  await expect(phone(stack, 'PUT', path, provider), /^409 .*custom_provider_key_required/u)
  await expect(phone(stack, 'PUT', path, { ...provider, apiKey }), /^200 /u)
  await expect(phone(stack, 'GET', path), new RegExp(`^200 .*"${to}".*"hasKey":true`, 'u'))

  return async () => {
    await expect(phone(stack, 'DELETE', path), /^204 /u)
    await expect(phone(stack, 'GET', path), /^200 .*"provider":null/u)
  }
}

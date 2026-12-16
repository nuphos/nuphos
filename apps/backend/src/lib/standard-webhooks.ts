import { createHmac, timingSafeEqual } from 'node:crypto'

const MAX_SKEW_SECONDS = 5 * 60

/**
 * A Standard Webhooks delivery (https://www.standardwebhooks.com): `id.timestamp.body`
 * signed with the `whsec_` secret, sent within five minutes.
 */
export function verifyStandardWebhook(
  secret: string,
  headers: { id?: string; timestamp?: string; signature?: string },
  body: string,
  now = Date.now(),
): boolean {
  const { id, timestamp, signature } = headers

  if (!id || !timestamp || !signature || !secret.startsWith('whsec_')) return false
  const skew = Math.abs(now / 1000 - Number(timestamp))

  if (!Number.isFinite(skew) || skew > MAX_SKEW_SECONDS) return false
  const expected = createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest()

  return signature.split(' ').some((versioned) => {
    const [version, value] = versioned.split(',')
    const given = Buffer.from(value ?? '', 'base64')

    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected)
  })
}

import { createHmac } from 'node:crypto'

/**
 * An HS256 run JWT in the format the backend used to sign for agent runs
 * (`scope: 'all'`, no team), signed with this process's JWT secret. Nothing
 * mints these any more; tests use it to show the shape is no longer accepted.
 */
export function legacyRunJwt(userId: string, lifetimeSec = 60): string {
  const now = Math.floor(Date.now() / 1000)
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ alg: 'HS256', typ: 'JWT' })
  const claims = { aud: 'nuphos', sub: userId, iat: now, exp: now + lifetimeSec }
  const payload = encode({ ...claims, from: 'nuphos', scope: 'all' })
  const signature = createHmac('sha256', process.env.NUPHOS_JWT_SECRET ?? '')
    .update(`${header}.${payload}`)
    .digest('base64url')

  return `${header}.${payload}.${signature}`
}

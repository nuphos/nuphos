import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

const TRAILER = /^Nuphos-Link: ([\w-]+)$/m
const LIFETIME_MS = 90 * 24 * 3600 * 1000

const keyOf = (secret: string) =>
  Buffer.from(hkdfSync('sha256', secret, '', 'nuphos session trailer', 32))

/**
 * The trailer a session puts on the commits of one branch. It is sealed with a server key, so
 * only the backend can issue one, and it hides the session id from the public commit history.
 * It names one repository and branch, so a copy on another branch names nothing.
 */
export function sealTrailer(
  secret: string,
  sessionId: string,
  repository: string,
  branch: string,
  now = Date.now(),
) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyOf(secret), iv)
  const text = [now + LIFETIME_MS, sessionId, repository.toLowerCase(), branch].join('\n')
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])

  return `Nuphos-Link: ${Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url')}`
}

/** The session a commit message names, if its trailer was sealed for this repository and branch. */
export function openTrailer(
  secret: string,
  message: string,
  repository: string,
  branch: string,
  now = Date.now(),
) {
  const raw = Buffer.from(TRAILER.exec(message)?.[1] ?? '', 'base64url')

  if (raw.length < 29) return
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyOf(secret), raw.subarray(0, 12))

    decipher.setAuthTag(raw.subarray(12, 28))
    const text = decipher.update(raw.subarray(28), undefined, 'utf8') + decipher.final('utf8')
    const [expires, sessionId, repo, ref] = text.split('\n')

    if (Number(expires) < now || repo !== repository.toLowerCase() || ref !== branch) return

    return sessionId
  } catch {
    // Not ours, or tampered with.
    return
  }
}

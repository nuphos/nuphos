import { AppError } from '@/lib/errors'
import { findEmbeddedSecret } from '@/lib/secrets/scan'

// A literal password in a URL, the usual way a connection string carries one.
// A `${…}` password reads a selected credential when the script runs.
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:@/]+:(?!\$\{)[^\s@/]+@/i

/** Refuses a script that embeds a key: it is stored in every version and shown to editors. */
export async function assertNoEmbeddedKey(code: string): Promise<void> {
  const found =
    (await findEmbeddedSecret(code)) ??
    (URL_PASSWORD.test(code) ? 'content appears to contain a password in a URL' : null)

  if (found) {
    throw new AppError(
      400,
      'panel_code_has_key',
      `Panel code ${found.replace(/^content /, '')}. Select the credential in the panel's credentialAccess and read it with nuphos.get instead.`,
    )
  }
}

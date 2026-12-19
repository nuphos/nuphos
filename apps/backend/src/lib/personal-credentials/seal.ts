import {
  decryptCustomMcpSecret,
  decryptGithubSecret,
  decryptLinearSecret,
  encryptCustomMcpSecret,
  encryptGithubSecret,
  encryptLinearSecret,
} from '@/lib/byos/secrets'
import { CUSTOM_MCP_PROVIDER } from '@/models'

import type { EncryptedSecret, SealerName } from '@/lib/byos/secrets'
import type { StoredPersonalCredentialProvider } from '@/models'

const isMcpSealerProvider = (provider: StoredPersonalCredentialProvider): boolean =>
  provider === CUSTOM_MCP_PROVIDER || provider === 'robinhood'

/** GitHub uses the GitHub key; personal OAuth MCP providers use the custom MCP key; others share Linear's key. */
export const sealerOf = (provider: StoredPersonalCredentialProvider): SealerName => {
  if (provider === 'github') return 'github'
  if (isMcpSealerProvider(provider)) return 'customMcp'

  return 'linear'
}

export const seal = (provider: StoredPersonalCredentialProvider, plaintext: string) => {
  if (provider === 'github') return encryptGithubSecret(plaintext)
  if (isMcpSealerProvider(provider)) return encryptCustomMcpSecret(plaintext)

  return encryptLinearSecret(plaintext)
}

export const open = (provider: StoredPersonalCredentialProvider, envelope: EncryptedSecret) => {
  if (provider === 'github') return decryptGithubSecret(envelope)
  if (isMcpSealerProvider(provider)) return decryptCustomMcpSecret(envelope)

  return decryptLinearSecret(envelope)
}

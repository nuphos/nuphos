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

/** GitHub uses the GitHub key; custom MCP OAuth uses the custom MCP key; others share Linear's key. */
export const sealerOf = (provider: StoredPersonalCredentialProvider): SealerName => {
  if (provider === 'github') return 'github'
  if (provider === CUSTOM_MCP_PROVIDER) return 'customMcp'

  return 'linear'
}

export const seal = (provider: StoredPersonalCredentialProvider, plaintext: string) => {
  if (provider === 'github') return encryptGithubSecret(plaintext)
  if (provider === CUSTOM_MCP_PROVIDER) return encryptCustomMcpSecret(plaintext)

  return encryptLinearSecret(plaintext)
}

export const open = (provider: StoredPersonalCredentialProvider, envelope: EncryptedSecret) => {
  if (provider === 'github') return decryptGithubSecret(envelope)
  if (provider === CUSTOM_MCP_PROVIDER) return decryptCustomMcpSecret(envelope)

  return decryptLinearSecret(envelope)
}

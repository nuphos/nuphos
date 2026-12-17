import { keychainFor, secureStorageEnabled } from '../../auth/token-store.ts'

import { PROVIDER_KEYCHAIN_SERVICE } from './custom-provider.ts'

import type { KeyStore } from './custom-provider.ts'

// A dev build keeps keys in memory until it quits, out of the OS credential store (token-store.ts).
const devKeys = new Map<string, string>()

export const providerKeys: KeyStore = secureStorageEnabled()
  ? keychainFor(PROVIDER_KEYCHAIN_SERVICE)
  : {
      get: (account) => Promise.resolve(devKeys.get(account) ?? null),
      set: (account, key) => {
        devKeys.set(account, key)

        return Promise.resolve()
      },
      delete: (account) => Promise.resolve(devKeys.delete(account)),
    }

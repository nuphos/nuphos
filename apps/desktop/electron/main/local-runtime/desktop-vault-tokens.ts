import { atlasErrorInfo } from '../../atlas/error.ts'
import { sharedItem, sharedWithComputer } from '../../vault/computer.ts'

import type { ComputerVault } from './vault-token.ts'

/**
 * This app is a computer like any other, and reads what is shared with it, its owner's or
 * another person's, with the key its own vault device holds. Not in a vault: nothing is.
 */
export const desktopVault = (computer: () => string): ComputerVault => ({
  list: () =>
    sharedWithComputer(computer()).catch((error: unknown) => {
      if (['not_found', 'vault_desktop'].includes(atlasErrorInfo(error).code ?? ''))
        return { vaults: [], items: [] }
      throw error
    }),
  read: ({ owner, item }) => sharedItem(item, owner, computer()),
})

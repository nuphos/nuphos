import { mock } from 'bun:test'

import * as actual from '@/lib/vault-last-key'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/vault-last-key', actual)

await mock.module('@/lib/vault-last-key', () => double)
export const useVaultLastKey = makeInstaller<typeof actual>('@/lib/vault-last-key')

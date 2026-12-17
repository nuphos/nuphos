import { mock } from 'bun:test'

import * as actual from '@/lib/vault'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/vault', actual)

await mock.module('@/lib/vault', () => double)
export const useVault = makeInstaller<typeof actual>('@/lib/vault')

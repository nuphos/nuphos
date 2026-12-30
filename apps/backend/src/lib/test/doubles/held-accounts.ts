import { mock } from 'bun:test'

import * as actual from '@/lib/personal-credentials/held'

import { buildDouble, makeInstaller } from '../double-registry'

export const real = { ...actual }

const double = buildDouble('@/lib/personal-credentials/held', actual)

await mock.module('@/lib/personal-credentials/held', () => double)

export const useHeldAccounts = makeInstaller<typeof actual>('@/lib/personal-credentials/held')

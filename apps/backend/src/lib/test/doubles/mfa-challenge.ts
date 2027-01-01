import { mock } from 'bun:test'

import { buildDouble, makeInstaller } from '../double-registry'

import * as actual from '@/lib/identity/mfa-challenge'

const double = buildDouble('@/lib/identity/mfa-challenge', actual)

await mock.module('@/lib/identity/mfa-challenge', () => double)

export const useMfaChallenge = makeInstaller<typeof actual>('@/lib/identity/mfa-challenge')

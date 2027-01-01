import { mock } from 'bun:test'

import * as actual from '@/lib/oauth/connections'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/oauth/connections', actual)

await mock.module('@/lib/oauth/connections', () => double)

export const useOauthConnections = makeInstaller<typeof actual>('@/lib/oauth/connections')

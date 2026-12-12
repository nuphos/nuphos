import { mock } from 'bun:test'

import * as actual from '@/lib/agent/session-released'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/agent/session-released', actual)

await mock.module('@/lib/agent/session-released', () => double)

export const useSessionReleased = makeInstaller<typeof actual>('@/lib/agent/session-released')

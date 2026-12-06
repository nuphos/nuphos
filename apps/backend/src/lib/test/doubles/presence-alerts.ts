import { mock } from 'bun:test'

import * as actual from '@/lib/agent/devices/presence-alerts'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/agent/devices/presence-alerts', actual)

await mock.module('@/lib/agent/devices/presence-alerts', () => double)
export const usePresenceAlerts = makeInstaller<typeof actual>('@/lib/agent/devices/presence-alerts')

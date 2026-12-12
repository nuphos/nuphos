import { mock } from 'bun:test'

import * as actual from '@/lib/agent/devices/local-runtime/instances'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/agent/devices/local-runtime/instances', actual)

await mock.module('@/lib/agent/devices/local-runtime/instances', () => double)

export const useAgentDeviceInstances = makeInstaller<typeof actual>(
  '@/lib/agent/devices/local-runtime/instances',
)

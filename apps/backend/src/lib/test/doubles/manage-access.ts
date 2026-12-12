import { mock } from 'bun:test'

import * as actual from '@/lib/agent/devices/manage-access'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/agent/devices/manage-access', actual)

await mock.module('@/lib/agent/devices/manage-access', () => double)

export const useManageAccess = makeInstaller<typeof actual>('@/lib/agent/devices/manage-access')

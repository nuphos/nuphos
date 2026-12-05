import { mock } from 'bun:test'

import * as actual from '@/lib/agent/devices/box-instabox-state'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/agent/devices/box-instabox-state', actual)

await mock.module('@/lib/agent/devices/box-instabox-state', () => double)
export const useBoxInstaboxState = makeInstaller<typeof actual>(
  '@/lib/agent/devices/box-instabox-state',
)

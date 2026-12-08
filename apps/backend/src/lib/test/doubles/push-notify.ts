import { mock } from 'bun:test'

import * as actual from '@/lib/push/notify'

import { buildDouble, makeInstaller } from '../double-registry'

/** The real exports, snapshotted before the registration below. */
export const real = { ...actual }

const double = buildDouble('@/lib/push/notify', actual)

await mock.module('@/lib/push/notify', () => double)

export const usePushNotify = makeInstaller<typeof actual>('@/lib/push/notify')

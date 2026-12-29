import { mock } from 'bun:test'

import * as actual from '@/lib/identity/avatar-upload'

import { buildDouble, makeInstaller } from '../double-registry'

/**
 * The real exports, snapshotted before the registration below. A suite that
 * wants to record *and* delegate must call through this — reading them back off
 * the module would land on the stand-in and recurse.
 */
export const real = { ...actual }

const double = buildDouble('@/lib/identity/avatar-upload', actual)

await mock.module('@/lib/identity/avatar-upload', () => double)

export const useAvatarUpload = makeInstaller<typeof actual>('@/lib/identity/avatar-upload')

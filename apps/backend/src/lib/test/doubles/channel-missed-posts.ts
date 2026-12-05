import { mock } from 'bun:test'

import * as actual from '@/lib/agent/channel-missed-posts'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/agent/channel-missed-posts', actual)

await mock.module('@/lib/agent/channel-missed-posts', () => double)
export const useChannelMissedPosts = makeInstaller<typeof actual>(
  '@/lib/agent/channel-missed-posts',
)

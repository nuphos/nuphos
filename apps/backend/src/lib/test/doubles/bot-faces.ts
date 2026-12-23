import { mock } from 'bun:test'

import * as actual from '@/lib/agent/bot-faces'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/agent/bot-faces', actual)

await mock.module('@/lib/agent/bot-faces', () => double)

export const useBotFaces = makeInstaller<typeof actual>('@/lib/agent/bot-faces')

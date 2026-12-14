import { mock } from 'bun:test'

import * as actual from '@/lib/claude-code-preview/computer-update'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/claude-code-preview/computer-update', actual)

await mock.module('@/lib/claude-code-preview/computer-update', () => double)
export const useComputerUpdate = makeInstaller<typeof actual>(
  '@/lib/claude-code-preview/computer-update',
)

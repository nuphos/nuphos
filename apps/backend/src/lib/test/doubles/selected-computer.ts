import { mock } from 'bun:test'

import * as actual from '@/lib/claude-code-preview/selected-computer'

import { buildDouble, makeInstaller } from '../double-registry'

const double = buildDouble('@/lib/claude-code-preview/selected-computer', actual)

await mock.module('@/lib/claude-code-preview/selected-computer', () => double)

export const useSelectedComputer = makeInstaller<typeof actual>(
  '@/lib/claude-code-preview/selected-computer',
)

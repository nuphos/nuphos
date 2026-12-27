// Guard test: code that ships never imports code written for tests. A helper in
// lib/test/ may do what the running backend must not, such as sign someone in
// without a credential.
//
// It reads every quoted path rather than each kind of import, so `import`,
// `export … from`, `import()` and `require()` are all covered.
//
// Known limit: a path put together from parts that starts with a variable.

import { readFileSync, readdirSync } from 'node:fs'
import { join, posix } from 'node:path'

import { describe, expect, test } from 'bun:test'

const SRC_DIR = join(import.meta.dir, '..', '..')
const QUOTED_PATH = /['"`]((?:@|\.{1,2})\/[^'"`\n$]*)/g

/** lib/test/, and files named `*.test` or `*-testing` anywhere, by path from src/. */
const isTestOnly = (path: string) =>
  /^lib\/test(?:\/|$)/.test(path) || /[.-]test(?:ing)?$/.test(path.replace(/\.[jt]sx?$/, ''))

function testOnlyImports(file: string, source: string): string[] {
  return [...source.matchAll(QUOTED_PATH)]
    .map((match) => match[1]!)
    .filter((path) =>
      isTestOnly(
        path.startsWith('@/')
          ? posix.normalize(path.slice(2))
          : posix.join(posix.dirname(file), path),
      ),
    )
}

describe('code that ships', () => {
  test('never imports code written for tests', () => {
    const files = (readdirSync(SRC_DIR, { recursive: true }) as string[]).filter(
      (file) => /\.tsx?$/.test(file) && !isTestOnly(file),
    )
    const offenders = files.flatMap((file) =>
      testOnlyImports(file, readFileSync(join(SRC_DIR, file), 'utf8')).map(
        (path) => `${file} imports ${path}`,
      ),
    )

    expect(files).toContain('lib/identity/principal.ts')
    expect(offenders).toEqual([])
  })

  test.each([
    `import { signIn } from '@/lib/test/sign-in'`,
    `import { signIn } from "../test/sign-in"`,
    `import '../../lib/test/sign-in.ts'`,
    `export { signIn } from '../test/sign-in'`,
    `const { signIn } = await import('@/lib/test/sign-in')`,
    'const { signIn } = await import(`../test/${name}`)',
    `const { signIn } = require('../test/sign-in')`,
    `import { canvaApp } from '@/routes/canva-app-testing'`,
    `import { cases } from './principal.test'`,
  ])('is caught at %s', (source) => {
    expect(testOnlyImports('lib/identity/example.ts', source)).toHaveLength(1)
  })

  test.each([
    `import { fire } from '@/lib/agent/trigger-service/test-fire'`,
    `await slackApi(token, 'auth.test', {})`,
    `import { latest } from './latest'`,
  ])('may write %s', (source) => {
    expect(testOnlyImports('lib/identity/example.ts', source)).toEqual([])
  })
})

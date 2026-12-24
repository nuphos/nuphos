import path from 'node:path'

import tseslint from 'typescript-eslint'

const tsconfigRootDir = import.meta.dirname

/** `RuleTester` settings that type-check a case named `typedFile` against the `hono` stand-in here. */
export const typedSettings = {
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { project: './tsconfig.json', tsconfigRootDir },
  },
}

export const typedFile = path.join(tsconfigRootDir, 'file.ts')

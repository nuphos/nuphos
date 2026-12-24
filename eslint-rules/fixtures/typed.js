import path from 'node:path'

import tseslint from 'typescript-eslint'

const tsconfigRootDir = import.meta.dirname

/** `RuleTester` settings that type-check a case named `typedFile` against the `hono` stand-in here. */
export const typedSettings = {
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {
      project: './tsconfig.json',
      tsconfigRootDir,
      // With `CI` set the parser would type-check `typedFile` from disk, not the case's code.
      disallowAutomaticSingleRunInference: true,
    },
  },
}

export const typedFile = path.join(tsconfigRootDir, 'src/routes/file.ts')

import path from 'node:path'

export const baselineSchema = [
  {
    type: 'object',
    properties: { baseline: { type: 'array', items: { type: 'string' } } },
    additionalProperties: false,
  },
]

export const CLEAN_MESSAGE =
  'This file no longer breaks the rule. Remove it from `route-lint-baseline.json` so it cannot start again.'

/** `report`, which stays quiet in a listed file, and `atEnd`, which reports a listed file with no problems. */
export function baselineReporter(context) {
  // By suffix, so the match does not depend on the directory ESLint runs from.
  const file = context.filename.split(path.sep).join('/')
  const listed = context.options[0]?.baseline?.some((one) => file.endsWith(`/${one}`))

  if (!listed) {
    return { report: (problem) => context.report(problem), atEnd: {} }
  }
  let found = false

  return {
    report() {
      found = true
    },
    atEnd: {
      'Program:exit'(node) {
        if (!found) context.report({ node, messageId: 'clean' })
      },
    },
  }
}

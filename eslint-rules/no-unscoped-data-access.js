import path from 'node:path'

import { staticMemberName, typeServices } from './type-utils.js'

const RAW_DATA_MODULE = /^@\/lib\/(?:db|(?:.+\/)?store(?:\/.+)?)$/u

/** The `@/…` form of an import, so a relative path to the same module reads alike. */
function aliasOf(source, filename) {
  const bare = source.replace(/(?:\/index)?(?:\.[jt]s)?$/u, '')

  if (!bare.startsWith('.')) return bare
  const absolute = path.resolve(path.dirname(filename), bare).split(path.sep).join('/')
  const root = absolute.lastIndexOf('/src/')

  return root === -1 ? bare : `@/${absolute.slice(root + '/src/'.length)}`
}

/** `import type`, `export type`, or a list whose every name is marked `type`. */
const isTypeOnly = (node) =>
  node.importKind === 'type' ||
  node.exportKind === 'type' ||
  (node.specifiers?.length > 0 &&
    node.specifiers.every((one) => one.importKind === 'type' || one.exportKind === 'type'))

/** The `c` of `c.req.param(…)`, else null. */
function paramContext({ callee }) {
  if (callee.type !== 'MemberExpression' || staticMemberName(callee) !== 'param') return null
  const request = callee.object

  return request.type === 'MemberExpression' && staticMemberName(request) === 'req'
    ? request.object
    : null
}

/** Does this `param()` call read `teamId`, by name or out of the whole record? */
function readsTeamId(node) {
  if (node.arguments.length > 0) return node.arguments[0].value === 'teamId'
  const { parent } = node

  if (parent.type === 'MemberExpression') return staticMemberName(parent) === 'teamId'

  return (
    parent.type === 'VariableDeclarator' &&
    parent.id.type === 'ObjectPattern' &&
    parent.id.properties.some((one) => one.type === 'Property' && one.key.name === 'teamId')
  )
}

/** Does the context's type carry the `VerifiedTeamId` the membership check sets? */
function hasVerifiedTeam(node, { checker, typeOf }) {
  const location = checker.getPropertyOfType(typeOf(node), 'var')
  const variables = location && checker.getTypeOfSymbol(location)
  const teamId = variables && checker.getPropertyOfType(variables, 'teamId')

  return Boolean(teamId && checker.getPropertyOfType(checker.getTypeOfSymbol(teamId), '__brand'))
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Keep raw database access out of route files, and read the team from the verified context instead of the path.',
    },
    schema: [],
    messages: {
      rawImport:
        "`{{source}}` gives a route raw database access. Call a function in the feature's own `@/lib` module that takes the verified team or user and does the query.",
      teamParam:
        "`c.req.param()` returns the team id as the caller sent it. This context already carries the checked one: read `c.get('teamId')`.",
    },
  },

  create(context) {
    const checkSource = (node) => {
      const source = node.source?.value

      if (typeof source !== 'string' || isTypeOnly(node)) return
      if (!RAW_DATA_MODULE.test(aliasOf(source, context.filename))) return
      context.report({ node: node.source, messageId: 'rawImport', data: { source } })
    }

    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression: checkSource,

      CallExpression(node) {
        const receiver = paramContext(node)

        if (receiver === null || !readsTeamId(node)) return
        if (!hasVerifiedTeam(receiver, typeServices(context))) return
        context.report({ node, messageId: 'teamParam' })
      },
    }
  },
}

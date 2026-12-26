import { CLEAN_MESSAGE, baselineReporter, baselineSchema } from './baseline.js'
import { aliasOf, staticMemberName, typeServices } from './type-utils.js'

const RAW_DATA_MODULE = /^@\/lib\/(?:db|(?:.+\/)?store(?:\/.+)?)$/u
const MODELS_MODULE = /^@\/models(?:\/.+)?$/u
const DRIVER_PACKAGE = /(?:^|\/)mongodb\//u

/** `import type`, `export type`, or a list whose every name is marked `type`. */
const isTypeOnly = (node) =>
  node.importKind === 'type' ||
  node.exportKind === 'type' ||
  (node.specifiers?.length > 0 &&
    node.specifiers.every((one) => one.importKind === 'type' || one.exportKind === 'type'))

/** The names a statement takes from its module, or null for the whole module. */
function takenNames(node) {
  if (!node.specifiers) return null
  if (node.specifiers.some((one) => one.type === 'ImportNamespaceSpecifier')) return null

  return node.specifiers
    .filter((one) => one.importKind !== 'type' && one.exportKind !== 'type')
    .map((one) => {
      if (one.type === 'ImportDefaultSpecifier') return 'default'
      const name = one.type === 'ImportSpecifier' ? one.imported : one.local

      return name.name ?? name.value
    })
}

/** Is this the MongoDB driver's own `Collection` or `Db`? */
const isDriverHandle = (type) =>
  type.isUnion()
    ? type.types.some(isDriverHandle)
    : ['Collection', 'Db'].includes(type.symbol?.name) &&
      (type.symbol.declarations ?? []).some((declaration) =>
        DRIVER_PACKAGE.test(declaration.getSourceFile().fileName),
      )

/** The names a statement takes that are, or return, a collection. Types decide, not a list. */
function collectionAccessors(node, { checker, nodeOf }) {
  const module = checker.getSymbolAtLocation(nodeOf(node.source))

  if (!module) return []
  const names = takenNames(node)

  return checker
    .getExportsOfModule(module)
    .filter((one) => names === null || names.includes(one.name))
    .filter((one) => {
      const type = checker.getTypeOfSymbol(one)
      const results = type
        .getCallSignatures()
        .map((signature) => checker.getReturnTypeOfSignature(signature))

      return [type, ...results.map((result) => checker.getAwaitedType(result) ?? result)].some(
        isDriverHandle,
      )
    })
    .map((one) => one.name)
}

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
    schema: baselineSchema,
    messages: {
      clean: CLEAN_MESSAGE,
      accessor:
        "`{{name}}` from `{{source}}` hands a route a whole collection, with no team or user filter. Call a function in the feature's own `@/lib` module that takes the verified team or user and does the query.",
      rawImport:
        "`{{source}}` gives a route raw database access. Call a function in the feature's own `@/lib` module that takes the verified team or user and does the query.",
      teamParam:
        "`c.req.param()` returns the team id as the caller sent it. This context already carries the checked one: read `c.get('teamId')`.",
    },
  },

  create(context) {
    const { report, atEnd } = baselineReporter(context)

    const checkSource = (node) => {
      const source = node.source?.value

      if (typeof source !== 'string' || isTypeOnly(node)) return
      const alias = aliasOf(source, context.filename)

      if (RAW_DATA_MODULE.test(alias)) {
        report({ node: node.source, messageId: 'rawImport', data: { source } })
      } else if (MODELS_MODULE.test(alias)) {
        for (const name of collectionAccessors(node, typeServices(context))) {
          report({ node: node.source, messageId: 'accessor', data: { name, source } })
        }
      }
    }

    return {
      ...atEnd,
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression: checkSource,

      CallExpression(node) {
        const receiver = paramContext(node)

        if (receiver === null || !readsTeamId(node)) return
        if (!hasVerifiedTeam(receiver, typeServices(context))) return
        report({ node, messageId: 'teamParam' })
      },
    }
  },
}

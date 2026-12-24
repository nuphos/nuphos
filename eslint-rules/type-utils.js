import path from 'node:path'

/** The type checker behind a file, or an error naming the rule that needed it. */
export function typeServices(context) {
  const services = context.sourceCode.parserServices

  if (!services?.program) {
    throw new Error(`${context.id} needs type information; enable \`projectService\` for this file`)
  }

  return {
    checker: services.program.getTypeChecker(),
    typeOf: services.getTypeAtLocation,
    nodeOf: (node) => services.esTreeNodeToTSNodeMap.get(node),
  }
}

/** `name` for `x.name` and `x['name']`, else null. */
export function staticMemberName(node) {
  if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null

  return node.property.type === 'Literal' && typeof node.property.value === 'string'
    ? node.property.value
    : null
}

/** The `@/…` form of an import, so a relative path to the same module reads alike. */
export function aliasOf(source, filename) {
  const bare = source.replace(/(?:\/index)?(?:\.[jt]s)?$/u, '')

  if (!bare.startsWith('.')) return bare
  const absolute = path.resolve(path.dirname(filename), bare).split(path.sep).join('/')
  const root = absolute.lastIndexOf('/src/')

  return root === -1 ? bare : `@/${absolute.slice(root + '/src/'.length)}`
}

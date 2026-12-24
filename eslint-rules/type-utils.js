/** The type checker behind a file, or an error naming the rule that needed it. */
export function typeServices(context) {
  const services = context.sourceCode.parserServices

  if (!services?.program) {
    throw new Error(`${context.id} needs type information; enable \`projectService\` for this file`)
  }

  return { checker: services.program.getTypeChecker(), typeOf: services.getTypeAtLocation }
}

/** `name` for `x.name` and `x['name']`, else null. */
export function staticMemberName(node) {
  if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null

  return node.property.type === 'Literal' && typeof node.property.value === 'string'
    ? node.property.value
    : null
}

import { CLEAN_MESSAGE, baselineReporter, baselineSchema } from './baseline.js'
import { aliasOf, staticMemberName, typeServices } from './type-utils.js'

const APP_METHODS = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'all',
  'on',
  'use',
  'route',
  'mount',
  'basePath',
  'request',
  'fetch',
])

const ROUTER_MODULE = '@/routes/registry/router'
const HONO_PACKAGE = /(?:^|\/)hono\//u

const isHonoClass = (type) =>
  type.symbol?.name === 'Hono' &&
  (type.symbol.declarations ?? []).some((declaration) =>
    HONO_PACKAGE.test(declaration.getSourceFile().fileName),
  )

function isHonoApp(type, checker) {
  const resolved = checker.getBaseConstraintOfType(type) ?? type

  if (resolved.isUnionOrIntersection()) return resolved.types.some((one) => isHonoApp(one, checker))
  if (isHonoClass(resolved)) return true
  const declared = resolved.target ?? resolved

  return declared.isClassOrInterface() && checker.getBaseTypes(declared).some(isHonoClass)
}

/** Is `node` the `createRouter` this file imports from the route registry? */
function isCreateRouter(node, { sourceCode, filename }) {
  if (node.type !== 'Identifier') return false
  let scope = sourceCode.getScope(node)

  while (scope && !scope.set.has(node.name)) scope = scope.upper
  const definition = scope?.set.get(node.name).defs[0]

  return (
    definition?.type === 'ImportBinding' &&
    definition.node.type === 'ImportSpecifier' &&
    definition.node.imported.name === 'createRouter' &&
    aliasOf(definition.parent.source.value, filename) === ROUTER_MODULE
  )
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require backend routes to be registered through `createRouter()` and `handle()`, which take the method and path from the route registry.',
    },
    schema: baselineSchema,
    messages: {
      clean: CLEAN_MESSAGE,
      member:
        '`.{{name}}` on a Hono app goes around the route registry. Create the router with `createRouter(prefix, new Hono())` from `@/routes/registry/router` and serve each route with `router.handle(routeId, …)`. For a route served at several paths, use one router and one route id per path.',
      construct:
        'Pass `new Hono()` straight to `createRouter(prefix, …)` from `@/routes/registry/router`, so its routes can only be served with `router.handle(routeId, …)`.',
    },
  },

  create(context) {
    const { checker, typeOf } = typeServices(context)
    const { report, atEnd } = baselineReporter(context)

    return {
      ...atEnd,
      MemberExpression(node) {
        const name = staticMemberName(node)

        if (name === null || !APP_METHODS.has(name)) return
        if (!isHonoApp(typeOf(node.object), checker)) return
        report({ node: node.property, messageId: 'member', data: { name } })
      },

      NewExpression(node) {
        const { parent } = node

        if (
          parent.type === 'CallExpression' &&
          parent.arguments.includes(node) &&
          isCreateRouter(parent.callee, context)
        )
          return
        if (isHonoApp(typeOf(node), checker)) report({ node, messageId: 'construct' })
      },
    }
  },
}

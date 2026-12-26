import { describe, expect, test } from 'bun:test'

import { routes } from '@/generated/route-registry'

import { TOKEN_RULES, cliTokenDenied } from './cli-token-access'

/** Parts that are not a choice between routes: "or the end of the path", and an exception. */
const NOT_A_CHOICE = /\(\\\/\|\$\)|\(\?!(?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gu

/** The pattern written out once for each `(a|b)` alternative, and with and without each `(a)?`. */
function alternatives(pattern: RegExp): string[] {
  const kept: string[] = []
  const hidden = pattern.source.replace(NOT_A_CHOICE, (part) => `<${String(kept.push(part) - 1)}>`)
  const expand = (source: string): string[] => {
    const group = /\(([^()]*)\)(\??)/u.exec(source)

    if (!group) return [source]
    const [whole, choices = '', optional] = group

    return [...choices.split('|'), ...(optional ? [''] : [])].flatMap((choice) =>
      expand(source.replace(whole, () => choice)),
    )
  }

  return [...new Set(expand(hidden))].map((source) =>
    source.replace(/<(\d+)>/gu, (_, index: string) => kept[Number(index)] ?? ''),
  )
}

/** The alternatives of a rule that no served route has, for a method the rule covers. */
function unserved([method, path]: [RegExp, RegExp]): string[] {
  return alternatives(path).filter((source) => {
    const alternative = new RegExp(source, 'u')

    return !Object.values(routes).some(
      (route) => method.test(route.method.toUpperCase()) && alternative.test(route.path),
    )
  })
}

/*
 * A rule names routes by path, so renaming a route would leave its rule matching
 * nothing. Each alternative must match a served route for at least one method of
 * its rule; a rule may cover more methods than its routes have today.
 */
describe('token rules and served routes', () => {
  test('alternatives writes out every choice, nested ones too, and keeps exceptions', () => {
    expect(alternatives(/^\/x\/(a|(b|c)-d(?!\/(e|f)(\/|$)))(\/|$)/)).toEqual([
      '^\\/x\\/a(\\/|$)',
      '^\\/x\\/b-d(?!\\/(e|f)(\\/|$))(\\/|$)',
      '^\\/x\\/c-d(?!\\/(e|f)(\\/|$))(\\/|$)',
    ])
    expect(alternatives(/^(\/x)?\/y$/)).toEqual(['^\\/x\\/y$', '^\\/y$'])
  })

  test.each(Object.entries(TOKEN_RULES))('every path in %s is served', (_, rules) => {
    expect(rules.flatMap(unserved)).toEqual([])
  })

  test("an agent token or run cannot set a runtime's fallback, and can read them", () => {
    const { method, path } = routes['teams.runtimeFallbacks.put']
    const list = routes['teams.runtimeFallbacks.list']

    for (const kind of ['agent', 'run'] as const) {
      expect(cliTokenDenied({ kind }, method.toUpperCase(), path)).toBeString()
      expect(cliTokenDenied({ kind }, list.method.toUpperCase(), list.path)).toBeNull()
    }
    expect(cliTokenDenied({ kind: 'personal' }, method.toUpperCase(), path)).toBeNull()
  })
})

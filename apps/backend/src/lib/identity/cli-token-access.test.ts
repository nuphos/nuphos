import { describe, expect, test } from 'bun:test'

import { routes } from '@/generated/route-registry'

import { TOKEN_RULES, cliTokenDenied, isAgentCredential } from './cli-token-access'

import type { CliTokenPrincipal } from './cli-tokens'

/** Parts that are not a choice between routes: "or the end of the path", then an exception. */
const NOT_A_CHOICE = [/\(\\\/\|\$\)/gu, /\(\?!(?:[^()]|\([^()]*\))*\)/gu]

/** The pattern written out once for each `(a|b)` alternative, and with and without each `(a)?`. */
function alternatives(pattern: RegExp): string[] {
  const kept: string[] = []
  const hidden = NOT_A_CHOICE.reduce(
    (source, part) => source.replace(part, (text) => `<${String(kept.push(text) - 1)}>`),
    pattern.source,
  )
  const expand = (source: string): string[] => {
    const group = /\(([^()]*)\)(\??)/u.exec(source)

    if (!group) return [source]
    const [whole, choices = '', optional] = group

    return [...choices.split('|'), ...(optional ? [''] : [])].flatMap((choice) =>
      expand(source.replace(whole, () => choice)),
    )
  }

  // Last first: an exception may hold an earlier part.
  return [...new Set(expand(hidden))].map((source) =>
    kept.reduceRight((text, part, index) => text.replace(`<${String(index)}>`, () => part), source),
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
    expect(alternatives(/^\/x\/(one|(two|three)-d(?!\/(files|login)(\/|$)))(\/|$)/)).toEqual([
      '^\\/x\\/one(\\/|$)',
      '^\\/x\\/two-d(?!\\/(files|login)(\\/|$))(\\/|$)',
      '^\\/x\\/three-d(?!\\/(files|login)(\\/|$))(\\/|$)',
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

test('an agent token or run cannot change the team avatar, and a personal token can', () => {
  for (const operation of ['teams.avatar.put', 'teams.avatar.delete'] as const) {
    const { method, path } = routes[operation]

    for (const kind of ['agent', 'run'] as const) {
      expect(cliTokenDenied({ kind }, method.toUpperCase(), path)).toBeString()
    }
    expect(cliTokenDenied({ kind: 'personal' }, method.toUpperCase(), path)).toBeNull()
  }
})

test('no token can add a Custom ACP to a computer', () => {
  const { method, path } = routes['agent.devices.agents.custom.put']

  for (const kind of ['personal', 'agent', 'run'] as const)
    expect(cliTokenDenied({ kind }, method.toUpperCase(), path)).toBeString()
})

const callers: [string, CliTokenPrincipal | undefined, boolean][] = [
  // Such as a sign-in session.
  ['a request without a CLI token', undefined, false],
  ['a personal token', { id: 'p', kind: 'personal', name: 'Laptop' }, false],
  ['an agent token', { id: 'a', kind: 'agent', name: 'Deploy', teamId: 't1' }, true],
  [
    'a Bot’s token',
    { id: 'b', kind: 'agent', name: 'Bot', teamId: 't1', botSessionId: 's1' },
    true,
  ],
]

test.each(callers)('%s is recognised', (_who, cliToken, agent) => {
  expect(isAgentCredential(cliToken)).toBe(agent)
})

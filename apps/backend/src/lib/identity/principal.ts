import { AppError } from '@/lib/errors'

import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'

/**
 * How a request proved who it acts for, and whether that is the person doing it.
 * A kind added to `PrincipalKind` does not compile until it is answered here.
 *
 * Only a sign-in session and a CLI token have an id of their own to look up. The
 * others carry neither, so none may be told apart by a missing id.
 */
const IS_PERSON = {
  /** A sign-in session. */
  session: true,
  /** A terminal signed in as its user. */
  personal: true,
  /** An MCP client its user signed in through the browser. */
  'mcp-oauth': true,
  /** A chat account its owner linked to their Nuphos account. */
  chat: true,
  /** An agent token. */
  agent: false,
  /** An agent token bound to one Bot. */
  bot: false,
  /** A conversation's own token, or a tool call made inside its turn. */
  conversation: false,
  /** A dashboard panel's script. */
  panel: false,
  /** A computer's own credential. */
  device: false,
  /** The backend, with nobody asking. */
  system: false,
} as const

export type PrincipalKind = keyof typeof IS_PERSON
type PersonKind = {
  [K in PrincipalKind]: (typeof IS_PERSON)[K] extends true ? K : never
}[PrincipalKind]

const mintKey = Symbol('mint')
let mintPerson: (userId: string, via: PersonKind) => PersonActor

/**
 * Proof that the person did this themselves. A function that takes one cannot be
 * called with a user id. It says who acted, not what they may do: a role is still
 * checked where it was. Work that runs later stores the decision and who made it,
 * never this.
 */
export class PersonActor {
  readonly #userId: string
  readonly #via: PersonKind

  static {
    mintPerson = (userId, via) => new PersonActor(mintKey, userId, via)
  }

  private constructor(key: symbol, userId: string, via: PersonKind) {
    if (key !== mintKey) throw new TypeError('Only a sign-in makes a PersonActor')
    this.#userId = userId
    this.#via = via
  }

  /** Who acted and how they signed in. Refuses a value no sign-in made, whatever its type says. */
  static read(person: PersonActor): { userId: string; via: PersonKind } {
    const value: unknown = person

    if (typeof value !== 'object' || value === null || !(#userId in value))
      throw new TypeError('Not a PersonActor')

    return { userId: person.#userId, via: person.#via }
  }

  toJSON(): never {
    throw new TypeError('A PersonActor is not stored or sent')
  }
}

export type Principal = Readonly<{
  kind: PrincipalKind
  /** Whose account it acts on. For who is acting, read `person`. */
  userId: string
  person: PersonActor | null
}>

/** Called where a credential is checked, and nowhere else: `principal.test.ts` lists the files. */
export function mintPrincipal(kind: PrincipalKind, userId: string): Principal {
  return Object.freeze({
    kind,
    userId,
    person: isPersonKind(kind) ? mintPerson(userId, kind) : null,
  })
}

const isPersonKind = (kind: PrincipalKind): kind is PersonKind => IS_PERSON[kind]

export const cliTokenKind = (token: CliTokenPrincipal): PrincipalKind =>
  token.botSessionId ? 'bot' : token.kind

export function requirePerson(principal: Principal | undefined): PersonActor {
  if (!principal?.person)
    throw new AppError(403, 'person_required', 'Only its person can do this, signed in themselves.')

  return principal.person
}

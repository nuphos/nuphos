import type { PersonActor, Principal } from '@/lib/identity/principal'

/**
 * How a new conversation starts: in Full Access because this person chose it, in the
 * mode of the conversation that makes it, in Full Access by the default of the
 * source it came from, or asking.
 */
export type StartMode = { chosenBy: PersonActor } | { sameAs: string } | 'source-default' | 'ask'

/** Full Access when the person asks for it themselves; anything acting for them starts one that asks. */
export const fullAccessFrom = (principal: Principal | undefined): StartMode =>
  principal?.person ? { chosenBy: principal.person } : 'ask'

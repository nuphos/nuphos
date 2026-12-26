/**
 * The capabilities a policy can require from a limited credential. A member is
 * added together with the first route policy that needs it.
 */
export const CAPABILITIES = [] as const

export type Capability = (typeof CAPABILITIES)[number]

import { bindingOwner, visibleBindings } from '@/lib/byos/access'

import type { ZeaburProviderBinding } from '@/models'

type ProviderViewBinding = Pick<ZeaburProviderBinding, 'id' | 'createdAt' | 'access'> & {
  identities?: ZeaburProviderBinding['identities']
}

/**
 * The member's own connections first: several tokens can reach one identity,
 * and theirs is the one they manage.
 */
export function ownZeaburBindingsFirst<T extends ProviderViewBinding>(
  bindings: readonly T[],
  userId: string,
): T[] {
  const own = (binding: T) => Number(bindingOwner(binding.access) === userId)

  return [...bindings].sort((a, b) => own(b) - own(a))
}

/** The connections holding an identity that this member can see. */
export function visibleZeaburBindings<T extends ProviderViewBinding>(
  bindings: readonly T[],
  zeaburId: string,
  userId: string,
): T[] {
  return ownZeaburBindingsFirst(visibleBindings(bindings, userId), userId).filter((binding) =>
    binding.identities?.some((identity) => identity.zeaburId === zeaburId),
  )
}

/** The list a member gets. */
export function zeaburProvidersFor(bindings: ProviderViewBinding[], userId: string) {
  return publicZeaburProviders(ownZeaburBindingsFirst(visibleBindings(bindings, userId), userId))
}

// Different tokens can expose the same identity. Public connections address it
// by zeaburId; retain the first binding to match credential lookup, without
// changing or discarding stored credentials.
export function publicZeaburProviders(bindings: ProviderViewBinding[]) {
  const seen = new Set<string>()

  return bindings.flatMap((binding) =>
    (binding.identities ?? []).flatMap((identity) => {
      if (seen.has(identity.zeaburId)) return []
      seen.add(identity.zeaburId)

      return [
        {
          providerId: binding.id.toHexString(),
          zeaburId: identity.zeaburId,
          kind: identity.kind,
          name: identity.name,
          createdAt: binding.createdAt,
        },
      ]
    }),
  )
}

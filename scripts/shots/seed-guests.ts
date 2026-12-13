// The people the first-run shots sign in as (docs-first-run.ts), besides the owner: a newcomer
// in no team yet, whom the app walks through its onboarding, and someone whose account asks for
// an authenticator app's code after the emailed one.
import { client } from '../e2e/binding-access-scenarios.ts'
import { turnOnMfa } from '../e2e/step-up-scenarios.ts'

import { signIn } from './api.ts'

import type { Person } from './api.ts'
import type { ShotsStack } from './stack.ts'

export const guests = {
  newcomer: { email: 'mia@example.com', name: 'Mia Lopez', username: 'mia' },
  guarded: { email: 'sam@example.com', name: 'Sam Rivera', username: 'sam' },
} satisfies Record<string, Person>

export async function seedGuests(stack: ShotsStack) {
  await signIn(stack, guests.newcomer)
  // Turning it on needs a recent sign-in, which this one is.
  await turnOnMfa(client(stack.apiUrl, await signIn(stack, guests.guarded)))
}

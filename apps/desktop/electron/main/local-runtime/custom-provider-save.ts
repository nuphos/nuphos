// Testing, saving and removing a custom provider (custom-provider.ts), and which key it gets.
import { oneAtATime } from '../account-for-link-core.ts'
import { atlasErrorInfo, buildAtlasError } from '../../atlas/error.ts'

import { googleCloudEnv } from './custom-provider-antigravity.ts'
import { checkWithKey, CODEX_REFUSED } from './custom-provider-probe.ts'
import {
  isAgent,
  keyOptional,
  parseCustomProvider,
  providerAccount,
  readCustomProviders,
  writeCustomProvider,
} from './custom-provider.ts'

import type { CustomProviderCheck } from './custom-provider-probe.ts'
import type { CustomProvider, CustomProviderAgent, KeyStore } from './custom-provider.ts'

const KEY = /^\S{1,4096}$/u

const typedKey = (value: unknown) => {
  const raw = (value as { apiKey?: unknown }).apiKey

  return typeof raw === 'string' ? raw.trim() : ''
}

/** What the app sent, or a refusal coded apart from a failure to save it. */
function parseInput(value: unknown, provider: CustomProviderAgent): CustomProvider {
  try {
    const key = typedKey(value)

    if (key && !KEY.test(key)) throw new Error('Paste the whole API key.')

    return parseCustomProvider(value, provider)
  } catch (cause) {
    throw buildAtlasError(atlasErrorInfo(cause).message, 'custom_provider_invalid')
  }
}

/** Whether the stored key was saved for this endpoint's server: it is never sent to another. */
function keepsKey(userDir: string, provider: CustomProviderAgent, parsed: CustomProvider) {
  const saved = readCustomProviders(userDir)[provider]

  return Boolean(saved) && new URL(saved!.baseUrl).origin === new URL(parsed.baseUrl).origin
}

/** The typed key, or else the one stored for this server; empty where none is needed. */
async function keyFor(
  store: KeyStore,
  userDir: string,
  provider: CustomProviderAgent,
  parsed: CustomProvider,
  value: unknown,
): Promise<string> {
  const kept = keepsKey(userDir, provider, parsed)
  const key =
    typedKey(value) ||
    (kept && (await store.get(providerAccount(userDir, provider)).catch(() => null))) ||
    ''

  if (!key && !kept && !keyOptional(provider, parsed))
    throw buildAtlasError('Enter the API key.', 'custom_provider_key_required')

  return key
}

/** Tests a provider before it is saved, with the typed key or else the stored one. */
export async function checkCustomProvider(
  store: KeyStore,
  userDir: string,
  provider: unknown,
  value: unknown,
): Promise<CustomProviderCheck> {
  if (!isAgent(provider)) throw new Error('Unknown runtime.')
  const parsed = parseInput(value, provider)

  if (parsed.type === 'google-cloud') throw new Error('A Google Cloud project has no key to test.')
  const key = await keyFor(store, userDir, provider, parsed, value)

  if (!key && !keyOptional(provider, parsed))
    throw buildAtlasError('Enter the API key.', 'custom_provider_key_required')

  return checkWithKey(provider, parsed, key)
}

/** A refusal as the app shows it: coded, since the app shows no uncoded error. */
export const notSaved = (cause: unknown): never => {
  const { message, code } = atlasErrorInfo(cause)

  throw buildAtlasError(message, code ?? 'custom_provider_not_saved')
}

// A provider and its key are kept apart, so two saves at once could pair one's server with the
// other's key.
const inTurn = oneAtATime()

/**
 * Saves a provider, its key first: without a store to hold the key nothing is saved, since a
 * key is never kept beside its provider. An edit without a key keeps the stored one, as
 * long as it stays on the server that key was saved for.
 * Null removes both, the key first: a key the store will not delete keeps the provider listed,
 * so it is never shown as removed while its key stays behind. A key already gone is no error.
 */
export const saveCustomProvider = (
  store: KeyStore,
  userDir: string,
  provider: unknown,
  value: unknown,
): Promise<void> => inTurn(() => save(store, userDir, provider, value))

async function save(
  store: KeyStore,
  userDir: string,
  provider: unknown,
  value: unknown,
): Promise<void> {
  if (!isAgent(provider)) throw new Error('Unknown runtime.')
  if (value === null) {
    await store.delete(providerAccount(userDir, provider))
    writeCustomProvider(userDir, provider, null)

    return
  }
  const parsed = parseInput(value, provider)
  const account = providerAccount(userDir, provider)

  if (parsed.type === 'google-cloud') {
    googleCloudEnv(parsed) // Signed in to gcloud, or this says how.
    await store.delete(account).catch(() => {}) // A Gemini API key's.
    writeCustomProvider(userDir, provider, parsed)

    return
  }
  const key = await keyFor(store, userDir, provider, parsed, value)
  // Only Codex needs a particular API of a gateway: Azure's serves it.
  // An unreachable one may be saved: the gateway may simply not be running yet.
  const check =
    key && provider === 'codex' && !parsed.type && (await checkWithKey(provider, parsed, key))
  const reason = check && 'failure' in check && check.failure?.reason

  if (reason && reason !== 'key') throw new Error(CODEX_REFUSED[reason])

  if (typedKey(value)) {
    try {
      await store.set(account, key)
    } catch {
      throw new Error(
        `This computer has no secure credential store Nuphos can use, so the key was not saved.${
          process.platform === 'linux'
            ? '\n\nOn Linux, install and unlock a Secret Service keyring (GNOME Keyring or KWallet), then try again.'
            : ''
        }`,
      )
    }
  } else if (!keepsKey(userDir, provider, parsed)) {
    // The previous server's, which this one must not get.
    const saved = readCustomProviders(userDir)[provider]
    const deleted = store.delete(account)

    // One that needed no key may be on a computer with no store at all, as may the first one.
    await (saved && !keyOptional(provider, saved) ? deleted : deleted.catch(() => {}))
  }
  try {
    writeCustomProvider(userDir, provider, parsed)
  } catch (cause) {
    // The provider saved before stays, and must not get this one's key.
    if (typedKey(value)) await store.delete(account)
    throw cause
  }
}

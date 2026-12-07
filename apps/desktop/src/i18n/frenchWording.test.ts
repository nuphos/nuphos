import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

// The same English string reads the same in French on Desktop, iOS and Android.
const APPS = join(import.meta.dirname, '..', '..', '..')
const desktop: Record<string, string> = JSON.parse(
  readFileSync(join(APPS, 'desktop/src/i18n/locales/fr.json'), 'utf8'),
)
const ios: Record<string, { localizations?: { fr?: { stringUnit?: { value: string } } } }> =
  JSON.parse(readFileSync(join(APPS, 'ios/Shared/Localizable.xcstrings'), 'utf8')).strings
const android = (file: string) => readFileSync(join(APPS, 'android/app/src/main/res', file), 'utf8')

const iosFr = (key: string) => ios[key]?.localizations?.fr?.stringUnit?.value
const androidFr = (name: string) =>
  android('values-fr/strings_onboarding.xml').match(new RegExp(`name="${name}">([^<]*)<`))?.[1]

test('Inbox is "Boîte de réception" everywhere', () => {
  assert.equal(desktop.Inbox, 'Boîte de réception')
  assert.equal(iosFr('Inbox'), 'Boîte de réception')
  assert.equal(androidFr('onboarding_app_tab_inbox'), 'Boîte de réception')
})

test('Model settings is "Paramètres du modèle" on Desktop and iOS', () => {
  assert.equal(desktop['Model settings'], 'Paramètres du modèle')
  assert.equal(iosFr('Model settings'), 'Paramètres du modèle')
})

test('a runtime is an "environnement d’exécution" in iOS sentences', () => {
  assert.equal(iosFr('No runtimes'), 'Aucun environnement d’exécution')
  assert.equal(iosFr('Runtime setup'), 'Configuration de l’environnement d’exécution')
  assert.equal(
    iosFr('Runtime status unavailable'),
    'État de l’environnement d’exécution indisponible',
  )
})

test('"Answer {n} more" reads "Encore {n} à répondre" on Android too', () => {
  const plurals = android('values-fr/strings_chats.xml').match(
    /<plurals name="chats_question_answer_more">([\s\S]*?)<\/plurals>/,
  )?.[1]
  const items = [...(plurals ?? '').matchAll(/<item quantity="\w+">([^<]*)</g)].map((m) => m[1])

  assert.ok(items.length > 0)
  for (const item of items) assert.equal(item, 'Encore %1$d à répondre')
})

test('sentences name the Runtimes page by its French title', () => {
  const page = `la page ${desktop.Runtimes}`

  for (const key of [
    'The computer could not start. Delete it on the Runtimes page and try again.',
    'The computer has not started after 5 minutes. Delete it on the Runtimes page and try again.',
  ]) {
    assert.ok(desktop[key]?.includes(page), key)
    assert.ok(iosFr(key)?.includes(page), key)
  }
  for (const key of [
    'You can connect more runtimes later on the Runtimes page.',
    'You can manage runtimes any time on the Runtimes page.',
  ]) {
    assert.ok(desktop[key]?.includes(page), key)
  }
  assert.ok(
    desktop[
      'Or use your own gateway or a compatible API. You can change this later in Runtime details.'
    ]?.includes(desktop['Runtime details']),
  )
})

test('a runtime is an "environnement d’exécution" in Desktop sentences', () => {
  for (const key of [
    'Install this runtime to get started',
    'Local runtime detection is unavailable',
    'Local runtimes are disabled in development builds connected to Nuphos Cloud. This keeps the installed app’s connection active. You can continue to preview onboarding.',
    'No fallback runtime could take over',
    'No matching runtimes.',
    'No other runtime can take over.',
    'Runtime health',
    'Runtime setup skipped',
    '{item} is no longer shared with {computer}, so this runtime can’t sign in. Choose another token or sign in with Claude.',
  ]) {
    assert.match(desktop[key] ?? '', /environnements? d’exécution/, key)
    assert.doesNotMatch(desktop[key] ?? '', /runtime/i, key)
  }
})

test('French apostrophes are typographic', () => {
  assert.equal(desktop['Could not save reaction'], 'Impossible d’enregistrer la réaction')
})

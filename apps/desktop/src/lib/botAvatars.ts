// The faces an Agent without a pick derives its own from, in this order, which never changes:
// every client derives the same face from an ID. All other faces are data the backend serves.
export const DERIVED_BOT_AVATARS = [
  '01-vermeer-girl.svg',
  '02-leonardo.svg',
  '03-mona-lisa.svg',
  '04-venus.svg',
  '05-rembrandt.svg',
  '06-beethoven.svg',
  '07-ada.svg',
  '08-socrates.svg',
  '09-frida.svg',
  '10-van-gogh.svg',
  '11-mozart.svg',
  '12-newton.svg',
  '13-shakespeare.svg',
  '14-napoleon.svg',
  '15-cleopatra.svg',
  '16-athena.svg',
  '17-the-scream.svg',
  '18-american-gothic.svg',
  '19-the-fifer.svg',
  '20-son-of-man.svg',
  '21-the-milkmaid.svg',
  '22-lady-with-an-ermine.svg',
  '23-girl-with-peaches.svg',
  '24-the-blue-boy.svg',
  '25-infanta.svg',
  '26-the-swing.svg',
  '27-the-astronomer.svg',
  '28-the-sleeping-gypsy.svg',
] as const

export type BotAvatarFile = `${string}.svg`

/** What a face's name looks like, such as `05-rembrandt`. */
const FACE_NAME = /^\d{2}-[a-z0-9-]{1,40}$/

/** Whether `file` is shaped like a face's file, such as `05-rembrandt.svg`. */
export const isBotAvatarFile = (file: string): boolean =>
  FACE_NAME.test(file.slice(0, -4)) && file.endsWith('.svg')

/** The name an Agent stores when someone picks a character: the file without `.svg`. */
export function botAvatarName(file: BotAvatarFile): string {
  return file.slice(0, -4)
}

// Sentence case would lowercase a person's surname ("Van gogh").
const NAME_LABELS: Partial<Record<string, string>> = {
  '03-mona-lisa.svg': 'Mona Lisa',
  '10-van-gogh.svg': 'Van Gogh',
  '29-amelia-earhart.svg': 'Amelia Earhart',
  '30-christmas-napoleon.svg': 'Christmas Napoleon',
}

/** "22-lady-with-an-ermine.svg" → "Lady with an ermine"; people keep their capitals. */
export function botAvatarLabel(file: BotAvatarFile): string {
  const words = botAvatarName(file).slice(3).replaceAll('-', ' ')

  return NAME_LABELS[file] ?? words.charAt(0).toUpperCase() + words.slice(1)
}

export function derivedBotAvatar(agentId: string): BotAvatarFile {
  let hash = 2166136261

  for (const char of agentId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0

  return DERIVED_BOT_AVATARS[hash % DERIVED_BOT_AVATARS.length] ?? DERIVED_BOT_AVATARS[0]
}

/** The picked character when it names a face, else the one the ID selects. */
export function botAvatarFile(agentId: string, picked?: string | null): BotAvatarFile {
  return picked && FACE_NAME.test(picked) ? `${picked}.svg` : derivedBotAvatar(agentId)
}

/** Where the backend serves a face's picture; faces are data, not files in this app. */
export function botAvatarSrc(file: BotAvatarFile): string {
  const api = (globalThis.window as Window | undefined)?.api?.apiUrlSync()

  return `${api ? new URL(api).origin : ''}/bot-faces/${file}`
}

export function botAvatarUrl(agentId: string, picked?: string | null): string {
  return botAvatarSrc(botAvatarFile(agentId, picked))
}

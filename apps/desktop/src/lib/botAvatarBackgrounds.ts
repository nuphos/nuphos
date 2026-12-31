import { t } from '../i18n'

// The tints a Bot's character may sit on, as the backend stores them
// (apps/backend/src/lib/agent/bot-avatars.ts). `none` (or unset) is a white disc.
// A scene is an illustration in public/bot-avatar-backgrounds rather than a tint.
export const BOT_AVATAR_BACKGROUNDS = [
  'none',
  'sand',
  'peach',
  'rose',
  'lilac',
  'sky',
  'mint',
  'sage',
  'slate',
  'winter-grove',
] as const

/** The backgrounds drawn as an illustration, not painted with a theme token. */
const SCENES: ReadonlySet<BotAvatarBackground> = new Set(['winter-grove'])

export function botAvatarScene(name: string | null | undefined): string | undefined {
  const background = botAvatarBackground(name)

  return SCENES.has(background) ? `/bot-avatar-backgrounds/${background}.svg` : undefined
}

export type BotAvatarBackground = (typeof BOT_AVATAR_BACKGROUNDS)[number]

/** A stored tint as a picker value: unset or unknown to this build is None. */
export function botAvatarBackground(name: string | null | undefined): BotAvatarBackground {
  return BOT_AVATAR_BACKGROUNDS.find((known) => known === name) ?? 'none'
}

/**
 * The CSS `background` a tint or scene paints with; None, unset or a name this build doesn't
 * know is white.
 */
export function botAvatarBackgroundColor(name: string | null | undefined): string {
  const scene = botAvatarScene(name)
  const tint = botAvatarBackground(name)

  if (scene) return `url(${scene}) center / cover`

  return `rgb(var(--color-avatar-${tint === 'none' ? 'white' : tint}))`
}

export function botAvatarBackgroundLabel(name: BotAvatarBackground): string {
  return {
    none: t('White'),
    sand: t('Sand'),
    peach: t('Peach'),
    rose: t('Rose'),
    lilac: t('Lilac'),
    sky: t('Sky'),
    mint: t('Mint'),
    sage: t('Sage'),
    slate: t('Slate'),
    'winter-grove': t('Winter grove'),
  }[name]
}

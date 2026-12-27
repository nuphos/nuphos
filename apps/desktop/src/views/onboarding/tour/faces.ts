import { DERIVED_BOT_AVATARS, botAvatarName, botAvatarSrc } from '../../../lib/botAvatars'

/** The faces a Bot can start with, by name ("09-frida"). */
export const FACES = DERIVED_BOT_AVATARS.map(botAvatarName)

export const faceSrc = (face: string) => botAvatarSrc(`${face}.svg`)

/** A face for anyone who did not pick one; only for looks, so any spread will do. */
export function randomFace(): string {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1))

  return FACES[value % FACES.length] ?? FACES[0] ?? ''
}

import { t } from '../../i18n'

export const AVATAR_PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp']
// The crop dialog downsizes before upload, so this only guards against huge files.
const MAX_SOURCE_BYTES = 25 * 1024 * 1024

/** A photo the crop dialog can take, or the reason it cannot. Shared with the Bot face picker. */
export function validatePhoto(file: File): string | null {
  if (!AVATAR_PHOTO_TYPES.includes(file.type)) return t('Choose a PNG, JPEG or WebP image.')
  if (file.size > MAX_SOURCE_BYTES) return t('Choose an image under 25 MB.')

  return null
}

export function groupPhotoSrc(photo?: string): string | undefined {
  return photo && photo.length <= 64_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(photo)
    ? `data:image/webp;base64,${photo}`
    : undefined
}

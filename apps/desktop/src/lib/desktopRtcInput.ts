/** The part of a video box the picture fills, which `object-fit: contain` leaves bars around. */
export function pictureArea(
  box: { width: number; height: number },
  video: { width: number; height: number },
) {
  const scale = Math.min(box.width / video.width, box.height / video.height)
  const width = video.width * scale
  const height = video.height * scale

  return { scale, left: (box.width - width) / 2, top: (box.height - height) / 2, width, height }
}

/** Where on the remote screen a pointer at (x, y) inside the box is, or nothing over the bars. */
export function remotePoint(
  at: { x: number; y: number },
  box: { width: number; height: number },
  video: { width: number; height: number },
): { x: number; y: number } | undefined {
  if (!video.width || !video.height || !box.width || !box.height) return undefined
  const area = pictureArea(box, video)
  const x = (at.x - area.left) / area.scale
  const y = (at.y - area.top) / area.scale

  if (x < 0 || y < 0 || x >= video.width || y >= video.height) return undefined

  return { x: Math.floor(x), y: Math.floor(y) }
}

/** The browser numbers its buttons left, right, middle; RFB left, middle, right. */
export function rfbButtons(buttons: number): number {
  return (buttons & 1) | ((buttons & 4) >> 1) | ((buttons & 2) << 1)
}

const NAMED: Record<string, number> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Escape: 0xff1b,
  Delete: 0xffff,
  Home: 0xff50,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  Insert: 0xff63,
  Shift: 0xffe1,
  Control: 0xffe3,
  Alt: 0xffe9,
  Meta: 0xffeb,
  CapsLock: 0xffe5,
}

/** The X keysym for a key press, or nothing for a key this does not know. */
export function keysym(key: string): number | undefined {
  const named = NAMED[key]

  if (named) return named
  const function_ = /^F([1-9]|1[0-2])$/u.exec(key)

  if (function_) return 0xffbd + Number(function_[1])
  const code = key.codePointAt(0)

  // One character: a longer name is a key this does not know.
  if (code === undefined || String.fromCodePoint(code) !== key) return undefined

  // Latin-1 keysyms are the character codes; the rest are the code point past 0x01000000.
  return code < 0x100 ? code : 0x0100_0000 + code
}

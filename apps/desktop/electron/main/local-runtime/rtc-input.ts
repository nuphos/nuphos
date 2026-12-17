/** Largest screen coordinate or key code the RFB messages can carry. */
const MAX_COORD = 0xffff
const MAX_KEYSYM = 0xffff_ffff

const whole = (value: unknown, max: number): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : undefined

/**
 * The RFB message for one input event the viewer sent over the data channel, or nothing for
 * anything else. A pointer is `{"k":"p","x","y","b"}` and a key `{"k":"k","d","s"}`: the page
 * passes the viewer's text on as it came, so each field is checked here.
 */
export function rfbInput(text: string): Buffer | undefined {
  let event: null | { k?: unknown; x?: unknown; y?: unknown; b?: unknown; d?: unknown; s?: unknown }

  try {
    event = JSON.parse(text) as typeof event
  } catch {
    return undefined
  }
  if (!event) return undefined
  if (event.k === 'p') {
    const [x, y, mask] = [
      whole(event.x, MAX_COORD),
      whole(event.y, MAX_COORD),
      whole(event.b, 0xff),
    ]

    if (x === undefined || y === undefined || mask === undefined) return undefined
    const frame = Buffer.alloc(6)

    frame.writeUInt8(5, 0)
    frame.writeUInt8(mask, 1)
    frame.writeUInt16BE(x, 2)
    frame.writeUInt16BE(y, 4)

    return frame
  }
  const keysym = whole(event.s, MAX_KEYSYM)

  if (event.k !== 'k' || keysym === undefined || typeof event.d !== 'boolean') return undefined
  const frame = Buffer.alloc(8)

  frame.writeUInt8(4, 0)
  frame.writeUInt8(event.d ? 1 : 0, 1)
  frame.writeUInt32BE(keysym, 4)

  return frame
}

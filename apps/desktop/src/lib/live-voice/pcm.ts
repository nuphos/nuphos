/**
 * The Live API's audio, 16-bit little-endian PCM in base64, to and from the
 * Web Audio API's float samples.
 */

export function encodePcm16(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)

  samples.forEach((sample, i) => {
    const clamped = Math.max(-1, Math.min(1, sample))

    view.setInt16(i * 2, Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), true)
  })
  let binary = ''

  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))

  return btoa(binary)
}

export function decodePcm16(data: string): Float32Array<ArrayBuffer> {
  const binary = atob(data)
  const view = new DataView(new ArrayBuffer(binary.length - (binary.length % 2)))

  for (let i = 0; i < view.byteLength; i++) view.setUint8(i, binary.charCodeAt(i))

  return Float32Array.from(
    { length: view.byteLength / 2 },
    (_, i) => view.getInt16(i * 2, true) / 0x8000,
  )
}

/**
 * Gathers the 128-sample blocks an audio worklet hands over into chunks of `size`
 * samples, so the call sends a message every few dozen milliseconds, not hundreds.
 */
export function createChunker(size: number, onChunk: (chunk: Float32Array) => void) {
  let chunk = new Float32Array(size)
  let filled = 0

  return (block: Float32Array) => {
    for (let read = 0; read < block.length;) {
      const count = Math.min(size - filled, block.length - read)

      chunk.set(block.subarray(read, read + count), filled)
      filled += count
      read += count
      if (filled === size) {
        onChunk(chunk)
        chunk = new Float32Array(size)
        filled = 0
      }
    }
  }
}

export type PreviewTextMetadata = {
  messageId?: string
  phase?: 'commentary' | 'final_answer'
}

export type EmitText = (text: string, metadata?: PreviewTextMetadata) => void

export function commonPrefix(a: string, b: string): string {
  let length = 0

  while (length < a.length && a[length] === b[length]) length++

  return a.slice(0, length)
}

const sameOwner = (a?: PreviewTextMetadata, b?: PreviewTextMetadata) =>
  a?.messageId === b?.messageId && a?.phase === b?.phase

/** Which message each part of the text that is still held belongs to. */
export function textOwners(emit: EmitText) {
  let owners: { length: number; metadata?: PreviewTextMetadata }[] = []
  let sentOwner: PreviewTextMetadata | undefined

  return {
    add(length: number, metadata?: PreviewTextMetadata) {
      const previous = owners.at(-1)

      if (length === 0) return
      if (previous && sameOwner(previous.metadata, metadata)) previous.length += length
      else owners.push({ length, metadata })
    },
    /** Sends the first held text, each part under its own message. */
    consume(value: string, remember = true) {
      let from = 0

      while (from < value.length) {
        const owner = owners[0]
        const length = Math.min(owner?.length ?? value.length, value.length - from)

        emit(value.slice(from, from + length), owner?.metadata)
        if (remember) sentOwner = owner?.metadata
        from += length
        if (owner) {
          owner.length -= length
          if (owner.length === 0) owners.shift()
        }
      }
    },
    replace(length: number, borrowedContext = false) {
      const first = owners[0]?.metadata
      const same =
        owners.every((owner) => sameOwner(owner.metadata, first)) &&
        (!borrowedContext || sameOwner(sentOwner, first))

      // Mixed redacted text stays unphased; no source-message classification is guessed.
      owners = length ? [{ length, metadata: same ? first : undefined }] : []
    },
  }
}

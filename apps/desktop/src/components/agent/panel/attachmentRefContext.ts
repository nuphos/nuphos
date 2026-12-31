import { createContext, useContext, useEffect } from 'react'

import type { RefKey } from './attachmentRefs'

export type RefTarget = { url?: string; video: boolean; open: () => void }

export type AttachmentRefs = {
  /** The key of a file, by the upload it came in (`groupId`) and its name. */
  keyOf: (source: string, fileName: string) => RefKey | undefined
  referenced: ReadonlySet<RefKey>
  targets: ReadonlyMap<RefKey, RefTarget>
  register: (key: RefKey, target: RefTarget) => () => void
  active: RefKey | null
  setActive: (key: RefKey | null) => void
}

export const AttachmentRefsContext = createContext<AttachmentRefs | null>(null)

export const useAttachmentRefs = () => useContext(AttachmentRefsContext)

/** Lets the message's chips find this tile. */
export function useRefTarget(
  key: RefKey | undefined,
  url: string | undefined,
  video: boolean,
  open: () => void,
) {
  const register = useAttachmentRefs()?.register

  useEffect(() => {
    if (!register || !key) return

    return register(key, { url, video, open })
    // `open` is a new function each render and only ever opens the same tile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [register, key, url, video])
}

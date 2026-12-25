import { useEffect, useState } from 'react'

import { api } from '../../../api'

import { refKind } from './attachmentRefs'

/** A still and the length of each attached video, keyed by path. */
export function useVideoInfo(filePaths: string[]) {
  const [videoInfo, setVideoInfo] = useState<Record<string, { url?: string; duration?: number }>>(
    {},
  )

  useEffect(() => {
    const missing = filePaths.filter((p) => refKind(p) === 'video' && !(p in videoInfo))

    if (missing.length === 0) return
    let cancelled = false

    void (async () => {
      for (const p of missing) {
        // The last result restarted the effect, which reads what is left.
        if (cancelled) return
        // A failed read just leaves the tile without a picture or a time.
        const info = await api.readVideoAttachment(p).catch(() => ({}))

        if (!cancelled) setVideoInfo((prev) => ({ ...prev, [p]: info }))
      }
    })()

    return () => {
      cancelled = true
    }
  }, [filePaths, videoInfo])

  return videoInfo
}

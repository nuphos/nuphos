import { useCallback, useEffect, useRef, useState } from 'react'

import { meterStream } from '../../components/agent/panel/useVoiceDictation'
import {
  appendLevel,
  openMicrophone,
  recordingMimeType,
} from '../../components/agent/panel/voiceDictation'

/** Point and Ask keeps questions short: a take stops itself at two minutes. */
export const POINT_MAX_MS = 2 * 60 * 1000

/**
 * One spoken question: `record()` resolves with the recording once `stop(true)` ends it, or
 * at the cap, and with null when `stop(false)` drops it, the permission prompt included.
 * It throws when the microphone won't start.
 */
export function usePointRecorder() {
  const [levels, setLevels] = useState<number[]>([])
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const dropped = useRef(false)
  const active = useRef<((keep: boolean) => void) | null>(null)

  const stop = useCallback((keep: boolean) => {
    dropped.current = !keep
    active.current?.(keep)
  }, [])

  const record = useCallback(async (): Promise<Blob | null> => {
    dropped.current = false
    const stream = await openMicrophone(
      () => navigator.mediaDevices.getUserMedia({ audio: true }),
      () => dropped.current,
    )

    if (!stream) return null
    const mimeType = recordingMimeType((type) => MediaRecorder.isTypeSupported(type))
    let recorder: MediaRecorder

    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    } catch (cause) {
      for (const track of stream.getTracks()) track.stop()
      throw cause
    }
    const chunks: Blob[] = []
    let stopMeter = () => {
      // No meter to stop.
    }

    setLevels([])
    try {
      stopMeter = meterStream(stream, (level) => setLevels((prev) => appendLevel(prev, level)))
    } catch {
      // The waveform stays flat; the recording itself is unaffected.
    }

    return new Promise((resolve) => {
      let keep = false

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data)
      }
      recorder.onstop = () => {
        stopMeter()
        for (const track of stream.getTracks()) track.stop()
        active.current = null
        setStartedAt(null)
        const type = recorder.mimeType || (mimeType ?? 'audio/webm')

        resolve(keep && chunks.length > 0 ? new Blob(chunks, { type }) : null)
      }
      active.current = (kept) => {
        keep = kept
        if (recorder.state === 'recording') recorder.stop()
      }
      recorder.start(1000)
      setNow(Date.now())
      setStartedAt(Date.now())
    })
  }, [])

  // The timer, and the cap that ends a take left running.
  useEffect(() => {
    if (startedAt === null) return
    const id = setInterval(() => {
      setNow(Date.now())
      if (Date.now() - startedAt >= POINT_MAX_MS) stop(true)
    }, 250)

    return () => clearInterval(id)
  }, [startedAt, stop])

  useEffect(() => () => stop(false), [stop])

  return { levels, elapsedMs: startedAt === null ? 0 : now - startedAt, record, stop }
}

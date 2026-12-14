import { createChunker, decodePcm16, encodePcm16 } from './pcm.ts'
import { INPUT_RATE, OUTPUT_RATE } from './protocol.ts'

/** 40 ms of microphone audio per message. */
const CHUNK_SAMPLES = INPUT_RATE / 25

// Hands each block of microphone samples to the page. It writes no output, so the
// node can sit in front of the destination, which keeps the graph pulling it.
const CAPTURE_WORKLET = `registerProcessor('nuphos-live-capture', class extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) this.port.postMessage(channel.slice())
    return true
  }
})`

type PlaybackContext = Pick<
  BaseAudioContext,
  'currentTime' | 'destination' | 'createBuffer' | 'createBufferSource'
>

/** Plays the model's audio back to back, and drops what is queued when the caller interrupts. */
export function createPlayer(context: PlaybackContext) {
  const queued = new Set<AudioBufferSourceNode>()
  let next = 0

  return {
    play(samples: Float32Array<ArrayBuffer>) {
      if (!samples.length) return
      const buffer = context.createBuffer(1, samples.length, OUTPUT_RATE)
      const source = context.createBufferSource()

      buffer.copyToChannel(samples, 0)
      source.buffer = buffer
      source.connect(context.destination)
      source.onended = () => queued.delete(source)
      next = Math.max(next, context.currentTime)
      source.start(next)
      next += buffer.duration
      queued.add(source)
    },
    interrupt() {
      for (const source of queued) source.stop()
      queued.clear()
      next = 0
    },
  }
}

/**
 * The microphone at the Live API's input rate, handed to `onAudio` as base64 PCM,
 * and a player for the model's audio. Echo cancellation keeps the model from
 * hearing itself through the speakers.
 */
export async function startLiveAudio(onAudio: (data: string) => void) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })
  // The browser resamples the microphone to the context's rate.
  const capture = new AudioContext({ sampleRate: INPUT_RATE })
  const playback = new AudioContext({ sampleRate: OUTPUT_RATE })
  const close = () => {
    for (const track of stream.getTracks()) track.stop()
    for (const context of [capture, playback])
      context.close().catch(() => {
        // Already closed.
      })
  }

  try {
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }))

    try {
      await capture.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    const node = new AudioWorkletNode(capture, 'nuphos-live-capture')
    const chunk = createChunker(CHUNK_SAMPLES, (samples) => onAudio(encodePcm16(samples)))

    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => chunk(data)
    capture.createMediaStreamSource(stream).connect(node)
    node.connect(capture.destination)
  } catch (error) {
    close()
    throw error
  }
  const player = createPlayer(playback)

  return {
    play: (data: string) => player.play(decodePcm16(data)),
    interrupt: () => player.interrupt(),
    close,
  }
}

import { levelFromSamples } from '../../components/agent/panel/voiceDictation.ts'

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

/**
 * Plays the model's audio back to back into `output`, and drops what is queued when the
 * caller interrupts.
 */
export function createPlayer(context: PlaybackContext, output: AudioNode = context.destination) {
  const queued = new Set<AudioBufferSourceNode>()
  let next = 0

  return {
    play(samples: Float32Array<ArrayBuffer>) {
      if (!samples.length) return
      const buffer = context.createBuffer(1, samples.length, OUTPUT_RATE)
      const source = context.createBufferSource()

      buffer.copyToChannel(samples, 0)
      source.buffer = buffer
      source.connect(output)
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

/** The level of what passes `analyser` now, from 0 to 1, as the dictation waveform reads it. */
function levelOf(analyser: AnalyserNode, samples: Uint8Array<ArrayBuffer>) {
  analyser.getByteTimeDomainData(samples)

  return levelFromSamples(samples)
}

/**
 * The microphone at the Live API's input rate, handed to `onAudio` as base64 PCM,
 * and a player for the model's audio. Echo cancellation keeps the model from
 * hearing itself through the speakers. `levels` reads both sides for a waveform.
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
  const input = capture.createAnalyser()
  const output = playback.createAnalyser()
  const samples = new Uint8Array(input.fftSize)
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
    const microphone = capture.createMediaStreamSource(stream)

    microphone.connect(node)
    microphone.connect(input)
    node.connect(capture.destination)
  } catch (error) {
    close()
    throw error
  }
  output.connect(playback.destination)
  const player = createPlayer(playback, output)

  return {
    play: (data: string) => player.play(decodePcm16(data)),
    interrupt: () => player.interrupt(),
    levels: () => ({ input: levelOf(input, samples), output: levelOf(output, samples) }),
    close,
  }
}

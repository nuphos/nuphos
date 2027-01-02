import { join } from 'node:path'

import { samplingProfilerStackTraces, startSamplingProfiler } from 'bun:jsc'

const BACKEND_ROOT = `${join(import.meta.dir, '../..')}/`
const MAX_STACKS = 5
const MAX_FRAMES = 10
// A computed property name can hold any value; only what reads as code is logged.
const CODE_NAME = /^[\w$#.<>() ]{1,80}$/

export type Frame = { name: string; line: number; sourceURL?: string; category: string }
export type Trace = { frames: Frame[] }

// Missing from bun-types. Each call empties the buffer.
declare module 'bun:jsc' {
  function samplingProfilerStackTraces(): { traces: Trace[] }
}

function frameName({ name, category }: Frame): string {
  // A RegExp frame is named after its source, which can be built from input.
  if (category === 'RegExp') return '(regexp)'

  return CODE_NAME.test(name) ? name : '(anonymous)'
}

function frameText(frame: Frame): string {
  const path = frame.sourceURL ?? ''

  // Native frames have no file; a URL that is not a file path could carry content.
  if (!path.startsWith('/')) return frameName(frame)
  const file = path.includes('/node_modules/')
    ? path.slice(path.lastIndexOf('/node_modules/') + '/node_modules/'.length)
    : path.replace(BACKEND_ROOT, '')

  return `${frameName(frame)} (${file}:${String(frame.line)})`
}

function takeSamples(): Trace[] {
  return samplingProfilerStackTraces().traces
}

/** The most sampled stacks, innermost frame first, each prefixed with its sample count. */
export function topStacks(traces: Trace[]): string[] {
  const counts = new Map<string, number>()

  for (const { frames } of traces) {
    const stack = frames.slice(0, MAX_FRAMES).map(frameText).join(' < ')

    counts.set(stack, (counts.get(stack) ?? 0) + 1)
  }

  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_STACKS)
    .map(([stack, count]) => `${String(count)}x ${stack}`)
}

/**
 * Starts JavaScriptCore's sampling profiler, which runs on its own thread and so
 * sees a blocked loop. Each call of the returned function takes the samples
 * recorded since the previous one.
 */
export function startStackSampler(): () => Trace[] {
  startSamplingProfiler()
  takeSamples()

  return takeSamples
}

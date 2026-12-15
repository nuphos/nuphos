import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

// Point and Ask's picture of what the pointer is over, from the bundled point-helper
// (local-runtime/point-helper.swift). One call per picture: no process to keep alive.

export type PointRect = { x: number; y: number; width: number; height: number }

export type PointWindow = { app: string; bundleId: string | null; title: string; bounds: PointRect }

export type PointSnapshot = {
  ok: true
  /** A JPEG directly inside the directory the snapshot was asked to write to. */
  file: string
  width: number
  height: number
  display: PointRect
  point: { x: number; y: number }
  window: PointWindow | null
}

export type PointSnapshotResult =
  PointSnapshot | { ok: false; error: 'no-screen-access' | 'no-display' | 'failed' }

type Execute = (
  file: string,
  args: string[],
  options: { timeout: number },
) => Promise<{ stdout: string }>

const TIMEOUT_MS = 5_000
const FILE = /^point-\d+\.jpg$/

const FAILED = { ok: false, error: 'failed' } as const

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const isRect = (value: unknown): value is PointRect =>
  isObject(value) && [value.x, value.y, value.width, value.height].every(isNumber)

const isPoint = (value: unknown): value is { x: number; y: number } =>
  isObject(value) && isNumber(value.x) && isNumber(value.y)

const isWindow = (value: unknown): value is PointWindow =>
  isObject(value) &&
  typeof value.app === 'string' &&
  (value.bundleId === null || typeof value.bundleId === 'string') &&
  typeof value.title === 'string' &&
  isRect(value.bounds)

/** The JPEG the helper wrote, only when it is a point-<n>.jpg directly inside dir. */
async function ownPicture(file: unknown, dir: string) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !FILE.test(path.basename(file))) {
    return null
  }
  const [real, realDir] = await Promise.all([realpath(file), realpath(dir)]).catch(() => [])

  return real && path.dirname(real) === realDir && FILE.test(path.basename(real)) ? real : null
}

/** Reads the helper's one JSON line; anything it does not promise is a failure. */
export async function readSnapshot(stdout: string, dir: string): Promise<PointSnapshotResult> {
  let reply: unknown = null

  try {
    reply = JSON.parse(stdout)
  } catch {
    // Not the line the helper promises.
  }
  if (!isObject(reply) || reply.v !== 1) return FAILED
  if (reply.ok === false) {
    return reply.error === 'no-screen-access' || reply.error === 'no-display'
      ? { ok: false, error: reply.error }
      : FAILED
  }
  const { width, height, display, point, window } = reply
  const file = await ownPicture(reply.file, dir)

  if (
    reply.ok !== true ||
    !file ||
    !isNumber(width) ||
    !isNumber(height) ||
    !isRect(display) ||
    !isPoint(point) ||
    !(window === null || isWindow(window))
  ) {
    return FAILED
  }

  return { ok: true, file, width, height, display, point: { x: point.x, y: point.y }, window }
}

/**
 * Pictures the display under point (global display points, as Electron's screen module gives
 * them) into dir, which the caller owns. devFake pictures a fixed display instead.
 */
export async function pointSnapshot(
  bundleRoot: string,
  dir: string,
  point: { x: number; y: number },
  { devFake = false, execute = promisify(execFile) }: { devFake?: boolean; execute?: Execute } = {},
): Promise<PointSnapshotResult> {
  const args = ['snapshot', '--x', String(point.x), '--y', String(point.y), '--out', dir]

  try {
    const { stdout } = await execute(
      path.join(bundleRoot, 'point-helper'),
      devFake ? [...args, '--dev-fake'] : args,
      { timeout: TIMEOUT_MS },
    )

    return await readSnapshot(stdout, dir)
  } catch (error) {
    console.warn('point-helper failed:', error)

    return FAILED
  }
}

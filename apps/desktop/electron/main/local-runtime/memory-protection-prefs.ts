// Preferences and tunnel request handling for host memory protection.
// Enabled by default on every computer; stopping all Docker containers is off unless chosen.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type MemoryProtectionPreferences = { enabled: boolean; stopDocker: boolean }

export const defaultMemoryProtection = (): MemoryProtectionPreferences => ({
  enabled: true,
  stopDocker: false,
})

export const memoryProtectionFile = (dir: string) => path.join(dir, 'memory-protection.json')

export function parseMemoryProtection(value: unknown): MemoryProtectionPreferences {
  const raw =
    typeof value === 'object' && value !== null
      ? (value as { enabled?: unknown; stopDocker?: unknown })
      : null

  if (typeof raw?.enabled !== 'boolean') throw new Error('Invalid memory protection preferences')
  if (raw.stopDocker !== undefined && typeof raw.stopDocker !== 'boolean')
    throw new Error('Invalid memory protection preferences')

  return { enabled: raw.enabled, stopDocker: raw.stopDocker ?? false }
}

export function readMemoryProtection(dir: string): MemoryProtectionPreferences {
  try {
    return parseMemoryProtection(JSON.parse(readFileSync(memoryProtectionFile(dir), 'utf8')))
  } catch {
    return defaultMemoryProtection()
  }
}

export function writeMemoryProtection(dir: string, value: unknown): MemoryProtectionPreferences {
  const next = parseMemoryProtection(value)

  mkdirSync(dir, { recursive: true })
  writeFileSync(memoryProtectionFile(dir), JSON.stringify(next))

  return next
}

export function withMemoryProtection<S extends object>(
  status: () => S,
  instances: ((request: unknown) => Promise<unknown>) | undefined,
  prefs: {
    read: () => MemoryProtectionPreferences
    write: (value: unknown) => MemoryProtectionPreferences
  },
  changed?: () => void,
): [
  () => S & { memoryProtection: MemoryProtectionPreferences },
  (request: unknown) => Promise<unknown>,
] {
  const handle = (request: unknown): Promise<unknown> => {
    const req = (request ?? {}) as { method?: unknown; enabled?: unknown; stopDocker?: unknown }

    if (req.method !== 'memoryProtection')
      return instances?.(request) ?? Promise.reject(new Error('Instance management unavailable'))
    try {
      const next = prefs.write({ enabled: req.enabled, stopDocker: req.stopDocker })

      changed?.()

      return Promise.resolve(next)
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  return [() => ({ ...status(), memoryProtection: prefs.read() }), handle]
}

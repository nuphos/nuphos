import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import {
  defaultDeviceLabel,
  parseDeviceIdentity,
  readMachineKey,
  stableDeviceId,
} from '../device-identity-core.ts'

import type { DeviceIdentity } from '../device-identity-core.ts'

/** Who this computer is to Nuphos while `nuphos agent` runs it, made on its first run. */
export function cliDeviceIdentity(dataDir: string): DeviceIdentity {
  const file = path.join(dataDir, 'device-identity.json')

  try {
    const saved = parseDeviceIdentity(readFileSync(file, 'utf8'))

    if (saved) return saved
  } catch {
    // None yet.
  }
  const key = readMachineKey()
  const identity = {
    deviceId: key ? stableDeviceId(key, 'cli') : randomUUID(),
    label: defaultDeviceLabel(),
    createdAt: new Date().toISOString(),
  }

  mkdirSync(dataDir, { recursive: true })
  writeFileSync(file, JSON.stringify(identity), { mode: 0o600 })

  return identity
}

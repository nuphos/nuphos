import { AppError } from '@/lib/errors'
import { deviceAccessDeps } from './box-access'
import type { DeviceAccessDeps } from './box-access'
import { z } from 'zod'

import { tunnelBus } from './local-runtime/bus'
import { runtimePresenceStore } from './local-runtime/presence'
import { DeviceRuntimeSocket, UNSUPPORTED_CLOSE_CODE } from './local-runtime/socket'
import { requireDeviceUse } from './manage-access'

import type { DeviceRuntimeSocketDeps } from './local-runtime/socket'
import type { EncryptedTurn } from '@/lib/team-encryption'

export const LOCAL_EXEC_DISPATCH_TIMEOUT_MS = 40_000
// 1 MiB of output each; sealed, its UTF-8 in base64 is up to four times as long.
const output = z.string().max(4 * 1024 * 1024 + 1024)
const resultSchema = z.object({
  stdout: output,
  stderr: output,
  exitCode: z.number().int(),
})

export type LocalExecDispatchOutcome =
  | { status: 'ok'; result: z.infer<typeof resultSchema> }
  | { status: 'timeout' }
  | { status: 'device_disconnected' }
  | { status: 'unsupported' }

/** One command and result on the existing device tunnel; no second presence
 * connection, result POST, Redis result key, or polling loop. */
export async function dispatchLocalExec(
  userId: string,
  deviceId: string,
  command: string,
  options: {
    teamId: string
    timeoutMs?: number
    deps?: DeviceRuntimeSocketDeps
    access?: DeviceAccessDeps
    purpose?: 'exec' | 'terminal'
    /** The encrypted conversation `command` is sealed for. */
    e2e?: EncryptedTurn
  },
): Promise<LocalExecDispatchOutcome> {
  const access = options.access ?? deviceAccessDeps

  if (!(await access.role(userId, options.teamId)))
    throw new AppError(404, 'device_not_found', 'Device is not available')
  const purpose = options.purpose ?? 'exec'
  const device = await requireDeviceUse(userId, options.teamId, deviceId, access)

  if (!device.allowLocalExec) throw new AppError(404, 'device_not_found', 'Device is not available')
  const socket = new DeviceRuntimeSocket(
    {
      userId: device.userId,
      actorId: userId,
      deviceId,
      teamId: options.teamId,
      purpose,
      e2e: options.e2e,
    },
    options.deps ?? { bus: tunnelBus(), presence: runtimePresenceStore() },
  )

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (outcome: LocalExecDispatchOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.close()
      resolve(outcome)
    }
    const timer = setTimeout(() => {
      finish({ status: 'timeout' })
    }, options.timeoutMs ?? LOCAL_EXEC_DISPATCH_TIMEOUT_MS)

    socket.addEventListener('open', () => {
      socket.send(command)
    })
    socket.addEventListener('close', (event) => {
      finish({
        status: event.code === UNSUPPORTED_CLOSE_CODE ? 'unsupported' : 'device_disconnected',
      })
    })
    socket.addEventListener('message', (event) => {
      if (settled) return
      try {
        const result = resultSchema.parse(JSON.parse(String(event.data)))

        finish({ status: 'ok', result })
      } catch (error) {
        settled = true
        clearTimeout(timer)
        socket.close()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    void socket.connect()
  })
}

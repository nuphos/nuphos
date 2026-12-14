import { describe, expect, test } from 'bun:test'

import { setComputerAutoInstall, setComputerMemoryProtection } from './computer-app-update'

import type { ComputerAutoInstallDeps, ComputerMemoryProtectionDeps } from './computer-app-update'

describe('computer automatic updates', () => {
  function autoDeps(over: Partial<ComputerAutoInstallDeps> = {}) {
    const sent: unknown[] = []
    const value: ComputerAutoInstallDeps = {
      // Only someone who manages box-1; its host reports under its transport owner.
      manage: async (actorId, _teamId, deviceId) => {
        if (actorId !== 'admin' || deviceId !== 'box-1') throw new Error('not found')

        return { userId: 'transport' }
      },
      online: async () => true,
      set: async (target, enabled) => {
        sent.push([target, enabled])

        return { enabled }
      },
      remember: async (userId, deviceId, enabled) => {
        sent.push(['remember', userId, deviceId, enabled])
      },
      ...over,
    }

    return { value, sent }
  }

  test('whoever manages a computer turns its automatic updates off, on the computer', async () => {
    const { value, sent } = autoDeps()

    expect(await setComputerAutoInstall('t1', 'admin', 'box-1', false, value)).toEqual({
      enabled: false,
    })
    expect(sent).toEqual([
      [{ userId: 'transport', actorId: 'admin', deviceId: 'box-1', teamId: 't1' }, false],
      // Noted for its card while it is offline: what the computer answered.
      ['remember', 'transport', 'box-1', false],
    ])
  })

  test('nobody else can, and an offline computer is refused', async () => {
    const { value, sent } = autoDeps()

    await expect(setComputerAutoInstall('t1', 'member', 'box-1', false, value)).rejects.toThrow()
    await expect(
      setComputerAutoInstall('t1', 'admin', 'box-1', false, {
        ...value,
        online: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'runtime_offline' })
    expect(sent).toEqual([])
  })

  test('whoever manages a computer updates memory protection, and offline is refused', async () => {
    const sent: unknown[] = []
    const value: ComputerMemoryProtectionDeps = {
      manage: async (actorId, _teamId, deviceId) => {
        if (actorId !== 'admin' || deviceId !== 'box-1') throw new Error('not found')

        return { userId: 'transport' }
      },
      online: async () => true,
      set: async (target, prefs) => {
        sent.push([target, prefs])

        return prefs
      },
      remember: async (userId, deviceId, prefs) => {
        sent.push(['remember', userId, deviceId, prefs])
      },
    }
    const next = { enabled: true, stopDocker: false }

    expect(await setComputerMemoryProtection('t1', 'admin', 'box-1', next, value)).toEqual(next)
    expect(sent).toEqual([
      [{ userId: 'transport', actorId: 'admin', deviceId: 'box-1', teamId: 't1' }, next],
      ['remember', 'transport', 'box-1', next],
    ])
    await expect(
      setComputerMemoryProtection('t1', 'member', 'box-1', next, value),
    ).rejects.toThrow()
    await expect(
      setComputerMemoryProtection('t1', 'admin', 'box-1', next, {
        ...value,
        online: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'runtime_offline' })
  })
})

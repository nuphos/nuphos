import { describe, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'

import { addComputerToVault, offerComputerKey } from './vault-computer'

import type { VaultComputerDeps } from './vault-computer'

// Run with: cd apps/backend && bun test src/lib/vault-computer.test.ts

const KEY = Buffer.alloc(32, 7).toString('base64')

function deps(overrides: Partial<VaultComputerDeps> = {}) {
  const calls = { commands: [] as string[], added: [] as unknown[] }
  const value: VaultComputerDeps = {
    computer: async (actorId) => {
      if (actorId !== 'aaaaaaaaaaaaaaaaaaaaaaaa')
        throw new AppError(403, 'device_manage_required', 'no')

      return { userId: 'owner', deviceId: 'box-1', label: 'Build box' }
    },
    run: async (_actor, _team, _device, command) => {
      calls.commands.push(command)

      return { status: 'ok', result: { stdout: `${KEY}\n`, stderr: '', exitCode: 0 } }
    },
    addVaultDevice: async (...args) => {
      calls.added.push(args)

      return {
        id: 'd1',
        name: 'Build box',
        publicKey: KEY,
        state: 'pending',
        computer: true,
        createdAt: '',
      }
    },
    ownerKey: async () => null,
    ...overrides,
  }

  return { value, calls }
}

const actor = 'aaaaaaaaaaaaaaaaaaaaaaaa'

describe('addComputerToVault', () => {
  test('the computer makes the key; only its public key is registered, linked to it', async () => {
    const { value, calls } = deps()

    expect(await addComputerToVault(actor, 't1', 'box-1', value)).toMatchObject({
      state: 'pending',
    })
    expect(calls.commands).toEqual([`nuphos vault keygen --user ${actor}`])
    expect(calls.added).toEqual([[actor, 'Build box', KEY, { userId: 'owner', deviceId: 'box-1' }]])
  })

  test('Desktop runs no command: the key its owner approved for it is offered', async () => {
    const own = Buffer.alloc(32, 9).toString('base64')
    const asked: unknown[] = []
    const { value, calls } = deps({
      ownerKey: async (computer) => {
        asked.push(computer)

        return own
      },
    })

    await addComputerToVault(actor, 't1', 'box-1', value)
    expect(asked).toEqual([{ userId: 'owner', deviceId: 'box-1' }])
    expect(calls.commands).toEqual([])
    expect(calls.added).toEqual([[actor, 'Build box', own, { userId: 'owner', deviceId: 'box-1' }]])
  })

  test('a long computer name is cut to what a vault device name holds', async () => {
    const { value, calls } = deps({
      computer: async () => ({ userId: 'owner', deviceId: 'box-1', label: `  ${'x'.repeat(80)}` }),
    })

    await addComputerToVault(actor, 't1', 'box-1', value)
    expect((calls.added[0] as string[])[1]).toBe('x'.repeat(64))
  })

  test('a blank computer name falls back to its device id', async () => {
    const { value, calls } = deps({
      computer: async () => ({ userId: 'owner', deviceId: 'box-1', label: '   ' }),
    })

    await addComputerToVault(actor, 't1', 'box-1', value)
    expect((calls.added[0] as string[])[1]).toBe('box-1')
  })

  test('a user id that could read as an option never reaches the shell', async () => {
    const { value, calls } = deps({
      computer: async () => ({ userId: 'owner', deviceId: 'box-1', label: 'Build box' }),
    })

    expect(await addComputerToVault('-rf', 't1', 'box-1', value).catch((e) => e.status)).toBe(400)
    expect(calls.commands).toEqual([])
  })

  test('nothing runs for someone who may not run commands there', async () => {
    const denied = deps()

    await expect(
      addComputerToVault('bbbbbbbbbbbbbbbbbbbbbbbb', 't1', 'box-1', denied.value),
    ).rejects.toMatchObject({ status: 403 })
    expect(denied.calls.commands).toEqual([])
  })

  test('an offline computer, an old CLI or a malformed key registers nothing', async () => {
    for (const run of [
      async () => ({ status: 'device_disconnected' as const }),
      async () => ({
        status: 'ok' as const,
        result: { stdout: '', stderr: 'unrecognized subcommand', exitCode: 2 },
      }),
      async () => ({
        status: 'ok' as const,
        result: { stdout: 'not a key', stderr: '', exitCode: 0 },
      }),
    ]) {
      const { value, calls } = deps({ run })

      expect(await addComputerToVault(actor, 't1', 'box-1', value).catch((e) => e.status)).toBe(409)
      expect(calls.added).toEqual([])
    }
  })
  test('a computer whose Nuphos CLI cannot make a key is told about that CLI', async () => {
    const { value } = deps({
      run: async () => ({
        status: 'ok' as const,
        result: { stdout: '', stderr: "unrecognized subcommand 'vault'", exitCode: 2 },
      }),
    })

    // Its Nuphos Desktop may be up to date: the message names the CLI that made no key.
    expect(await addComputerToVault(actor, 't1', 'box-1', value).catch((e) => e.message)).toBe(
      'The computer could not make a vault key with `nuphos vault keygen`. Install or update the Nuphos CLI on it, then retry.',
    )
  })
})

describe('offerComputerKey', () => {
  test("a computer that joined waits in its owner's vault, linked to it", async () => {
    const added: unknown[] = []
    const device = await offerComputerKey(
      { userId: 'owner', deviceId: 'mac-1', label: 'Studio Mac' },
      KEY,
      {
        addVaultDevice: async (...args) => {
          added.push(args)

          return {
            id: 'd1',
            name: 'Studio Mac',
            publicKey: KEY,
            state: 'pending',
            computer: true,
            createdAt: '',
          }
        },
      },
    )

    expect(device).toMatchObject({ state: 'pending' })
    expect(added).toEqual([['owner', 'Studio Mac', KEY, { userId: 'owner', deviceId: 'mac-1' }]])
  })
})

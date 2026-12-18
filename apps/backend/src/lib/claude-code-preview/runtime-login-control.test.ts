import { describe, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'

import { OpenAbRpcError } from './openab-acp-errors'
import { OpenAbAcpLifecycle } from './openab-acp-lifecycle'
import {
  acquireStarting,
  driveControlRuntimeLogin,
  LOGIN_FAILED,
  localAgentNotInstalled,
} from './runtime-login-control'

import type { RuntimeLoginFrame } from './runtime-login-step'
import type { RuntimeLoginDoc } from './runtime-login-store'

const doc = { attemptId: 'attempt-1', teamId: 'team', runtimeId: 'runtime' } as RuntimeLoginDoc
const device = {
  type: 'device' as const,
  verificationUri: 'https://auth.openai.com/codex/device',
  userCode: 'ABCD-EFGH',
}

/** A runtime that answers the call at once and reports the command's end as a frame. */
function runtime(script: {
  frames?: unknown[]
  exitCode?: number
  hold?: PromiseWithResolvers<void>
}) {
  const cancelled: string[] = []
  let deliver: ((frame: unknown) => void) | undefined

  return {
    cancelled,
    client: {
      onRuntimeLoginFrame: (attemptId: string, handler: (frame: unknown) => void) => {
        expect(attemptId).toBe(doc.attemptId)
        deliver = handler

        return () => {
          deliver = undefined
        }
      },
      cancelRuntimeLogin: (attemptId: string) => {
        cancelled.push(attemptId)
        script.hold?.resolve()

        return Promise.resolve({ cancelled: true })
      },
      runtimeLogin: (): Promise<Record<string, unknown>> => {
        void (async () => {
          await Promise.resolve()
          for (const frame of script.frames ?? []) deliver?.(frame)
          if (script.hold) {
            await script.hold.promise
            // A runtime whose sign-in was abandoned can still print its last frame.
            deliver?.({ type: 'authenticated' })
          }
          deliver?.({ type: 'exited', exitCode: script.exitCode ?? 0 })
        })()

        return Promise.resolve({ started: true })
      },
    },
  }
}

test('the device code crosses the wire and the credential does not', async () => {
  const frames: RuntimeLoginFrame[] = []
  const { client } = runtime({ frames: [device, { type: 'authenticated' }] })

  await driveControlRuntimeLogin(
    client,
    (frame) => frames.push(frame),
    new AbortController().signal,
    doc,
  )
  expect(frames).toEqual([device, { type: 'authenticated' }])
})

test('a runtime that hands back a credential fails the sign-in', async () => {
  const frames: RuntimeLoginFrame[] = []
  const { client } = runtime({ frames: [{ type: 'authenticated', authJson: 'leaked' }] })

  await expect(
    driveControlRuntimeLogin(
      client,
      (frame) => frames.push(frame),
      new AbortController().signal,
      doc,
    ),
  ).rejects.toMatchObject({ status: 503 })
  expect(frames).toEqual([])
})

test('a non-zero exit is the fixed provider-agnostic failure, not the runtime words', async () => {
  const { client } = runtime({ exitCode: 3 })

  await expect(
    driveControlRuntimeLogin(client, () => {}, new AbortController().signal, doc),
  ).rejects.toMatchObject({
    status: 422,
    code: 'runtime_login_failed',
    message:
      'Sign-in did not complete. Retry and check device-code login in ChatGPT security settings.',
  })
})

test("a runtime's explained failure wins over its exit code", async () => {
  const { client } = runtime({
    frames: [{ type: 'error', reason: 'input_unavailable' }],
    exitCode: 1,
  })

  await expect(
    driveControlRuntimeLogin(
      client,
      (frame) => {
        if (frame.type === 'error') throw new AppError(422, 'runtime_login_failed', frame.message)
      },
      new AbortController().signal,
      doc,
      'Claude failure',
    ),
  ).rejects.toMatchObject({ status: 422, message: expect.stringContaining('claude auth login') })
  const { client: silent } = runtime({ exitCode: 1 })

  await expect(
    driveControlRuntimeLogin(silent, () => {}, new AbortController().signal, doc, 'Claude failure'),
  ).rejects.toMatchObject({ status: 422, message: 'Claude failure' })
})

test('a rejected Antigravity key is not answered with advice about a Google code', async () => {
  // A Gemini key or a Google Cloud project fails with the step's own reason; the fixed
  // advice in front of it has to fit those answers, not only the Google account sign-in.
  const { client } = runtime({
    frames: [{ type: 'error', reason: 'failed', detail: 'Key rejected' }],
    exitCode: 1,
  })
  const errors: string[] = []

  await expect(
    driveControlRuntimeLogin(
      client,
      (frame) => {
        if (frame.type === 'error') errors.push(frame.message)
      },
      new AbortController().signal,
      doc,
      LOGIN_FAILED.antigravity,
      true,
    ),
  ).rejects.toThrow()
  expect(errors).toEqual([
    'Sign-in did not complete. Start again and paste the code or full callback address Google shows you, or check the key or project details you entered. The CLI said: Key rejected',
  ])
})

test('a refusal the operator can act on says so; anything else does not', async () => {
  const refusals = [
    [-32601, 503, 'runtime_login_unavailable'],
    [-32003, 503, 'runtime_login_unavailable'],
    // A code with no advice of its own, and a transport failure, both land on the
    // generic message — the runtime's own words are not ours to repeat.
    [-32000, 503, 'runtime_login_interrupted'],
  ] as const

  for (const [code, status, error] of refusals) {
    const { client } = runtime({})

    client.runtimeLogin = () => Promise.reject(new OpenAbRpcError('runtime words', code))
    await expect(
      driveControlRuntimeLogin(client, () => {}, new AbortController().signal, doc),
    ).rejects.toMatchObject({ status, code: error })
  }
  const { client } = runtime({})

  client.runtimeLogin = () => Promise.reject(new Error('socket closed'))
  await expect(
    driveControlRuntimeLogin(client, () => {}, new AbortController().signal, doc),
  ).rejects.toMatchObject({ status: 503, code: 'runtime_login_interrupted' })
})

test('cancelling tells the runtime to stop and detaches the reader', async () => {
  const hold = Promise.withResolvers<void>()
  const controller = new AbortController()
  const frames: RuntimeLoginFrame[] = []
  const { client, cancelled } = runtime({ frames: [device], hold })
  const login = driveControlRuntimeLogin(
    client,
    (frame) => {
      frames.push(frame)
      controller.abort()
    },
    controller.signal,
    doc,
  )

  await expect(login).rejects.toMatchObject({ code: 'runtime_login_interrupted' })
  expect(cancelled).toEqual([doc.attemptId])
  // Only the device frame: the `authenticated` frame the runtime emits after the cancel
  // arrives once the handler is gone, so it can never revive an abandoned attempt.
  expect(frames).toEqual([device])
})

test('a runtime older than 0.1.2 that answers only on exit still completes', async () => {
  const frames: RuntimeLoginFrame[] = []
  const { client } = runtime({})

  client.runtimeLogin = () => Promise.resolve({ exitCode: 0 })
  await driveControlRuntimeLogin(
    client,
    (frame) => frames.push(frame),
    new AbortController().signal,
    doc,
  )
  expect(frames).toEqual([])
})

test('a sign-in waits for the runtime to report its end, however long that takes', async () => {
  let deliver: ((frame: unknown) => void) | undefined
  let settled = false
  const login = driveControlRuntimeLogin(
    {
      onRuntimeLoginFrame: (_attemptId, handler) => {
        deliver = handler

        return () => undefined
      },
      cancelRuntimeLogin: () => Promise.resolve({}),
      runtimeLogin: () => Promise.resolve({ started: true }),
    },
    () => {},
    new AbortController().signal,
    doc,
  ).finally(() => {
    settled = true
  })

  await Bun.sleep(10)
  expect(settled).toBe(false)
  deliver?.({ type: 'exited', exitCode: 0 })
  await login
})

test('a closed control connection ends the sign-in it was carrying', async () => {
  class Channel extends OpenAbAcpLifecycle {
    protected call(): Promise<Record<string, unknown>> {
      return Promise.resolve({ started: true })
    }
    close() {
      this.disconnect()
    }
  }
  const channel = new Channel()
  const login = driveControlRuntimeLogin(channel, () => {}, new AbortController().signal, doc)

  await Promise.resolve()
  channel.close()
  await expect(login).rejects.toMatchObject({ status: 503, code: 'runtime_login_interrupted' })
})

describe('signing in an agent that is still starting', () => {
  const instance = '11111111-1111-4111-8111-111111111111'
  const added = { runtimeId: `local_owner_box_codex_${instance}` } as never
  const shared = { runtimeId: 'shared-runtime' } as never

  test('an added agent retries its connection until it comes up', async () => {
    let attempts = 0
    const client = await acquireStarting('team', added, new AbortController().signal, async () => {
      attempts++
      if (attempts < 3) throw new Error('The local agent is not running')

      return 'client' as never
    })

    expect(client).toBe('client' as never)
    expect(attempts).toBe(3)
  })

  test('any other runtime fails at once, and a cancelled sign-in stops retrying', async () => {
    let attempts = 0
    const fail = async () => {
      attempts++
      throw new Error('down')
    }
    const cancelled = new AbortController()

    cancelled.abort()
    await expect(
      acquireStarting('team', shared, new AbortController().signal, fail),
    ).rejects.toThrow('down')
    await expect(acquireStarting('team', added, cancelled.signal, fail)).rejects.toThrow('down')
    expect(attempts).toBe(2)
  })
})

describe('an added agent whose CLI is missing', () => {
  const instanceId = '11111111-1111-4111-8111-111111111111'
  const runtimeId = `local_owner_mac-1_opencode_${instanceId}`
  const reporting = (installed: boolean) => ({
    get: () =>
      Promise.resolve({
        conn: 'c1',
        seenAt: Date.now(),
        status: {
          agents: {},
          instances: [{ instanceId, provider: 'opencode', cli: { installed, loggedIn: false } }],
        },
      } as never),
  })

  test('names the missing CLI, not an offline computer', async () => {
    const error = await localAgentNotInstalled(runtimeId, reporting(false))

    expect(error).toMatchObject({ status: 409, code: 'runtime_not_installed' })
    expect(error?.message).toBe(
      "OpenCode isn't installed on this runtime's computer. Update Nuphos there so it can install OpenCode, then try again.",
    )
    // No shell command to paste: a computer whose Nuphos is up to date installs it on add.
    expect(error?.message).not.toMatch(/`|curl|npm/u)
  })

  test('reports an unusable CLI without calling it an installation failure', async () => {
    const message =
      "DeepSeek Harness couldn't start on this computer. It needs Node.js 24.9 or newer, and this computer has v20.20.2. Update Node.js, then try again."
    const error = await localAgentNotInstalled(runtimeId, {
      get: () =>
        Promise.resolve({
          conn: 'c1',
          seenAt: Date.now(),
          status: {
            agents: {},
            instances: [
              {
                instanceId,
                provider: 'opencode',
                cli: { installed: false, loggedIn: false, probeError: message },
              },
            ],
          },
        } as never),
    })

    expect(error?.message).toBe(message)
  })

  test('Antigravity is installed by an up-to-date Nuphos like the rest', async () => {
    const error = await localAgentNotInstalled('local_owner_mac-1_antigravity', {
      get: () =>
        Promise.resolve({
          conn: 'c1',
          seenAt: Date.now(),
          status: { agents: { antigravity: { cli: { installed: false, loggedIn: false } } } },
        } as never),
    })

    expect(error?.message).toBe(
      "Antigravity isn't installed on this runtime's computer. Update Nuphos there so it can install Antigravity, then try again.",
    )
  })

  test('says nothing when the CLI is there or the agent is not reported', async () => {
    expect(await localAgentNotInstalled(runtimeId, reporting(true))).toBeUndefined()
    expect(
      await localAgentNotInstalled(runtimeId, { get: () => Promise.resolve(null) }),
    ).toBeUndefined()
    expect(await localAgentNotInstalled('shared-runtime', reporting(false))).toBeUndefined()
  })
})

describe('an added agent whose CLI its computer installs', () => {
  const instance = '11111111-1111-4111-8111-111111111111'
  const runtimeId = `local_owner_box_claude-code_${instance}`
  const added = { runtimeId } as never

  test('its sign-in waits past the usual start for as long as the install runs', async () => {
    let attempts = 0
    let announced = 0
    const client = await acquireStarting(
      'team',
      added,
      new AbortController().signal,
      async () => {
        attempts++
        if (attempts < 7) throw new Error('The local agent is not running')

        return 'client' as never
      },
      // Shorter than the install (half a second a try), so only the install keeps it waiting.
      1_000,
      () => Promise.resolve(attempts < 6),
      () => announced++,
    )

    expect(client).toBe('client' as never)
    expect(announced).toBe(5)
  })

  test("the computer's own Antigravity waits the same while its computer installs it", async () => {
    let attempts = 0
    const client = await acquireStarting(
      'team',
      { runtimeId: 'local_owner_box_antigravity' } as never,
      new AbortController().signal,
      async () => {
        attempts++
        if (attempts < 4) throw new Error('The local agent is not running')

        return 'client' as never
      },
      1_000,
      () => Promise.resolve(attempts < 3),
    )

    expect(client).toBe('client' as never)
  })

  test('a failed install gives the installer’s own reason', async () => {
    const error = await localAgentNotInstalled(runtimeId, {
      get: () =>
        Promise.resolve({
          conn: 'c1',
          seenAt: Date.now(),
          status: {
            agents: {},
            instances: [
              {
                instanceId: instance,
                provider: 'claude-code',
                cli: { installed: false, loggedIn: false, installError: 'curl: (6) no network' },
              },
            ],
          },
        } as never),
    })

    expect(error).toMatchObject({ status: 409, code: 'runtime_install_failed' })
    expect(error?.message).toBe(
      "Couldn't install Claude Code on this runtime's computer: curl: (6) no network",
    )
  })
})

// Creating a Box: the row first, then the machine's order, then its boot, install and
// join in the background. The machine lives on the deployment's instabox account, or on
// one the team bound (`accountId`), which instabox bills instead.

import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { Sandbox } from '@insforge/instabox-sdk'

import { AppError } from '@/lib/errors'
import { logError, logEvent } from '@/lib/observability'

import { boxConnection, findInstaboxAccount } from './box-instabox-account'
import {
  AGENT_COMMAND,
  BOX_INSTALL_COMMAND,
  BOX_MOUNTS_COMMAND,
  BOX_TEMPLATE,
  CREATE_TIMEOUT_MS,
  INSTALL_TIMEOUT_MS,
  QUICK_TIMEOUT_MS,
  downloadEnv,
  killBoxMachine,
  orderRefused,
  requireBackendUrl,
  transient,
} from './box-instabox-client'
import { boxSize } from './box-instabox-limit'
import { startBox } from './box-instabox-start'
import {
  giveBoxOpenRouterKey,
  openCodeEnvs,
  revokeOpenRouterKey,
  withOpenCodeConfig,
} from './box-openrouter'
import { noteBoxUsage } from './box-usage-history'
import { deleteDeviceJoinTokens, issueDeviceJoinToken } from './join-tokens'
import { waitForPresence } from './presence'
import { deleteAgentDevice, insertBoxAgentDevice, setAgentDeviceBoxSandbox } from './store'

import type { BoxAccountRef } from './box-instabox-account'
import type { AgentDevice, AgentDeviceBox } from './store'

/** The machine joins within this; a token left unused expires with it. */
const JOIN_TOKEN_TTL_SEC = 60 * 60
/** How long a fresh machine may take to join after its host was started. */
const JOIN_TIMEOUT_MS = 3 * 60_000
/** Out of JOIN_TIMEOUT_MS: a machine not here by then gets the host's start command once more. */
const HOST_RETRY_AFTER_MS = 60_000
/** The longest a create waits for instabox to accept or refuse the order; well under every client's and proxy's timeout. */
const ANSWER_WAIT_MS = 10_000

type Registration = { deviceId: string; label: string; box: AgentDeviceBox }

/**
 * Registers the device row and orders the machine. instabox answers an order at once:
 * refused (the account's limit, a key it no longer takes), which fails this call with the
 * reason, or accepted. Only that answer is awaited, and at most ANSWER_WAIT_MS, so every
 * client and proxy gets a reply before its timeout and never retries into a second Box.
 * Booting, installing and joining run in the background; the row shows `creating` until
 * the host joins. If any step fails, the machine, the row and its token are removed again;
 * the row stays only when its machine may still exist and could not be killed.
 * `shared` is whom it is shared with besides its creator, already limited to the team's members.
 * `openRouterGift` gives the creator's OpenCode on the Box an OpenRouter key; see box-openrouter.
 */
export async function createBox(
  userId: string,
  teamId: string,
  label: string,
  {
    vcpus,
    shared,
    accountId,
    openRouterGift,
  }: {
    vcpus?: number
    shared?: { everyone: boolean; userIds: string[] }
    accountId?: string
    openRouterGift?: boolean
  } = {},
): Promise<AgentDevice> {
  const url = requireBackendUrl()

  if (accountId && !(await findInstaboxAccount(teamId, accountId)))
    throw new AppError(404, 'instabox_account_not_bound', 'No such instabox account in this team')
  const account: BoxAccountRef = { teamId, ...(accountId ? { accountId } : {}) }
  const size = await boxSize(vcpus, account)
  const deviceId = randomUUID()
  // vCPUs are recorded only where they count against the team's limit.
  const registration = {
    deviceId,
    label,
    platform: 'linux',
    allowLocalExec: true,
    box: {
      provider: 'instabox' as const,
      ...account,
      createdBy: userId,
      ...(accountId ? {} : { vcpus: size.vcpus }),
    },
  }

  const connection = await boxConnection(account, CREATE_TIMEOUT_MS)
  const created = await startBox(account, { vcpus: size.vcpus }, () =>
    insertBoxAgentDevice(userId, registration, shared),
  )
  let accept = () => {}
  const accepted = new Promise<void>((resolve) => {
    accept = resolve
  })
  const orderedAt = Date.now()
  const order = { mayExist: false }
  const ordering = Sandbox.create(BOX_TEMPLATE, {
    ...connection,
    // The order's only POST: a 2xx means instabox accepted it.
    fetch: Object.assign(
      async (...[input, init]: Parameters<typeof fetch>) => {
        if (init?.method !== 'POST') return fetch(input, init)
        // An order whose answer is lost, or hidden by a gateway error, may have made a machine.
        // The SDK retries it, and a later refusal does not undo that: this is never cleared.
        const response = await fetch(input, init).catch((error: unknown) => {
          order.mayExist = true
          throw error
        })

        if (response.ok || response.status >= 500) order.mayExist = true
        if (response.ok) accept()

        return response
      },
      { preconnect: fetch.preconnect },
    ),
    name: `nuphos-${deviceId.slice(0, 8)}`,
    metadata: { teamId, deviceId, createdBy: userId },
    vault: false,
    ...size,
  })
  const settingUp = setUp(userId, url, registration, ordering, order, orderedAt, openRouterGift)
  const refused = await Promise.race([
    accepted,
    ordering,
    sleep(ANSWER_WAIT_MS, undefined, { ref: false }),
  ]).then(
    () => null,
    (error: unknown) => ({ error }),
  )

  if (refused) {
    await settingUp // its cleanup: a refused order leaves no row behind the error
    throw orderRefused(refused.error, Boolean(accountId))
  }

  return created
}

async function setUp(
  userId: string,
  url: string,
  registration: Registration,
  ordering: Promise<Sandbox>,
  order: { mayExist: boolean },
  orderedAt: number,
  openRouterGift?: boolean,
): Promise<void> {
  const { deviceId, label, box } = registration
  let sandbox: Sandbox | undefined
  let issued = false
  let keyHash: string | undefined

  try {
    sandbox = await ordering
    logEvent('info', 'agent.box.ordered', {
      user_id: userId,
      device_id: deviceId,
      duration_ms: Date.now() - orderedAt,
    })
    // Deleted while it was being ordered: the machine must not outlive the row.
    if (!(await setAgentDeviceBoxSandbox(userId, deviceId, sandbox.sandboxId)))
      throw new AppError(409, 'box_gone', 'The computer was deleted while it was being created')
    await keepOn(userId, deviceId, sandbox)
    const { token } = await issueDeviceJoinToken(userId, {
      label,
      deviceId,
      expiresInSec: JOIN_TOKEN_TTL_SEC,
    })

    issued = true
    const machine = sandbox
    const gift = openRouterGift
      ? await giveBoxOpenRouterKey(userId, deviceId, box.teamId)
      : undefined

    keyHash = gift?.hash
    // The install's answer matters, so it runs on a connection without the per-request cap:
    // its exec request then waits as long as the command may run, as instabox can answer
    // after the cap (#4620). It is the longest step, and writes the gifted key's OpenCode
    // config too, so a config that cannot be written fails the setup, before the host starts.
    const install = async () => {
      const uncapped = await Sandbox.connect(machine.sandboxId, {
        ...(await boxConnection(box, INSTALL_TIMEOUT_MS)),
        requestTimeoutMs: undefined,
        resume: false,
      })

      return uncapped.commands.run(
        gift ? withOpenCodeConfig(BOX_INSTALL_COMMAND) : BOX_INSTALL_COMMAND,
        {
          envs: { ...downloadEnv(), ...(gift && openCodeEnvs(userId, gift.key)) },
          timeoutMs: INSTALL_TIMEOUT_MS,
        },
      )
    }

    // A dropped connection loses the answer, not the machine: the install runs again there,
    // after the first if it is still going, and adds only what is missing.
    await install().catch((error: unknown) => {
      if (!transient(error)) throw error
      logEvent('warn', 'agent.box.install_retried', { user_id: userId, device_id: deviceId })

      return install()
    })
    // Setup is done when the machine is actually here, not when its commands returned:
    // instabox can answer a started command after the request cap, when the host has
    // already joined (#4620). A host that never started fails the wait below instead.
    const unanswered = (command: 'host' | 'mounts') => (error: unknown) =>
      logEvent('warn', 'agent.box.start_unanswered', {
        user_id: userId,
        device_id: deviceId,
        command,
        error_message: error instanceof Error ? error.message : String(error),
      })
    // A start can be lost on its way to the machine, so it is sent again below. That is safe:
    // where the host is its systemd service, another start does not run a second one.
    const startHost = () =>
      void machine.commands
        .run(AGENT_COMMAND, {
          envs: { ...downloadEnv(), NUPHOS_JOIN_TOKEN: token, NUPHOS_API_URL: url },
          background: true,
        })
        .catch(unanswered('host'))

    startHost()
    void machine.commands.run(BOX_MOUNTS_COMMAND, { background: true }).catch(unanswered('mounts'))
    if (!(await waitForPresence(userId, deviceId, HOST_RETRY_AFTER_MS))) {
      logEvent('warn', 'agent.box.start_retried', { user_id: userId, device_id: deviceId })
      startHost()
      if (!(await waitForPresence(userId, deviceId, JOIN_TIMEOUT_MS - HOST_RETRY_AFTER_MS)))
        throw new Error('The machine did not join within the time allowed')
    }
    logEvent('info', 'agent.box.provisioned', { user_id: userId, device_id: deviceId })
  } catch (error) {
    if (issued) await deleteDeviceJoinTokens(deviceId).catch(() => {})
    if (keyHash) await revokeOpenRouterKey(keyHash)
    await discard(userId, registration, sandbox?.sandboxId, order.mayExist, error)
  }
}

/**
 * Turns off instabox's idle pause (30 minutes by default), so the Box stays on until it is
 * paused. A plan that keeps the pause, as the free one does, refuses: the Box keeps it, and
 * a turn or a command wakes it again. Not part of making the Box, so a refusal only logs.
 */
async function keepOn(userId: string, deviceId: string, sandbox: Sandbox): Promise<void> {
  await sandbox.setAutoSuspend(0).catch((error: unknown) => {
    logError('agent.box.idle_pause_kept', error, { user_id: userId, device_id: deviceId })
  })
}

/**
 * Nothing half-made stays: no machine to bill and no row to confuse. A machine that cannot be
 * killed keeps its row, which is what lets a later delete find it.
 */
async function discard(
  userId: string,
  { deviceId, box }: Registration,
  sandboxId: string | undefined,
  mayExist: boolean,
  error: unknown,
): Promise<void> {
  logError('agent.box.provision_failed', error, { user_id: userId, device_id: deviceId })
  try {
    // A create that timed out on our side may still have produced a machine: it is
    // found by the device id in its metadata.
    await killBoxMachine(await boxConnection(box, QUICK_TIMEOUT_MS), sandboxId, deviceId)
  } catch (killError) {
    if (sandboxId || mayExist) {
      logError('agent.box.kill_failed', killError, {
        user_id: userId,
        device_id: deviceId,
        team_id: box.teamId,
        sandbox_id: sandboxId ?? null,
        instabox_account_id: box.accountId ?? null,
      })

      return
    }
  }
  await deleteAgentDevice(userId, deviceId).catch(() => {})
  noteBoxUsage(box.teamId)
}

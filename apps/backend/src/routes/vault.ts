import { Hono } from 'hono'
import { z } from 'zod'

import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'
import {
  MAX_DEVICES,
  addVaultDevice,
  approveVaultDevice,
  deleteVaultItem,
  getVaultItem,
  linkVaultDevice,
  listVaultDevices,
  listVaultItems,
  putVaultItem,
  removeVaultDevice,
} from '@/lib/vault'
import {
  getTeamKeyForComputer,
  getVaultItemForComputer,
  offerComputerKey,
  vaultItemsSharedWithComputer,
} from '@/lib/vault-computer'
import { requireAuth } from '@/middleware/auth'
import { liveDevice } from '@/routes/agent/router'
import { createRouter } from '@/routes/registry/router'

import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

// A user's own vault, end-to-end encrypted: the server stores only ciphertext, wrapped
// item keys and device public keys, so it can never decrypt an item. Whatever reaches
// these routes gets only that. A signed-in session reaches them, except the computer
// read below.
const router = createRouter('/vault', new Hono<{ Variables: AuthVariables }>())

// A computer reaches four routes with its own device credential, registered before
// requireAuth, which refuses one. When it joins, it offers its own key to its
// owner's vault; once a device linked to it is approved, it reads an item with that
// device's key only. It also lists what is shared with it, to offer the Claude Code
// tokens among them when a runtime is added, and reads the team key it was approved
// for, to open and seal an encrypted team's turns.
router.handle('vault.computer.devices.create', (c) => offerKeyFromComputer(c))
router.handle('vault.computer.items.list', (c) => listComputerItems(c))
router.handle('vault.computer.items.get', (c) => readComputerItem(c))
router.handle('vault.computer.teamKey.list', (c) => readComputerTeamKey(c))

async function computerOf(c: Context, live: typeof liveDevice) {
  const found = await live(c.req.header('Authorization'))

  if (!found) throw new AppError(401, 'unauthorized', 'Invalid device credential')

  return found.device
}

/** Separate from the route so its credential check can be tested without a database. */
export async function offerKeyFromComputer(
  c: Context,
  deps: { liveDevice: typeof liveDevice; offer: typeof offerComputerKey } = {
    liveDevice,
    offer: offerComputerKey,
  },
) {
  const device = await computerOf(c, deps.liveDevice)
  const body = z.object({ publicKey: x25519Key }).safeParse(await c.req.json().catch(() => null))

  if (!body.success) throw new AppError(400, 'bad_request', 'Invalid public key')

  return c.json({ device: await deps.offer(device, body.data.publicKey) }, 201)
}

/** Separate from the route so its credential check can be tested without a database. */
export async function readComputerItem(
  c: Context,
  deps: { liveDevice: typeof liveDevice; getItem: typeof getVaultItemForComputer } = {
    liveDevice,
    getItem: getVaultItemForComputer,
  },
) {
  const { userId, deviceId } = await computerOf(c, deps.liveDevice)

  return c.json(
    await deps.getItem(
      c.req.query('user') ?? '',
      { userId, deviceId },
      nameParam(c.req.param('name') ?? ''),
    ),
  )
}

/** Separate from the route so its credential check can be tested without a database. */
export async function listComputerItems(
  c: Context,
  deps: { liveDevice: typeof liveDevice; shared: typeof vaultItemsSharedWithComputer } = {
    liveDevice,
    shared: vaultItemsSharedWithComputer,
  },
) {
  const { userId, deviceId } = await computerOf(c, deps.liveDevice)

  return c.json(await deps.shared({ userId, deviceId }))
}

export async function readComputerTeamKey(
  c: Context,
  deps: { liveDevice: typeof liveDevice; teamKey: typeof getTeamKeyForComputer } = {
    liveDevice,
    teamKey: getTeamKeyForComputer,
  },
) {
  const { userId, deviceId } = await computerOf(c, deps.liveDevice)

  return c.json(await deps.teamKey(c.req.query('team') ?? '', { userId, deviceId }))
}

router.use(requireAuth)

const base64 = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)
const x25519Key = base64(44).refine((value) => Buffer.from(value, 'base64').length === 32, {
  message: 'An X25519 public key is 32 bytes',
})
// Starts with a letter or digit, so `.` and `..` never reach a URL path.
const itemName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
// A wrapped 32-byte key: HPKE encapsulated key, ciphertext and tag.
const wrapped = base64(256)

function nameParam(value: string): string {
  if (!itemName.safeParse(value).success) throw new AppError(404, 'not_found', 'Item not found')

  return value
}

router.handle('vault.devices.list', async (c) =>
  c.json({ devices: await listVaultDevices(c.get('userId')) }),
)

router.handle(
  'vault.devices.create',
  zv('json', z.object({ name: z.string().trim().min(1).max(64), publicKey: x25519Key })),
  async (c) => {
    const { name, publicKey } = c.req.valid('json')

    return c.json({ device: await addVaultDevice(c.get('userId'), name, publicKey) }, 201)
  },
)

router.handle(
  'vault.devices.approve.create',
  // Approval wraps nothing; an older client's `keys` are dropped unread.
  async (c) => {
    const device = await approveVaultDevice(c.get('userId'), c.req.param('id'))

    return c.json({ device })
  },
)

const computerId = z.string().regex(/^[\w-]{1,128}$/)

router.handle(
  'vault.devices.computer.put',
  zv('json', z.object({ deviceId: computerId })),
  async (c) => {
    await linkVaultDevice(c.get('userId'), c.req.param('id'), c.req.valid('json').deviceId)

    return c.body(null, 204)
  },
)

// Desktop reads as a computer of the person signed in, which it is, so it needs no device
// credential: only the devices linked to their own computer, and only that device's key.
// Separate so its scoping can be tested without a database.
export function ownComputerRoutes(
  deps = { shared: vaultItemsSharedWithComputer, getItem: getVaultItemForComputer },
) {
  const own = (c: Context<{ Variables: AuthVariables }>) => {
    const deviceId = c.req.param('deviceId') ?? ''

    if (!computerId.safeParse(deviceId).success) throw new AppError(404, 'not_found', 'Not found')

    return { userId: c.get('userId'), deviceId }
  }

  const computers = createRouter('/vault', new Hono<{ Variables: AuthVariables }>())

  computers.handle('vault.computers.items.list', async (c) => c.json(await deps.shared(own(c))))
  computers.handle('vault.computers.items.get', async (c) =>
    c.json(await deps.getItem(c.req.query('user') ?? '', own(c), nameParam(c.req.param('name')))),
  )

  return computers
}

router.include(ownComputerRoutes())

router.handle('vault.devices.delete', async (c) => {
  await removeVaultDevice(c.get('userId'), c.req.param('id'))

  return c.body(null, 204)
})

router.handle('vault.items.list', async (c) =>
  c.json({ items: await listVaultItems(c.get('userId')) }),
)

router.handle('vault.items.get', async (c) =>
  c.json({ item: await getVaultItem(c.get('userId'), nameParam(c.req.param('name'))) }),
)

router.handle(
  'vault.items.put',
  zv(
    'json',
    z.object({
      // 64 KiB of plaintext, base64 with nonce and tag.
      ciphertext: base64(90_000),
      keys: z
        .array(z.object({ deviceId: z.string().uuid(), wrapped }))
        .min(1)
        .max(MAX_DEVICES),
      /** The item's `updatedAt` as the writer read it, null for a new item. */
      updatedAt: z.string().datetime().nullable(),
    }),
  ),
  async (c) => {
    const { ciphertext, keys, updatedAt } = c.req.valid('json')
    const item = await putVaultItem(
      c.get('userId'),
      nameParam(c.req.param('name')),
      ciphertext,
      keys,
      updatedAt,
    )

    return c.json({ item })
  },
)

router.handle('vault.items.delete', async (c) => {
  await deleteVaultItem(c.get('userId'), nameParam(c.req.param('name')))

  return c.body(null, 204)
})

export const vaultRoutes = router.mount()

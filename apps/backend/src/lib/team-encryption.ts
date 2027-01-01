// Turning on an end-to-end encrypted team (nuphos/nuphos#7147).
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { agentConversations } from '@/lib/agent/db/shared'
import { closeUnsealed } from '@/lib/agent/devices/local-runtime/recheck'
import { discordInstallations } from '@/lib/discord/store'
import { AppError } from '@/lib/errors'
import { eraseTransfers } from '@/lib/file-transfer/erase'
import { capabilities, isEnvelope, isSealedTitle } from '@/lib/identity/encryption'
import { mapTeam, teams } from '@/lib/identity/shared'
import { FIELD, TOOL, knownSealedParts, readable } from '@/lib/sealed-transcript-parts'
import { slackChannelMappings } from '@/lib/slack/agent-bot/collections'
import { telegramBots } from '@/lib/telegram/store'
import { exclusive } from '@/lib/vault'
import { backupStatus } from '@/lib/vault-team-recovery'
import { lockOf, versions } from '@/lib/vault-team-store'
import { teamByosBindings } from '@/models/team'

import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'
import type { TeamCapabilities } from '@/lib/identity/encryption'
import type { NuphosTeam } from '@/lib/identity/types'

/**
 * Turns end-to-end encryption on, once losing every device would still leave a way back in.
 * Under the team key's lock, so no device removal slips between the check and the switch.
 */
export async function enableTeamEncryption(teamId: string): Promise<NuphosTeam> {
  if (!config.teamEncryptionEnabled)
    throw new AppError(
      403,
      'team_encryption_unavailable',
      'End-to-end encryption is not available on this server',
    )

  return exclusive(lockOf(teamId), async () => {
    if (!(await backupStatus(teamId)).satisfied)
      throw new AppError(
        409,
        'vault_team_backup_required',
        'Verify a recovery code or approve a second personal device first',
      )
    if (!(await versions(teamId)).at(-1)?.link)
      throw new AppError(
        409,
        'vault_team_key_unlinked',
        'Update Nuphos and make a new version of the team key first',
      )
    const bridges = await connectedBridges(teamId)

    if (bridges.length)
      throw new AppError(409, 'team_bridges_connected', `Disconnect ${bridges.join(', ')} first`)
    const live = { _id: new ObjectId(teamId), deletedAt: { $exists: false } }

    await teams().updateOne(
      { ...live, 'encryption.state': { $nin: ['enabling', 'on'] } },
      { $set: { encryption: { state: 'enabling', since: new Date() }, updatedAt: new Date() } },
    )
    // Files cannot be sealed. After the state, so none that is still being added stays.
    await eraseTransfers(teamId)
    await agentConversations().updateMany(
      { teamId, forgottenFailure: { $exists: true } },
      { $unset: { forgottenFailure: '' } },
    )
    const team = await teams().findOne(live)

    if (!team) throw new AppError(404, 'team_not_found', 'Team not found')
    await closeUnsealed(
      teamId,
      team.members.map((member) => member.userId.toHexString()),
    )

    return mapTeam(team)
  })
}

/** What the server may still do with this team's data; no team, or one it cannot find, keeps it all. */
export async function teamCapabilities(teamId?: string | null): Promise<TeamCapabilities> {
  if (!teamId || !ObjectId.isValid(teamId)) return capabilities()
  const team = await teams().findOne(
    { _id: new ObjectId(teamId) },
    { projection: { encryption: 1, memoryOff: 1 } },
  )

  return capabilities(team?.encryption?.state, team?.memoryOff)
}

export type EncryptedTurn = {
  teamId: string
  conversationId: string
  /** A computer tool's whole call, as the agent's computer sealed it for the one that runs it. */
  call?: string
}

/**
 * How an end-to-end encrypted team's turn names its team and conversation (nuphos/nuphos#7150):
 * the computer opens the turn and seals the reply for exactly that place, and refuses otherwise.
 */
export async function encryptedTurn({
  teamId,
  conversationId,
  call,
}: EncryptedTurn): Promise<EncryptedTurn | undefined> {
  return (await teamCapabilities(teamId)).plaintextTurns
    ? undefined
    : { teamId, conversationId, ...(call && { call }) }
}

/** What an agent is told of a computer whose Nuphos cannot open a sealed call yet. */
export const updateNuphos = (deviceId: string) =>
  `Device ${deviceId} cannot run this for an end-to-end encrypted team: update Nuphos on it.`

/** An older Nuphos reads a sealed setting as an empty one; a computer that is away says nothing. */
export function assertOpensSettings(status?: LocalRuntimeStatus) {
  if (status && !status.sealedSettings)
    throw new AppError(
      409,
      'computer_update_required',
      'Update Nuphos on that computer first: this team is end-to-end encrypted, and the version there cannot open what you sent.',
    )
}

/**
 * In an end-to-end encrypted team an agent's messaging tools take only what its computer sealed
 * (nuphos/nuphos#7259), so a computer that cannot seal fails closed instead of leaking it. A
 * value left out is fine; anything else given must be an envelope.
 */
export async function plaintextRefused(
  teamId: string,
  ...values: unknown[]
): Promise<string | undefined> {
  const sealed = values.every((value) => value === undefined || isEnvelope(value))

  if (sealed || (await teamCapabilities(teamId)).plaintextTurns) return undefined

  return 'This team is end-to-end encrypted, so this tool takes only text sealed on the agent’s computer. What was sent was not sealed.'
}

/** The same for a title, which is sealed under its own name. */
export const titleRefused = async (teamId: string, title: string) =>
  isSealedTitle(title) ? undefined : plaintextRefused(teamId, title)

/** Part types that carry no words, or whose words the server wrote. */
const WORDLESS = /^(step-start|memory-provenance)$/
/** The words a tool's answer is read by before it is opened, which computers leave as they are. */
const SHAPE = /^(type:(text|content|diff)|ai\.nuphos\/toolPresentation:runtime)$/

/** Every text in what a tool was given or answered, but for its shape and its fields' names. */
export const answerTexts = (value: unknown, key = ''): unknown[] => {
  if (typeof value === 'string') return !value || SHAPE.test(`${key}:${value}`) ? [] : [value]
  if (Array.isArray(value)) return value.flatMap((item) => answerTexts(item))

  return Object.entries(value ?? {}).flatMap(([name, one]) => [
    ...(FIELD.test(name) ? [] : [name]),
    ...answerTexts(one, name),
  ])
}

/** Every text in what a tool was given, but for the ids and names the server reads. */
const givenTexts = (value: unknown): unknown[] => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return answerTexts(value)
  const { wrapped, stays } = readable(value as Record<string, unknown>)

  return Object.entries(value).flatMap(([name, one]) =>
    name === wrapped ? givenTexts(one) : stays(name) ? [] : answerTexts({ [name]: one }),
  )
}

/**
 * What an uploaded part says, which an encrypted team takes only sealed. Any other kind of part,
 * an attachment among them, cannot be sealed yet and counts whole.
 */
const unsealedContent = (part: unknown) => {
  const { type, text, data, message, path, input, output, errorText } = (part ?? {}) as {
    type?: unknown
    text?: unknown
    message?: unknown
    path?: unknown
    input?: unknown
    output?: unknown
    errorText?: unknown
    data?: { text?: unknown; upload?: unknown }
  }

  if (type === 'text' || type === 'reasoning' || type === 'memory-ingest') return text ?? part

  if (type === 'turn-interrupted') return message ?? part

  if (type === 'local-file') return path ?? part

  if (type === 'data-steering') return data?.upload ? part : (data?.text ?? part)

  const kind = typeof type === 'string' ? type : ''

  if (TOOL.test(kind)) return [...givenTexts(input), ...answerTexts([output, errorText])]

  return WORDLESS.test(kind) ? undefined : part
}

/**
 * An end-to-end encrypted team takes an uploaded transcript only with its content sealed, and
 * stores only the fields of it that are known: `messages` is left holding just those.
 */
export async function assertTranscriptSealed(
  teamId: string | undefined,
  messages: { parts: unknown[] }[],
): Promise<void> {
  if ((await teamCapabilities(teamId ?? '')).plaintextTurns) return
  const content = messages.flatMap(({ parts }) => parts.flatMap(unsealedContent))

  if (await plaintextRefused(teamId ?? '', ...content))
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'This team is end-to-end encrypted, so it takes message text, tool inputs and results, local file paths and notices only when sealed, and no attachments yet.',
    )
  for (const message of messages) message.parts = knownSealedParts(message.parts)
}

/** Chat bridges post plaintext to a third party, so an end-to-end encrypted team connects none. */
export async function assertBridgesAllowed(teamId: string): Promise<void> {
  if (!(await teamCapabilities(teamId)).channelBridges)
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'Chat bridges are off in an end-to-end encrypted team',
    )
}

/**
 * Stores a chat bridge. Under the lock `enableTeamEncryption` holds, so encryption cannot turn
 * on between the check and the write and leave a bridge it never saw.
 */
export function withBridgesAllowed<T>(teamId: string, write: () => Promise<T>): Promise<T> {
  return exclusive(lockOf(teamId), async () => {
    await assertBridgesAllowed(teamId)

    return write()
  })
}

/** The team-wide chat bridges an administrator would disconnect before turning encryption on. */
async function connectedBridges(teamId: string): Promise<string[]> {
  const one = { limit: 1 }
  const [bindings, slackChannels, discord, telegram] = await Promise.all([
    teamByosBindings().findOne(
      { _id: new ObjectId(teamId) },
      { projection: { slackWorkspaces: 1, larkApps: 1 } },
    ),
    slackChannelMappings().countDocuments({ teamId }, one),
    discordInstallations().countDocuments({ teamId }, one),
    telegramBots().countDocuments({ teamId }, one),
  ])
  const connected = {
    // A document a Lark connect created holds no Slack list, whatever the type says.
    Slack: Boolean(bindings?.slackWorkspaces?.length) || slackChannels > 0,
    Discord: discord > 0,
    Lark: Boolean(bindings?.larkApps?.length),
    Telegram: telegram > 0,
  }

  return Object.entries(connected).flatMap(([name, on]) => (on ? [name] : []))
}

import { db } from '@/lib/db'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { Collection, ObjectId } from 'mongodb'

// One WhatsApp agent per member per team. The agent API only lets the key's
// creator chat with it, so the member is the only person who can ever message
// it and one session holds the whole conversation.
export type WhatsAppAgent = {
  _id: ObjectId
  teamId: string
  userId: string
  token: EncryptedSecret
  // Where the updates feed resumes; WhatsApp keeps updates for 30 days.
  // Saved only after a batch has been admitted, so a restart replays at most
  // that batch and `lastMessageId` skips what already got through.
  offset?: string
  lastMessageId?: string
  // The one WhatsApp id we answer: the first sender seen after connecting.
  peer?: string
  // The last message came from an identifier other than `peer`.
  senderChanged?: boolean
  sessionId: string
  // Set when WhatsApp says the key is revoked; the member reconnects.
  invalid?: true
  // Which backend instance polls this agent (the API allows one poller).
  leaseOwner?: string
  leaseUntil?: Date
  createdAt: Date
}

export const whatsappAgents = (): Collection<WhatsAppAgent> =>
  db().collection<WhatsAppAgent>('whatsapp_agents')

export async function setupWhatsAppIndexes(): Promise<void> {
  await whatsappAgents().createIndex({ teamId: 1, userId: 1 }, { unique: true, background: true })
}

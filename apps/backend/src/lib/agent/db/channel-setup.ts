import { sealedFor } from '@/lib/identity/encryption'

import { fenceUntrusted } from '../untrusted-content'

import type { AgentConversation } from './shared'

/** A group's working agreement as its Bots read it: members' words, fenced as their posts are. */
export const sharedInstructions = (
  channel: Pick<AgentConversation, 'sessionId' | 'instructions'>,
) =>
  channel.instructions
    ? {
        sharedInstructions: fenceUntrusted(
          'channel-setup',
          sealedFor(channel.sessionId, channel.instructions),
          '',
        ),
      }
    : {}

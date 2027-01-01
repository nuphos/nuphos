import { z } from 'zod'

import { artifactsField } from '@/lib/agent/channel-artifacts'
import { entityRef } from '@/lib/agent/entity-refs'
import { MAX_BOT_POST_CHARS } from '@/lib/agent/message-size'
import { wordsOf } from '@/lib/agent/title-schema'
import { filesField } from '@/lib/agent/tools-skilled/decision-fields'

import { channelId, label } from './channel-members'
import { ownerDecision } from './owner-question'

/** What `channel_post` takes. */
export const post = z
  .object({
    label,
    channelId,
    text: wordsOf(MAX_BOT_POST_CHARS).describe(
      `One short message: one idea, no headings or long tables. At most ${MAX_BOT_POST_CHARS.toLocaleString('en-US')} characters.`,
    ),
    files: filesField.optional(),
    artifacts: artifactsField.optional(),
    replyTo: z
      .number()
      .int()
      .optional()
      .describe(
        'The index of the one message you answer: your post quotes it, as in its thread, unless it is the newest message.',
      ),
    inThread: z
      .boolean()
      .optional()
      .describe(
        'Answer in a thread under the message you answer when that message is in the channel itself (a Slack channel). Needs replyTo.',
      ),
    refs: z
      .array(entityRef)
      .max(10)
      .optional()
      .describe(
        'Nuphos objects the post is about (a to-do, Trigger, Inbox card, Bot or Task), shown live under it as cards. A `decision` you pass is added for you. To name one mid-sentence instead, link it in `text` as [its title](nuphos://<kind>/<id>), with kind todo, trigger, decision (an Inbox card) or thread (a Bot or Task).',
      ),
    decision: ownerDecision.optional(),
  })
  .strict()

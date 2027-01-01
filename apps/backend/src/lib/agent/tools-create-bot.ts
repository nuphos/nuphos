import { tool } from 'ai'
import { z } from 'zod'

import { resolveNewConversationRuntime } from '@/lib/claude-code-preview/conversation-chat-route'

import { getSessionBypass } from './auto-mode/store'
import { FACE_NAME } from './bot-avatars'
import { FACE_REFUSED, faceRefusal, faceUnavailable } from './bot-faces'
import { botInstructions, refusedRewrite } from './bot-instructions'
import { BOT_INSTRUCTIONS_LIMIT } from './bot-persona'
import { createBot } from './bots'
import { credentialSourceOf, updateBotSelf } from './db'
import { authorizeThreadActor } from './thread-bridge'
import { assertThreadRuntime } from './thread-runtime'
import { titleOf } from './title-schema'
import { withLabel } from './tools-skilled/labeling'

const DESCRIPTION =
  'Create a new Bot: a persistent agent with its own name, face and standing instructions, as "+ New Bot" does. ' +
  'Use it only when the person you work for explicitly asks for a new Bot; to delegate or background work, use create_thread instead. ' +
  'Only available for conversations owned by the current actor. ' +
  'The Bot belongs to that person and is their 1:1 chat with it; it starts idle in your own permission mode, on their default agent or on the one runtimeId names. ' +
  'When they say which computer or agent it should run on, pick its runtimeId from list_agent_runtimes, and tell them if none fits. ' +
  'Pass instructions in the second person, drafted from what they asked for. Returns its session_id, and runtime: where it runs.'

const OFFLINE =
  'That computer is offline now. The Bot is there and can answer once it is back online: tell them.'

export function createBotTool(userId: string, conversationId: string, teamId: string) {
  const shape = {
    name: titleOf(120).describe('Its name, 1–120 characters.'),
    avatar: z
      .string()
      .regex(FACE_NAME)
      .optional()
      .describe(`Its face, by name, such as 07-ada; one is picked otherwise.${FACE_REFUSED}`),
    instructions: botInstructions
      .optional()
      .describe(
        `Its standing instructions, in the second person, up to ${String(BOT_INSTRUCTIONS_LIMIT)} characters.`,
      ),
    public: z
      .boolean()
      .optional()
      .describe(
        'Whether teammates may find it, add it to chats and message it directly. Defaults to false; set it only when the user asks.',
      ),
    runtimeId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('The agent it runs on, from list_agent_runtimes. Defaults to their default agent.'),
  }

  return withLabel(
    tool({
      description: DESCRIPTION,
      inputSchema: z.object(shape),
      execute: async ({ name, avatar, instructions, public: visible = false, runtimeId }) => {
        // The same rule as create_thread: only in your own conversation.
        await authorizeThreadActor({ userId, teamId, sessionId: conversationId })
        if (await faceUnavailable(teamId, avatar)) return faceRefusal(teamId, avatar)
        // Where a thread may run, a Bot may too; refused before anything is made.
        const asked = await assertThreadRuntime({ teamId, userId }, runtimeId)
        const runtime = asked
          ? { agentRuntime: asked.provider, runtimeId: asked.id, runtimeLabel: asked.label }
          : await resolveNewConversationRuntime(teamId, userId)
        // Never more access than the caller has, as create_thread does.
        const maker = await credentialSourceOf(conversationId)
        const bot = await createBot(
          userId,
          teamId,
          { sameAs: conversationId },
          {
            source: { via: 'create_bot', sessionId: conversationId },
            credentialAccess: maker?.credentialAccess ?? null,
            title: name,
            avatar,
            public: visible,
            ...runtime,
          },
        )
        const saved =
          !instructions ||
          (await updateBotSelf(bot.sessionId, userId, teamId, { instructions }).catch(
            refusedRewrite,
          ))
        const refused = typeof saved === 'object' && 'error' in saved ? saved.error : ''

        return {
          session_id: bot.sessionId,
          name: bot.title,
          avatar: bot.avatar,
          public: bot.public,
          runtime: runtime.runtimeLabel,
          // It starts idle, so no turn would find out; the listing does not say either.
          ...(asked?.local?.online === false ? { offline: OFFLINE } : {}),
          full_access: await getSessionBypass(bot.sessionId, userId),
          ...(saved && !refused
            ? {}
            : {
                error:
                  `The Bot was created, but its instructions were not saved. ${refused}`.trim(),
              }),
          _links: { web: `/teams/${teamId}/agent/${bot.sessionId}` },
        }
      },
    }),
    shape,
  )
}

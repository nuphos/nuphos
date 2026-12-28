import { tool } from 'ai'
import { z } from 'zod'

import { getSessionBypass } from './auto-mode/store'
import { FACE_NAME } from './bot-avatars'
import { faceUnavailable, pickableFaces } from './bot-faces'
import { botInstructions } from './bot-instructions'
import { createBot } from './bots'
import {
  credentialSourceOf,
  getConversation,
  getConversations,
  getConversationTranscriptForAgent,
  liveTurnTranscriptLine,
  updateBotSelf,
} from './db'
import { getLiveTurn } from './live-turn'
import { createCoordinationTools } from './tools-coordination'
import { renameConversationTool } from './tools-rename'
import { conversationSummary } from './tools-session-summary'
import { withLabel } from './tools-skilled/labeling'

const LIST_DESCRIPTION =
  'List the most recent conversations in this workspace (newest first), optionally filtered by a substring of their title or first message. ' +
  'Pages with cursor — pass the returned next_cursor to continue. ' +
  'Use it when the user refers to an earlier conversation — "what did we decide last time", "the chat from this morning about billing", "that cluster we set up" — to find it by title, topic or recency before asking them to repeat themselves, then read_conversation to read it. ' +
  'Set bots to list only Bots, however long ago they were active: the way to find another Bot to message with channel_create and channel_post.'

const READ_DESCRIPTION =
  "Read one conversation's transcript in compact form: one line per message (`#index role: text`), tool calls summarized as `[tool: name]`. " +
  'A Nuphos session link (`/teams/<team>/agent/<session_id>` or `nuphos://thread/<session_id>`) in a message names a conversation; pass its last segment as session_id. ' +
  'Pages by message index — pass the returned next_index to continue. Read only the window you need. ' +
  'A turn still running is the last line of the last page, marked in progress with its start and last update times, and returned in in_progress; once it ends it is replaced by the stored message. ' +
  "A Bot's current standing instructions are returned in full in instructions, whatever its transcript shows. " +
  'Turn termination records are returned separately in turn_diagnostics, even when transcript text is truncated; timestamps describe backend observations and missing fields were not recorded. ' +
  'Tool inputs/outputs are omitted by default to keep the transcript small; set include_tool_details only when the exact command or result matters.'

const UPDATE_SELF_DESCRIPTION =
  'Change who you are, when this conversation is a Bot: your name, your face, or your standing instructions. ' +
  'People see the new name and face in the sidebar and titlebar; the instructions apply from your next turn. ' +
  'Use it when the person you work for tells you what you are for, what to call you, how to behave, or asks you to change any of that — draft the instructions from the conversation, in the second person, and send the whole new text. ' +
  'Pass only the fields that change. Only the owner of a Bot can change it, and a Task (a conversation without a face) cannot use it.'

const CREATE_BOT_DESCRIPTION =
  'Create a new Bot: a persistent agent with its own name, face and standing instructions, as "+ New Bot" does. ' +
  'Use it only when the person you work for explicitly asks for a new Bot; to delegate or background work, use create_thread instead. ' +
  'The Bot belongs to that person and is their 1:1 chat with it; it starts idle on their default agent, in your own permission mode. ' +
  'Pass instructions in the second person, drafted from what they asked for. Returns its session_id.'

const FACE_REFUSED = ' A face this team cannot pick is refused with the list it can.'
const faceRefusal = async (teamId: string | null | undefined, avatar?: string) => ({
  error: `The face ${String(avatar)} is not available to this team. Pick one from available_faces.`,
  available_faces: await pickableFaces(teamId),
})

export function createSessionTools(
  userId: string,
  conversationId: string,
  teamId: string | null | undefined,
): Record<string, ReturnType<typeof withLabel>> {
  if (!teamId) return {}

  const listShape = {
    limit: z.number().int().min(1).max(30).optional().describe('Max conversations (default 15).'),
    cursor: z.string().min(1).max(64).optional().describe('next_cursor from the previous page.'),
    search: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Substring to match against conversation titles / first messages.'),
    scope: z
      .enum(['mine', 'team'])
      .optional()
      .describe(
        "'mine' (default) lists only the user's conversations; 'team' lists every teammate's.",
      ),
    children: z
      .boolean()
      .optional()
      .describe("true lists only this conversation's sub-agents (threads nested under it)."),
    bots: z.boolean().optional().describe('true lists only Bots (conversations with a face).'),
  }
  const list_recent_conversations = withLabel(
    tool({
      description: LIST_DESCRIPTION,
      inputSchema: z.object(listShape),
      execute: async ({ limit, search, scope, cursor, children, bots }) => {
        const { conversations, nextCursor } = await getConversations(userId, {
          teamId,
          limit: limit ?? 15,
          search,
          // Sub-agents are the user's own threads, so children stays owner-scoped.
          scope: children ? 'mine' : (scope ?? 'mine'),
          cursor,
          bots,
          ...(children ? { parentSessionId: conversationId } : {}),
        })

        return {
          conversations: conversations.map((c) => conversationSummary(c, userId, conversationId)),
          next_cursor: nextCursor,
        }
      },
    }),
    listShape,
  )

  const readShape = {
    session_id: z.string().min(1).max(128).describe('Conversation to read.'),
    from_index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Message index to start from (default 0).'),
    limit: z.number().int().min(1).max(60).optional().describe('Messages per page (default 40).'),
    include_tool_details: z
      .boolean()
      .optional()
      .describe('Include tool call inputs and outputs (clipped). Default false.'),
  }
  const read_conversation = withLabel(
    tool({
      description: READ_DESCRIPTION,
      inputSchema: z.object(readShape),
      execute: async ({ session_id, from_index, limit, include_tool_details }) => {
        const page = await getConversationTranscriptForAgent(userId, {
          teamId,
          sessionId: session_id,
          fromIndex: from_index,
          limit: limit ?? 40,
          includeToolDetails: include_tool_details,
        })

        if (!page) return { error: 'Conversation not found or not readable in this workspace.' }
        const running =
          page.nextIndex === null
            ? await getLiveTurn(page.conversation.userId, page.conversation.sessionId)
            : null
        // The final message is stored a moment before the run's frames say
        // so; an assistant message stored since the turn began is that one.
        const live =
          running?.startedAt &&
          page.lastAssistantAt &&
          page.lastAssistantAt.getTime() >= Date.parse(running.startedAt)
            ? null
            : running
        const lines = live
          ? [
              ...page.lines,
              liveTurnTranscriptLine(page.conversation.messageCount, live, {
                includeToolDetails: include_tool_details,
              }),
            ]
          : page.lines

        return {
          session_id: page.conversation.sessionId,
          title: page.conversation.title,
          created_at: page.conversation.createdAt.toISOString(),
          message_count: page.conversation.messageCount,
          ...(session_id === conversationId ? { is_current_conversation: true } : {}),
          ...(page.conversation.instructions
            ? { instructions: page.conversation.instructions }
            : {}),
          turn_diagnostics: page.turnDiagnostics,
          ...(live
            ? {
                in_progress: {
                  index: page.conversation.messageCount,
                  started_at: live.startedAt,
                  last_update_at: live.updatedAt,
                },
              }
            : {}),
          transcript: lines.join('\n'),
          next_index: page.nextIndex,
        }
      },
    }),
    readShape,
  )

  const updateSelfShape = {
    onboardingComplete: z
      .literal(true)
      .optional()
      .describe(
        'Finish initial setup only after the person confirms your ongoing responsibilities. Include complete standing instructions. Answer or withdraw remaining setup questions first.',
      ),
    name: z.string().trim().min(1).max(120).optional().describe('Your new name, 1–120 characters.'),
    avatar: z
      .string()
      .regex(FACE_NAME)
      .optional()
      .describe(`Your new face, by name, such as 07-ada.${FACE_REFUSED}`),
    instructions: botInstructions
      .optional()
      .describe('Your complete standing instructions, replacing the old ones. Empty clears them.'),
  }
  const update_self = withLabel(
    tool({
      description: UPDATE_SELF_DESCRIPTION,
      inputSchema: z.object(updateSelfShape),
      execute: async ({ name, avatar, instructions, onboardingComplete }) => {
        if (onboardingComplete && !instructions?.trim())
          return {
            error: 'Include the confirmed responsibilities in instructions to finish onboarding.',
          }
        const update = {
          ...(name === undefined ? {} : { title: name }),
          ...(avatar === undefined ? {} : { avatar }),
          ...(instructions === undefined ? {} : { instructions }),
          ...(onboardingComplete ? { botOnboarding: 'completed' as const } : {}),
        }

        if (Object.keys(update).length === 0) return { error: 'Pass at least one field to change.' }
        // A Bot keeps the face it already wears, as the avatar route does.
        if (
          (await faceUnavailable(teamId, avatar)) &&
          (await getConversation(conversationId, userId, teamId))?.avatar !== avatar
        )
          return faceRefusal(teamId, avatar)
        if (!(await updateBotSelf(conversationId, userId, teamId, update))) {
          return {
            error:
              'The Bot could not be updated. It must belong to this person and team; finishing onboarding also requires active setup with no unanswered preference questions.',
          }
        }

        return { updated: Object.keys(update) }
      },
    }),
    updateSelfShape,
  )

  const createBotShape = {
    name: z.string().trim().min(1).max(120).describe('Its name, 1–120 characters.'),
    avatar: z
      .string()
      .regex(FACE_NAME)
      .optional()
      .describe(`Its face, by name, such as 07-ada; one is picked otherwise.${FACE_REFUSED}`),
    instructions: botInstructions
      .optional()
      .describe('Its standing instructions, in the second person.'),
    public: z
      .boolean()
      .optional()
      .describe(
        'Whether teammates may find it, add it to chats and message it directly. Defaults to false; set it only when the user asks.',
      ),
  }
  const create_bot = withLabel(
    tool({
      description: CREATE_BOT_DESCRIPTION,
      inputSchema: z.object(createBotShape),
      execute: async ({ name, avatar, instructions, public: visible = false }) => {
        if (await faceUnavailable(teamId, avatar)) return faceRefusal(teamId, avatar)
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
          },
        )
        const saved =
          !instructions || (await updateBotSelf(bot.sessionId, userId, teamId, { instructions }))

        return {
          session_id: bot.sessionId,
          name: bot.title,
          avatar: bot.avatar,
          public: bot.public,
          full_access: await getSessionBypass(bot.sessionId, userId),
          ...(saved ? {} : { error: 'The Bot was created, but its instructions were not saved.' }),
          _links: { web: `/teams/${teamId}/agent/${bot.sessionId}` },
        }
      },
    }),
    createBotShape,
  )

  return {
    ...createCoordinationTools(userId, conversationId, teamId),
    list_recent_conversations,
    read_conversation,
    rename_conversation: renameConversationTool(userId, conversationId, teamId),
    update_self,
    create_bot,
  }
}

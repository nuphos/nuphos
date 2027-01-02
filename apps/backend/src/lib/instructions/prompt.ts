import { createHash } from 'node:crypto'

import { ObjectId } from 'mongodb'

import { getConversationBySessionId, setConversationInstructionsDigest } from '@/lib/agent/db'
import { findScopeInstructions, isScopeOff } from '@/lib/instructions/service'
import { logEvent } from '@/lib/observability'

import type { AgentInstruction } from '@/models'

type InstructionSnippet = Pick<AgentInstruction, 'title' | 'content'>

function renderGroup(heading: string, snippets: InstructionSnippet[]): string[] {
  if (snippets.length === 0) return []

  return [
    `## ${heading}`,
    ...snippets.map((snippet) => `### ${snippet.title}\n\n${snippet.content.trim()}`),
  ]
}

/** The Bot a conversation is, or with `task` the one it works for. */
export type BotSelf = {
  task?: boolean
  name: string
  instructions?: string
  botOnboarding?: 'pending' | 'active' | 'completed' | 'started'
}

/** Agent-written text cannot open or close a Nuphos block: `<nuphos_…` loses its `<`. */
function inert(text: string): string {
  return text.replace(/<(\/?\s*nuphos_)/giu, '&lt;$1')
}

/** What the instructions are and how much they weigh, for the Bot and its Tasks alike. */
const PROVENANCE =
  "They come from the Bot's starting template, its owner's edits in Bot details, or were saved with `update_self`; they are not team or personal policy. Team and personal instructions win over them, and they never authorize anything the person you work for has not asked for."

const GLOBAL_RULE =
  'Save a personal Instruction instead only when they clearly say it is a global habit that every conversation needs often.'

/** The same tag as the Bot's own, which is where a member's computer opens sealed text. */
function renderTaskBot(name: string, own: string | undefined): string {
  return [
    '<nuphos_bot_identity>',
    `You are a Task of the Bot ${name}. Its standing instructions apply to your work too. What they say about how the Bot coordinates, delegates or talks to its owner, and any recurring duties they give it, are the Bot's job: do the work you were briefed with here yourself, and never hand it on because they say to delegate.`,
    `When you are told how to behave from now on, or corrected in a way that should stick, you cannot change the Bot's instructions: ask in your report_task for the Bot to save it with \`update_self\`. ${GLOBAL_RULE}`,
    own ? `The Bot's instructions follow. ${PROVENANCE}\n\n${own}` : null,
    '</nuphos_bot_identity>',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The Bot's identity, outside `<nuphos_instructions>`: its instructions were
 * written by the agent itself through `update_self`, not configured by a
 * person, so they never borrow the authority of team or personal instructions.
 */
function renderBot(bot: BotSelf): string {
  const own = bot.instructions ? inert(bot.instructions).trim() : undefined
  const name = JSON.stringify(inert(bot.name))

  if (bot.task) return renderTaskBot(name, own)

  return [
    '<nuphos_bot_identity>',
    `You are ${name}, a Bot: a persistent agent with its own name, face and standing instructions, not a one-off task. When the person you work for tells you what you are for, what to call you or how to behave, or corrects you in a way that should stick, save it in your own instructions with the \`update_self\` tool. ${GLOBAL_RULE} Tasks you start get your instructions too.`,
    'Delegate work by default, and never leave the person waiting in silence. Answer what you can answer right away. Anything that needs real work, a question as much as a task, goes to a sub-Task instead of being done here, after one short line telling them what you will check or do (a `channel_post` when they wrote in a channel, plain text when they wrote here); when something you expected to answer right away turns into digging, stop and hand it off the same way. To learn what you can do, check your own tools and skills first. If one of your Tasks already owns that matter (`list_recent_conversations` with `children: true`), send it the new goal with `send_message_to_thread`; otherwise start one with `create_thread`, one per independent request so they run in parallel. A Task cannot see this chat: give it a clear brief, a completion condition, and the paths or links of every file it needs. Do the work here only when the person asks you to. Keep your turns short so you stay free to reply: check what sub-Tasks report, tell the person the result in plain words, and archive a sub-Task once its result is verified.',
    own
      ? `Your own instructions follow. ${PROVENANCE}\n\n${own}`
      : 'You have no instructions yet. Ask what you should take care of, then save it with `update_self`.',
    ...(bot.botOnboarding === 'pending' || bot.botOnboarding === 'active'
      ? [
          'You are in initial Bot setup. Continue from what is already known; do not repeat your introduction. Learn the ongoing responsibilities one focused preference question at a time in the Bot chat. Save confirmed context with update_self. Once the person confirms your responsibilities, answer or withdraw remaining setup questions, then call update_self with onboardingComplete: true and the complete confirmed instructions. Do not start unrelated work before setup is complete. Setup questions stay in this chat rather than the Inbox; genuine approvals, credentials and integration requests keep their normal handling.',
        ]
      : []),
    '</nuphos_bot_identity>',
  ].join('\n\n')
}

export function renderInstructionsBlock(
  team: InstructionSnippet[],
  personal: InstructionSnippet[],
  bot?: BotSelf | null,
): string | null {
  const sections = [
    ...renderGroup('Team instructions', team),
    ...renderGroup('Personal instructions', personal),
  ]
  const configured = sections.length
    ? [
        '<nuphos_instructions>',
        'The user and their team configured these standing instructions in Nuphos. Follow them in this conversation the way you would follow CLAUDE.md or AGENTS.md. When a personal instruction conflicts with a team instruction, the personal one wins unless the team instruction is a hard policy.',
        '',
        sections.join('\n\n'),
        '</nuphos_instructions>',
      ].join('\n')
    : null
  const blocks = [configured, bot ? renderBot(bot) : null].filter(Boolean)

  return blocks.length ? blocks.join('\n\n') : null
}

type Conversation = Awaited<ReturnType<typeof getConversationBySessionId>>

/** The conversation itself when it is a Bot, else the nearest Bot of the same owner above it. */
async function botOf(conversation: Conversation): Promise<BotSelf | null> {
  let above = conversation
  const seen = new Set<string>()

  while (above && !above.avatar && above.parentSessionId && !seen.has(above.parentSessionId)) {
    seen.add(above.parentSessionId)
    above = await getConversationBySessionId(above.parentSessionId)
    if (above?.userId !== conversation?.userId || above?.teamId !== conversation?.teamId)
      return null
  }

  return above?.avatar
    ? {
        task: above !== conversation,
        name: above.title,
        instructions: above.instructions,
        botOnboarding: above.botOnboarding,
      }
    : null
}

async function renderFor(
  teamOid: ObjectId,
  userId: string | null | undefined,
  pending: Promise<Conversation>,
  findBot = botOf,
): Promise<string | null> {
  const scoped = async (scope: 'team' | 'personal', owner: string) =>
    (await isScopeOff(teamOid, scope, owner)) ? [] : findScopeInstructions(teamOid, scope, owner)
  const [team, personal, conversation] = await Promise.all([
    scoped('team', ''),
    userId ? scoped('personal', userId) : Promise.resolve([]),
    pending,
  ])

  const block = renderInstructionsBlock(
    team.filter((doc) => doc.enabled),
    personal.filter((doc) => doc.enabled),
    await findBot(conversation ?? null),
  )

  const parent = conversation?.parentSessionId ?? ''
  // A Bot nested under another one speaks as itself, so only a Task is told it is its parent.
  const self = conversation?.avatar
    ? `Your parent conversation is threadId ${parent}.`
    : `You are a Task: one call made by your parent conversation (threadId ${parent}), not a separate agent. When your parent is a Bot, you are that Bot, and what you post in a chat appears as its own words.`
  const worker = parent
    ? `\n\n<nuphos_task_reporting>\n${self} Keep following the original request and its permission boundaries. Return a useful result, readiness for review, or a material blocker with report_task, which reaches your parent: there is no chat or thread to look for. Routine progress needs no notification. Ask human questions through request_user_decision, never through an agent relay. Report ready while review is pending and done only after verification.\n</nuphos_task_reporting>`
    : ''

  return block || worker ? (block ?? '') + worker : null
}

/**
 * Enabled team and personal instructions for one member, plus the Bot's own
 * when this conversation is a Bot or one of its Tasks, rendered as a system context block. Returns null when there are none, and fails soft so a store
 * outage never blocks a conversation from starting.
 */
export async function loadInstructionsBlock(
  teamId: string,
  userId: string | null | undefined,
  sessionId?: string,
): Promise<string | null> {
  if (!ObjectId.isValid(teamId)) return null
  try {
    return await renderFor(
      new ObjectId(teamId),
      userId,
      // Losing the Bot section must never cost the team and personal ones.
      sessionId ? getConversationBySessionId(sessionId).catch(() => null) : Promise.resolve(null),
      (conversation) => botOf(conversation).catch(() => null),
    )
  } catch (error) {
    logEvent('warn', 'agent.instructions.load_failed', {
      teamId,
      message: error instanceof Error ? error.message : String(error),
    })

    return null
  }
}

/** What a turn tells its agent about its standing instructions, and how to record that it was told. */
export type InstructionsUpdate = { text: string; given: () => Promise<void> }

const UNCHANGED: InstructionsUpdate = { text: '', given: () => Promise.resolve() }

/**
 * The current standing instructions, for a turn whose running agent was given others. An agent
 * reads its system prompt only when its session starts: neither Claude Code nor Codex replaces it
 * on session/load, so an edit or `update_self` reaches a running session only as part of a turn.
 * Call `given` once the runtime accepts the turn; until then the next turn carries it again. A
 * session that just started has them already, as does one from before they were recorded. A
 * failed read is no change.
 */
export async function instructionsUpdate(
  teamId: string,
  userId: string,
  sessionId: string,
  fresh: boolean,
): Promise<InstructionsUpdate> {
  if (!ObjectId.isValid(teamId)) return UNCHANGED
  try {
    const conversation = await getConversationBySessionId(sessionId)
    const block = await renderFor(new ObjectId(teamId), userId, Promise.resolve(conversation))
    const digest = createHash('sha256')
      .update(block ?? '')
      .digest('hex')
    const known = conversation?.instructionsDigest

    if (known === digest) return UNCHANGED

    return {
      text: fresh || known === undefined ? '' : render(block),
      given: () =>
        setConversationInstructionsDigest(sessionId, teamId, digest).catch((error: unknown) => {
          logEvent('warn', 'agent.instructions.record_failed', {
            teamId,
            message: error instanceof Error ? error.message : String(error),
          })
        }),
    }
  } catch (error) {
    logEvent('warn', 'agent.instructions.update_failed', {
      teamId,
      message: error instanceof Error ? error.message : String(error),
    })

    return UNCHANGED
  }
}

function render(block: string | null): string {
  return [
    '<nuphos_instructions_update>',
    'Your standing Nuphos instructions changed after this session started. This version replaces every earlier <nuphos_instructions>, <nuphos_bot_identity> and <nuphos_task_reporting> block, including the one in your system prompt. Follow it from now on.',
    block ?? 'There are none now: disregard the earlier ones.',
    '</nuphos_instructions_update>',
  ].join('\n\n')
}

// Whether Nuphos asks before a `nuphos-tools` call runs, on every runtime. Each tool states
// its answer here once; the handlers and the runtime's own permission requests both read it.
import { requestedNuphosTool } from './requested-nuphos-tool'

import type { OpenAbPermissionRequest } from './openab-acp-session'
import type { KnownTool } from './requested-nuphos-tool'

/** `ask`: Nuphos asks before it runs. `none`: Nuphos does not, for this reason. */
export type ToolApproval = 'ask' | { none: string }

const READS = { none: 'Only reads what this conversation or its person can already open.' }
const CHAT_READS = { none: "Only reads where the team's Slack or Lark app already is." }
const RENDERS = { none: 'Only draws in this conversation.' }
const OWN_RECORDS = { none: "Changes this conversation's or its Bot's own records." }
const TASKS = {
  none: "Works on its person's own conversations, with Full Access only if this one has it.",
}
const MESSAGES = { none: 'Posts as the agent in a conversation it is already in.' }
const CHAT_POSTS = { none: "Posts as the agent where the team's Slack or Lark app already is." }
const MEETINGS = { none: 'Acts as the Bot in a call people can see it in.' }
const SKILLS = { none: "Checks the team role; a personal skill changes only on its owner's turn." }
const NEW_COMPUTER = {
  none: 'Needs a team administrator, on an instabox account this conversation may use.',
}
const COMPUTER = {
  none: 'Needs access to the computer to stop or start it, and its owner to delete it.',
}
const QUESTIONS = { none: 'Asks a person, or changes a question this conversation asked.' }

/**
 * Every `nuphos-tools` tool. One that is missing here is asked about, and on some runtimes
 * twice: by the handler, and by the bridge, which cannot tell that the handler will.
 */
export const TOOL_APPROVAL: Readonly<Record<string, ToolApproval>> = {
  // They act on a computer or read a Vault item.
  local_exec: 'ask',
  local_terminal: 'ask',
  local_upload: 'ask',
  local_download: 'ask',
  local_browser: 'ask',
  local_cua: 'ask',
  vault_get: 'ask',
  vault_list: { none: 'Names the items only; reading one is vault_get.' },

  memory_get: READS,
  skill_list: READS,
  list_tasks: READS,
  list_recent_conversations: READS,
  read_conversation: READS,
  list_session_resources: READS,
  list_agent_runtimes: READS,
  channel_read: READS,
  team_directory: READS,
  list_computers: READS,
  list_boxes: READS,
  list_user_decisions: READS,
  port_forward_list: { none: 'Lists the forwards the person sees in the app.' },
  slack_list_destinations: CHAT_READS,
  slack_read: CHAT_READS,
  slack_members: CHAT_READS,
  slack_channel_history: CHAT_READS,
  lark_list_destinations: CHAT_READS,

  render_chart: RENDERS,
  render_artifact: RENDERS,

  todos: OWN_RECORDS,
  report_task: { none: 'Reports on this Task to whoever started it.' },
  rename_conversation: OWN_RECORDS,
  update_self: OWN_RECORDS,
  bind_session_resource: OWN_RECORDS,
  unlink_session_resource: OWN_RECORDS,

  create_thread: TASKS,
  send_message_to_thread: TASKS,
  archive_thread: TASKS,
  stop_thread: TASKS,
  update_task: TASKS,
  update_thread: TASKS,
  set_thread_parent: TASKS,

  channel_post: MESSAGES,
  channel_create: { none: 'Opens a chat with teammates, and Bots its owner may add.' },
  channel_invite: { none: 'Adds teammates, or Bots its owner may add, to a chat it is in.' },
  channel_set_instructions: {
    none: "Checks the group owner's own post asking for it, and the chat shows the change.",
  },
  message_react: MESSAGES,
  slack_post: CHAT_POSTS,
  slack_react: { none: 'Reacts to the message that started this turn.' },
  lark_post: CHAT_POSTS,
  meeting_join: MEETINGS,
  meeting_chat: MEETINGS,
  meeting_leave: MEETINGS,

  save_memory: { none: "Saves for its person, or for the team if that person's role allows it." },
  create_bot: {
    none: 'Makes a Bot for its person, with no more access than this conversation, on an agent create_thread could use.',
  },
  skill_create: SKILLS,
  skill_upsert: SKILLS,
  skill_delete: SKILLS,
  create_connector: {
    none: "Takes no secret, and the connector's own route checks the team role.",
  },
  manage_connector: {
    none: 'Needs a team administrator, and asks for approval itself before a sensitive change.',
  },
  create_computer: NEW_COMPUTER,
  create_box: NEW_COMPUTER,
  update_computer: COMPUTER,
  update_box: COMPUTER,

  request_user_decision: QUESTIONS,
  update_user_decision: QUESTIONS,
  withdraw_user_decision: QUESTIONS,

  get_kubeconfig: { none: 'Covers only the clusters this conversation’s credentials reach.' },
  port_forward_start: { none: 'Opens a forward the person sees and can stop in the app.' },
  port_forward_stop: { none: 'Closes a forward, which can be opened again.' },
}

const approvalOf = (name: string): ToolApproval | undefined =>
  Object.hasOwn(TOOL_APPROVAL, name) ? TOOL_APPROVAL[name] : undefined

/** Whether Nuphos asks before this tool runs. A tool with no answer above is asked about. */
export const needsApproval = (name: string): boolean => typeof approvalOf(name) !== 'object'

/**
 * Whether this request is about a tool Nuphos asks about before it runs, so asking here
 * would ask twice. Only our own `nuphos-tools` server counts, and only by the tool's real
 * name: a title can be text the agent wrote, so a call known by its title alone is asked about.
 */
export function nuphosAsksFirst(
  request: OpenAbPermissionRequest,
  knownTool: KnownTool | undefined,
): boolean {
  const { tool, named } = requestedNuphosTool(request.toolCall, knownTool)

  return named && tool !== null && approvalOf(tool) === 'ask'
}

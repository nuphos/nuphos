// The Nuphos tools an end-to-end encrypted team's agent can call, each with the fields a call
// of it takes (nuphos/nuphos#7259). A backend test holds this list to the tools themselves.

import type { Fields } from './turn-seal.ts'

const PICKS = ['model', 'effort', 'fast', 'runtimeId']
const CARD = ['question', 'body', 'options', 'multiSelect', 'questions']

export const FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['archive_thread', ['threadId', 'archived']],
  ['bind_session_resource', ['resource']],
  ['channel_create', ['name', 'people', 'agents']],
  ['channel_invite', ['channelId', 'people', 'agents']],
  ['channel_post', ['channelId', 'text', 'files', 'replyTo', 'inThread', 'refs']],
  ['channel_read', ['channelId', 'before', 'limit']],
  ['create_bot', ['name', 'avatar', 'instructions', 'public', 'runtimeId']],
  ['create_box', ['accountId', 'name', 'vcpus']],
  ['create_computer', ['accountId', 'name', 'vcpus']],
  ['create_connector', ['connector']],
  ['create_thread', ['prompt', 'title', 'requestId', 'modelReason', ...PICKS]],
  ['get_kubeconfig', ['description', 'fresh']],
  ['list_agent_runtimes', []],
  ['list_boxes', []],
  ['list_computers', []],
  ['list_recent_conversations', ['limit', 'cursor', 'scope', 'children', 'bots']],
  ['list_session_resources', []],
  ['list_tasks', ['cursor']],
  ['list_user_decisions', []],
  ['local_browser', ['device', 'action', 'tab', 'url', 'script', 'video']],
  ['local_cua', ['device', 'tool', 'arguments', 'code', 'title', 'timeout_ms']],
  ['local_exec', ['device', 'command']],
  ['local_terminal', ['device', 'action', 'terminalId', 'data', 'cwd']],
  ['manage_connector', ['action', 'kind', 'id', 'fields', 'confirm']],
  ['message_react', ['messageId', 'emoji', 'action', 'channelId']],
  ['port_forward_list', []],
  ['port_forward_start', ['context', 'namespace', 'target', 'localPort']],
  ['port_forward_stop', ['id']],
  ['read_conversation', ['session_id', 'from_index', 'limit', 'include_tool_details']],
  ['render_artifact', ['artifactId', 'title', 'kind', 'language', 'content']],
  ['render_chart', ['type', 'title', 'description', 'xKey', 'series', 'data']],
  ['report_task', ['report_id', 'status', 'summary']],
  [
    'request_user_decision',
    [
      'category',
      'files',
      'providers',
      'credentials',
      'secretName',
      'fields',
      'site',
      'forConnector',
      'device',
      'about',
      'expiresAt',
      ...CARD,
    ],
  ],
  ['send_message_to_thread', ['threadId', 'prompt']],
  ['set_thread_parent', ['threadId', 'parentThreadId']],
  ['skill_create', ['name', 'scope', 'description', 'body', 'files']],
  ['skill_delete', ['scope', 'name']],
  ['skill_list', ['scope']],
  ['skill_upsert', ['scope', 'files']],
  ['stop_thread', ['threadId']],
  ['team_directory', ['query']],
  ['todos', ['action', 'title', 'id', 'dueAt']],
  ['unlink_session_resource', ['resourceId']],
  ['update_box', ['deviceId', 'action']],
  ['update_computer', ['deviceId', 'action']],
  ['update_self', ['onboardingComplete', 'name', 'avatar', 'instructions']],
  ['update_task', ['taskId', 'fullAccess', ...PICKS]],
  ['update_thread', ['threadId', 'fullAccess', ...PICKS]],
  ['update_user_decision', ['requestId', ...CARD]],
  ['vault_get', ['owner', 'item', 'device']],
  ['vault_list', ['device']],
  ['withdraw_user_decision', ['requestId']],
])

/** Why a tool cannot be called with `args`, if it cannot. */
export function fieldProblem(name: string, args: Fields): string | undefined {
  const fields = FIELDS.get(name)

  if (!fields)
    return 'This tool cannot be used in an encrypted team, or Nuphos on this computer needs an update.'
  const other = Object.keys(args).find((field) => field !== 'label' && !fields.includes(field))

  return other && `\`${other}\` cannot be sealed: leave it out in an encrypted team.`
}

/** The call as it leaves, its step title blanked: the apps show it from the agent's own call. */
export function untitled(name: string, args: Fields): Fields {
  const title = name === 'get_kubeconfig' ? 'description' : 'label'

  return args[title] === undefined ? args : { ...args, [title]: '-' }
}

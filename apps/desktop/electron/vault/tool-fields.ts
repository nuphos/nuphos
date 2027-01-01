// The Nuphos tools an end-to-end encrypted team's agent can call, each with the fields a call
// of it takes (nuphos/nuphos#7259): `refs.kind` is in an object, or a list of them, and `data.*`
// is a name the agent picks. A backend test holds this list to the tools themselves.

import { record } from './turn-seal.ts'

import type { Fields } from './turn-seal.ts'

const PICKS = ['model', 'effort', 'fast', 'runtimeId']
const inside = (field: string, ...names: string[]) => [field, ...names.map((x) => `${field}.${x}`)]
const CARD = [
  ...['question', 'body', 'options', 'multiSelect'],
  ...inside('questions', 'question', 'options', 'multiSelect'),
]
const UNLABELLED = new Set(['get_kubeconfig', 'local_browser', 'local_cua'])

const CALLS: [name: string, fields: string[]][] = [
  ['archive_thread', ['threadId', 'archived']],
  [
    'bind_session_resource',
    inside(
      'resource',
      ...['provider', 'installationId', 'repository', 'number', 'bindingId', 'project', 'iid'],
      ...['workspaceId', 'issueId'],
    ),
  ],
  ['channel_create', ['name', 'people', 'agents']],
  ['channel_invite', ['channelId', 'people', 'agents']],
  [
    'channel_post',
    ['channelId', 'text', 'files', 'replyTo', 'inThread', ...inside('refs', 'kind', 'id')],
  ],
  ['channel_read', ['channelId', 'before', 'limit']],
  ['channel_set_instructions', ['channelId', 'messageId', 'instructions']],
  ['create_bot', ['name', 'avatar', 'instructions', 'public', 'runtimeId']],
  ['create_box', ['accountId', 'name', 'vcpus']],
  ['create_computer', ['accountId', 'name', 'vcpus']],
  [
    'create_connector',
    inside(
      'connector',
      ...['provider', 'label', 'site', 'roleArn', 'serviceAccountEmail', 'projectId', 'tenantId'],
      ...['clientId', 'subscriptionId', 'providerId', 'oidcProviderArn', 'roleTrn', 'domainId'],
      ...['idpId', 'agencyName'],
    ),
  ],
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
  ['local_cua', ['device', 'tool', ...inside('arguments', '*'), 'code', 'title', 'timeout_ms']],
  ['local_exec', ['device', 'command']],
  ['local_terminal', ['device', 'action', 'terminalId', 'data', 'cwd']],
  ['manage_connector', ['action', 'kind', 'id', ...inside('fields', '*'), 'confirm']],
  ['message_react', ['messageId', 'emoji', 'action', 'channelId']],
  ['port_forward_list', []],
  [
    'port_forward_start',
    ['context', 'namespace', ...inside('target', 'kind', 'name', 'port'), 'localPort'],
  ],
  ['port_forward_stop', ['id']],
  ['read_conversation', ['session_id', 'from_index', 'limit', 'include_tool_details']],
  ['render_artifact', ['artifactId', 'title', 'kind', 'language', 'content']],
  [
    'render_chart',
    [
      'type',
      'title',
      'description',
      'xKey',
      ...inside('series', 'key', 'label'),
      ...inside('data', '*'),
    ],
  ],
  ['report_task', ['report_id', 'status', 'summary']],
  [
    'request_user_decision',
    [
      'category',
      'files',
      'providers',
      ...inside('credentials', 'provider', 'id', 'another'),
      'secretName',
      ...inside('fields', 'name', 'label'),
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
  [
    'skill_create',
    ['name', 'scope', 'description', 'body', ...inside('files', 'path', 'content', 'encoding')],
  ],
  ['skill_delete', ['scope', 'name']],
  ['skill_list', ['scope']],
  ['skill_upsert', ['scope', ...inside('files', 'key', 'content', 'encoding')]],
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
]

/** Most tools also take a `label`, the step's title. */
export const FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  CALLS.map(([name, fields]) => [
    name,
    new Set(UNLABELLED.has(name) ? fields : ['label', ...fields]),
  ]),
)

/** The first field in `value`, or in an object or list it holds, that is not one of `fields`. */
function unknownIn(value: unknown, fields: ReadonlySet<string>, at = ''): string | undefined {
  if (fields.has(`${at}*`)) return undefined
  const found = Array.isArray(value)
    ? value.map((item) => unknownIn(item, fields, at))
    : Object.entries(record(value) ?? {}).map(([name, one]) =>
        !name.includes('.') && fields.has(at + name)
          ? unknownIn(one, fields, `${at}${name}.`)
          : at + name,
      )

  return found.find(Boolean)
}

/** Why a tool cannot be called with `args`, if it cannot. */
export function fieldProblem(name: string, args: Fields): string | undefined {
  const fields = FIELDS.get(name)

  if (!fields)
    return 'This tool cannot be used in an encrypted team, or Nuphos on this computer needs an update.'
  const other = unknownIn(args, fields)

  return other && `\`${other}\` cannot be sealed: leave it out in an encrypted team.`
}

/** The call as it leaves, its step title blanked: the apps show it from the agent's own call. */
export function untitled(name: string, args: Fields): Fields {
  const title = name === 'get_kubeconfig' ? 'description' : 'label'

  return args[title] === undefined ? args : { ...args, [title]: '-' }
}

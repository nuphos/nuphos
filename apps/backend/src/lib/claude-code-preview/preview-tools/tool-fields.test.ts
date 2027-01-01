// The list a computer reads before it sends an encrypted team's tool call, held to the tools
// offered here: each tool and each field, also one inside another, is in the list or named below (nuphos/nuphos#7259).
import { expect, test } from 'bun:test'

import { FIELDS } from '../../../../../desktop/electron/vault/tool-fields'

import { toolModuleFromAiSdkTools } from './ai-sdk-adapter'
import { boxToolModule } from './boxes'
import { channelInstructionsToolModule } from './channel-instructions'
import { channelInviteToolModule } from './channel-invites'
import { channelToolModule } from './channels'
import { connectorToolModule } from './connectors'
import { decisionToolModule } from './decisions'
import { kubeconfigToolModule } from './kubeconfig'
import { localBrowserToolModule } from './local-browser'
import { localCuaToolModule } from './local-cua'
import { meetingToolModule } from './meetings'
import { reactionToolModule } from './reactions'
import { sessionResourceToolModule } from './session-resources'
import { threadToolModule } from './threads'

import { config } from '@/config'
import { nativeMemoryProvider } from '@/lib/agent/memory-slots/native'
import { createTodoTools } from '@/lib/agent/todos'
import { createSessionTools } from '@/lib/agent/tools-sessions'
import { createArtifactTool } from '@/lib/agent/tools-skilled/artifact-tool'
import { createChartTool } from '@/lib/agent/tools-skilled/chart-tool'
import { createLocalDownloadTool } from '@/lib/agent/tools-skilled/local-download'
import { createLocalTerminalTool } from '@/lib/agent/tools-skilled/local-terminal'
import { createLocalExecTool, createLocalTools } from '@/lib/agent/tools-skilled/local-tools'
import { createLocalUploadTool } from '@/lib/agent/tools-skilled/local-upload'
import { createVaultTools } from '@/lib/agent/tools-skilled/local-vault'
import { createSlackMessagingTools } from '@/lib/agent/tools-skilled/messaging-tools'
import { createNotificationTools } from '@/lib/agent/tools-skilled/notification-tools'
import { createTeamSkillTools } from '@/lib/agent/tools-team-skills'

const TEAM = 'a'.repeat(24)
const ctx = { userId: 'u', teamId: TEAM, sessionId: 'c', locale: 'en' }
const devices = [{ deviceId: 'mac', label: 'Mac', platform: 'darwin' }]
const turn = { userId: 'u', teamId: TEAM, sessionId: 'c' } as never

/**
 * Not in an encrypted team's calls. A tool: the server does not offer it there, or refuses it, as
 * it does memory, meetings, files and other chat apps. A field: a computer does not seal it, or it
 * has no use there.
 */
const LEFT_OUT = new Set([
  ...['memory_get', 'save_memory'],
  ...['meeting_join', 'meeting_chat', 'meeting_leave'],
  ...['slack_react', 'slack_channel_history', 'slack_search'],
  ...['slack_list_destinations', 'slack_post', 'slack_read', 'slack_members'],
  ...['lark_list_destinations', 'lark_post'],
  ...['local_upload', 'local_download'],
  'rename_conversation',
  'channel_post artifacts',
  'channel_post decision',
  'list_recent_conversations search',
  'local_browser fields',
  'local_exec call',
  'local_terminal call',
  'report_task data',
])

type Schema = Partial<Record<'anyOf' | 'oneOf' | 'allOf', Schema[]>> & {
  type?: string
  properties?: Record<string, Schema>
  items?: Schema
  additionalProperties?: Schema | boolean
}

/** The fields of `schema`, each with the names of those it is in; `*` is any name. */
function fieldsOf(schema: Schema, at = ''): string[] {
  const { anyOf = [], oneOf = [], allOf = [], items, type, properties } = schema
  const { additionalProperties = type === 'object' && !properties } = schema
  const more = [...anyOf, ...oneOf, ...allOf, ...(items ? [items] : [])]

  return [
    ...more.flatMap((one) => fieldsOf(one, at)),
    ...(at && additionalProperties ? [`${at}*`] : []),
    ...Object.entries(properties ?? {}).flatMap(([name, one]) => [
      at + name,
      ...fieldsOf(one, `${at}${name}.`),
    ]),
  ]
}

test('an encrypted team’s computer knows every tool and every field it takes', () => {
  const { recall } = config.meetings

  config.meetings.recall = {} as typeof recall
  const meetings = meetingToolModule()

  config.meetings.recall = recall
  const notify = createNotificationTools({ slackOutbound: null, larkOutbound: null })
  const offered = [
    toolModuleFromAiSdkTools({
      ...createSessionTools('u', 'c', TEAM),
      ...createTodoTools('u', 'c', TEAM),
      ...createTeamSkillTools('u', TEAM, { conversationId: 'c' }),
      ...createLocalTools(true),
      ...createVaultTools(devices, turn),
      ...nativeMemoryProvider.tools?.create({} as never),
      ...createSlackMessagingTools({ react: {}, history: {}, search: {} } as never),
      ...notify.slackNotificationTools,
      ...notify.larkNotificationTools,
      render_chart: createChartTool(TEAM),
      render_artifact: createArtifactTool(),
      local_exec: createLocalExecTool(devices, turn),
      local_terminal: createLocalTerminalTool(devices, turn),
      local_upload: createLocalUploadTool(devices, turn),
      local_download: createLocalDownloadTool(devices, turn),
    }),
    boxToolModule(ctx),
    channelInstructionsToolModule(),
    channelInviteToolModule(),
    channelToolModule(true),
    connectorToolModule(ctx),
    decisionToolModule(),
    kubeconfigToolModule(),
    localBrowserToolModule,
    localCuaToolModule,
    meetings,
    reactionToolModule(),
    sessionResourceToolModule(),
    threadToolModule(),
  ].flatMap((module) => module.definitions) as { name: string; inputSchema: Schema }[]
  const known = new Set(
    offered.flatMap(({ name, inputSchema }) => [
      name,
      ...fieldsOf(inputSchema).map((field) => `${name} ${field}`),
    ]),
  )
  const left = (one: string) =>
    [...LEFT_OUT].some(
      (out) => one === out || one.startsWith(`${out} `) || one.startsWith(`${out}.`),
    )
  const listed = [...FIELDS].flatMap(([name, fields]) => [
    name,
    ...[...fields].map((field) => `${name} ${field}`),
  ])
  const sorted = (all: string[]) => [...all].sort((a, b) => a.localeCompare(b))

  expect(sorted(listed)).toEqual(sorted([...known].filter((one) => !left(one))))
  // What is gone by now is not left out either.
  expect([...LEFT_OUT].filter((one) => !known.has(one))).toEqual([])
})

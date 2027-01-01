// The list a computer reads before it sends an encrypted team's tool call, held to the tools
// offered here: a tool or a field of one is in the list, or named below (nuphos/nuphos#7259).
import { expect, test } from 'bun:test'

import { FIELDS } from '../../../../../desktop/electron/vault/tool-fields'

import { toolModuleFromAiSdkTools } from './ai-sdk-adapter'
import { boxToolModule } from './boxes'
import { channelInviteToolModule } from './channel-invites'
import { channelToolModule } from './channels'
import { connectorToolModule } from './connectors'
import { decisionToolModule } from './decisions'
import { kubeconfigToolModule } from './kubeconfig'
import { localBrowserToolModule } from './local-browser'
import { localCuaToolModule } from './local-cua'
import { reactionToolModule } from './reactions'
import { sessionResourceToolModule } from './session-resources'
import { threadToolModule } from './threads'

import { createTodoTools } from '@/lib/agent/todos'
import { createSessionTools } from '@/lib/agent/tools-sessions'
import { createArtifactTool } from '@/lib/agent/tools-skilled/artifact-tool'
import { createChartTool } from '@/lib/agent/tools-skilled/chart-tool'
import { createLocalTerminalTool } from '@/lib/agent/tools-skilled/local-terminal'
import { createLocalExecTool, createLocalTools } from '@/lib/agent/tools-skilled/local-tools'
import { createVaultTools } from '@/lib/agent/tools-skilled/local-vault'
import { createTeamSkillTools } from '@/lib/agent/tools-team-skills'

const TEAM = 'a'.repeat(24)
const ctx = { userId: 'u', teamId: TEAM, sessionId: 'c', locale: 'en' }
const devices = [{ deviceId: 'mac', label: 'Mac', platform: 'darwin' }]
const turn = { userId: 'u', teamId: TEAM, sessionId: 'c' } as never

/** Left out of an encrypted team's calls: what a computer does not seal, or has no use there. */
const LEFT_OUT: Record<string, string[] | 'tool'> = {
  channel_post: ['decision'],
  list_recent_conversations: ['search'],
  local_browser: ['fields'],
  local_exec: ['call'],
  local_terminal: ['call'],
  rename_conversation: 'tool',
  report_task: ['data'],
}

test('an encrypted team’s computer knows every tool and every field it takes', () => {
  const offered = [
    toolModuleFromAiSdkTools({
      ...createSessionTools('u', 'c', TEAM),
      ...createTodoTools('u', 'c', TEAM),
      ...createTeamSkillTools('u', TEAM, { conversationId: 'c' }),
      ...createLocalTools(true),
      ...createVaultTools(devices, turn),
      render_chart: createChartTool(TEAM),
      render_artifact: createArtifactTool(),
      local_exec: createLocalExecTool(devices, turn),
      local_terminal: createLocalTerminalTool(devices, turn),
    }),
    boxToolModule(ctx),
    channelInviteToolModule(),
    channelToolModule(true),
    connectorToolModule(ctx),
    decisionToolModule(),
    kubeconfigToolModule(),
    localBrowserToolModule,
    localCuaToolModule,
    reactionToolModule(),
    sessionResourceToolModule(),
    threadToolModule(),
  ].flatMap((module) => module.definitions) as { name: string; inputSchema: object }[]
  const expected = offered
    .filter(({ name }) => LEFT_OUT[name] !== 'tool')
    .map(({ name, inputSchema }) => {
      const fields = Object.keys((inputSchema as { properties?: object }).properties ?? {})

      return [name, new Set(fields.filter((x) => x !== 'label' && !LEFT_OUT[name]?.includes(x)))]
    }) as [string, Set<string>][]

  expect(new Map([...FIELDS].map(([name, fields]) => [name, new Set(fields)]))).toEqual(
    new Map(expected),
  )
})

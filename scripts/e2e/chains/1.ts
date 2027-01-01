// Chain 1 (#5893): one CI runner, on one stack and one Desktop app, in this order.
import { agentEvents } from '../agent-log.ts'
import { agentWordScenarios } from '../agent-word-scenarios.ts'
import { archivePopoverScenarios } from '../archive-popover-scenarios.ts'
import { archiveSharedTaskScenarios } from '../archive-shared-task-scenarios.ts'
import { avatarBackgroundScenarios } from '../avatar-background-scenarios.ts'
import { createBotScenario, finishBotSetupScenario } from '../bot-chat-scenarios.ts'
import { botTriggerRowScenarios } from '../bot-trigger-row-scenarios.ts'
import { chain } from '../chain.ts'
import { connectorScenarios } from '../connector-scenarios.ts'
import { connectorSharingFlow } from '../connector-sharing-scenarios.ts'
import { forkSharedTaskScenarios } from '../fork-shared-task-scenarios.ts'
import { instructionScenarios } from '../instruction-scenarios.ts'
import { leaveChatScenarios } from '../leave-chat-scenarios.ts'
import { leaveTaskScenarios } from '../leave-task-scenarios.ts'
import { linkChipScenarios } from '../link-chip-scenarios.ts'
import { longTranscriptScenarios } from '../long-transcript-scenarios.ts'
import { mcpCredentialDefaultsScenarios } from '../mcp-credential-defaults-scenarios.ts'
import { mcpDefaultsScenarios } from '../mcp-defaults-scenarios.ts'
import { mediaViewerScenarios } from '../media-viewer-scenarios.ts'
import { memberInviteScenarios } from '../member-invite-scenarios.ts'
import { mentionScenarios } from '../mention-scenarios.ts'
import { newGroupChatScenarios } from '../new-group-chat-scenarios.ts'
import { personalAccountScenarios } from '../personal-accounts-scenarios.ts'
import { anotherAccountScenarios } from '../another-account-scenarios.ts'
import { personalConnectScenarios } from '../personal-connect-scenarios.ts'
import { personalCredentialScenarios } from '../personal-credential-scenarios.ts'
import { until } from '../processes.ts'
import { questionScenarios } from '../question-scenarios.ts'
import { reloadScenarios } from '../reload-scenarios.ts'
import { replyFileScenarios } from '../reply-file-scenarios.ts'
import { runEndTraceScenario } from '../run-end-trace-scenario.ts'
import { sessionResourceScenarios } from '../session-resource-scenarios.ts'
import { sidebarScenarios } from '../sidebar-scenarios.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'
import { teammateBotScenarios } from '../teammate-bot-scenarios.ts'
import { triggerHistoryScenarios } from '../trigger-history-scenarios.ts'
import { triggerScenarios } from '../trigger-scenarios.ts'
import { turnScenarios } from '../turn-scenarios.ts'
import { unstoredChatScenarios } from '../unstored-chat-scenarios.ts'
import { newTask, send } from '../ui.ts'
import { usageScenarios } from '../usage-scenarios.ts'
import { voiceScenarios } from '../voice-scenarios.ts'
import { webhookSecretScenarios } from '../webhook-secret-scenarios.ts'

chain('1', [
  ...signInScenarios,
  ...sidebarScenarios,
  ...reloadScenarios,
  {
    // The flow #3012 was reported in: the sidebar is on Bots, the page a new team opens on.
    // The connector's CLI (`aws`) has to be on the PATH for the dialog to offer the agent.
    name: 'set up a cloud connector with the agent from the Bots page, and the setup turn runs',
    run: async (page, stack) => {
      await page.getByRole('button', { name: 'Connectors', exact: true }).click()
      await page.getByRole('button', { name: 'Add AWS' }).click()
      await page.getByRole('button', { name: /Set up in a task/ }).click()
      await page.getByText('ACK E2E_DELIVERY:missing').waitFor()
      await until('the setup prompt to reach the agent', async () =>
        agentEvents(stack).includes('finish E2E_DELIVERY:missing'),
      )
      // Back where a new team starts, for the scenarios that follow.
      await page.getByRole('tab', { name: 'Bots' }).click()
    },
  },
  createBotScenario,
  finishBotSetupScenario,
  ...mcpDefaultsScenarios,
  ...mcpCredentialDefaultsScenarios,
  ...teammateBotScenarios,
  ...leaveTaskScenarios,
  ...archiveSharedTaskScenarios,
  ...forkSharedTaskScenarios,
  ...archivePopoverScenarios,
  ...leaveChatScenarios,
  ...memberInviteScenarios,
  ...newGroupChatScenarios,
  ...avatarBackgroundScenarios,
  {
    name: 'start a Task, send a message and read the reply',
    run: async (page) => {
      await newTask(page)
      await send(page, 'Say hello E2E_DELIVERY:first')
      await page.getByText('ACK E2E_DELIVERY:first').waitFor()
    },
  },
  // A second app of its own, behind a proxy that holds its send, which it quits again.
  ...unstoredChatScenarios,
  ...linkChipScenarios,
  ...voiceScenarios,
  ...personalCredentialScenarios,
  ...personalConnectScenarios,
  ...anotherAccountScenarios,
  ...personalAccountScenarios,
  ...mentionScenarios,
  ...sessionResourceScenarios,
  // Before the Stop scenarios: a Stop while its turn was being saved was lost (#3403).
  ...longTranscriptScenarios,
  ...replyFileScenarios,
  ...mediaViewerScenarios,
  ...agentWordScenarios,
  ...turnScenarios,
  ...questionScenarios,
  ...triggerScenarios,
  ...instructionScenarios,
  ...botTriggerRowScenarios,
  ...webhookSecretScenarios,
  ...triggerHistoryScenarios,
  ...usageScenarios,
  ...connectorScenarios,
  {
    name: 'connector sharing enforces ownership and role boundaries',
    run: async (_page, stack) => connectorSharingFlow(stack),
    expected: /"error_code":"binding_members_retired"/,
  },
  runEndTraceScenario,
])

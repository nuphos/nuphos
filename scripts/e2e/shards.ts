// The main scenarios, cut into the shards CI runs on runners of their own (#4471, #5669).
// A scenario picks up where the one before it left the app, so one that needs something
// made earlier stays in its maker's shard; the Bot chats are one run and set the slowest.
import { accessScenarios } from './access-scenarios.ts'
import { agentEvents } from './agent-log.ts'
import { archivePopoverScenarios } from './archive-popover-scenarios.ts'
import { archiveSharedTaskScenarios } from './archive-shared-task-scenarios.ts'
import { agentWordScenarios } from './agent-word-scenarios.ts'
import { approvalFeedbackScenarios } from './approval-feedback-scenarios.ts'
import { avatarBackgroundScenarios } from './avatar-background-scenarios.ts'
import {
  botChatScenarios,
  createBotScenario,
  finishBotSetupScenario,
} from './bot-chat-scenarios.ts'
import { botTriggerRowScenarios } from './bot-trigger-row-scenarios.ts'
import { botTurnScenarios } from './bot-turn-scenarios.ts'
import { botImportModeScenarios } from './bot-import-mode-scenarios.ts'
import { cliBrowserScenarios } from './cli-browser-scenarios.ts'
import { commandScenarios } from './command-scenarios.ts'
import { computerCardScenarios } from './computer-card-scenarios.ts'
import { computerScenarios } from './computer-scenarios.ts'
import { connectorSharingFlow } from './connector-sharing-scenarios.ts'
import { computersEntryScenarios } from './computers-entry-scenarios.ts'
import { computerSettingsScenarios } from './computer-settings-scenarios.ts'
import { computerUpdateScenarios } from './computer-update-scenarios.ts'
import { customProviderScenarios } from './custom-provider-scenarios.ts'
import { mcpFileScenarios } from './mcp-file-scenarios.ts'
import { mcpArchiveScenarios } from './mcp-archive-scenarios.ts'
import { connectorScenarios } from './connector-scenarios.ts'
import { dashboardScenarios } from './dashboard-scenarios.ts'
import { dashboardUiScenarios } from './dashboard-ui-scenarios.ts'
import { reloadScenarios } from './reload-scenarios.ts'
import { teamSwitchTasksScenarios } from './team-switch-tasks-scenarios.ts'
import { desktopScreenScenarios } from './desktop-screen-scenarios.ts'
import { installScenarios } from './install-scenarios.ts'
import { leaveChatScenarios } from './leave-chat-scenarios.ts'
import { newGroupChatScenarios } from './new-group-chat-scenarios.ts'
import { leaveTaskScenarios } from './leave-task-scenarios.ts'
import { linkChipScenarios } from './link-chip-scenarios.ts'
import { longTranscriptScenarios } from './long-transcript-scenarios.ts'
import { mcpDefaultsScenarios } from './mcp-defaults-scenarios.ts'
import { mcpCredentialDefaultsScenarios } from './mcp-credential-defaults-scenarios.ts'
import { mcpAgentTokenScenarios } from './mcp-agent-token-scenarios.ts'
import { mcpScenarios } from './mcp-scenarios.ts'
import { modelRecoveryScenarios } from './model-recovery-scenarios.ts'
import { moveMidTurnScenarios } from './move-mid-turn-scenarios.ts'
import { emailDomainScenarios } from './email-domain-scenarios.ts'
import { fallbackScenarios } from './fallback-scenarios.ts'
import { formScenario } from './form-scenario.ts'
import { mcpNotificationScenarios } from './mcp-notification-scenarios.ts'
import { mediaViewerScenarios } from './media-viewer-scenarios.ts'
import { memberStreamScenarios } from './member-stream-scenarios.ts'
import { mentionScenarios } from './mention-scenarios.ts'
import { newTaskGreetingScenario } from './new-task-greeting-scenario.ts'
import { offlineScenarios } from './offline-scenarios.ts'
import { opencodeProviderScenarios } from './opencode-provider-scenarios.ts'
import { agentProviderScenarios } from './agent-provider-scenarios.ts'
import { outdatedTurnScenarios } from './outdated-turn-scenarios.ts'
import { personalAccountScenarios } from './personal-accounts-scenarios.ts'
import { personalConnectScenarios } from './personal-connect-scenarios.ts'
import { personalCredentialScenarios } from './personal-credential-scenarios.ts'
import { until } from './processes.ts'
import { providerUnreachableScenarios } from './provider-unreachable-scenarios.ts'
import { proxyScenarios } from './proxy-scenarios.ts'
import { questionScenarios } from './question-scenarios.ts'
import { replyFileScenarios } from './reply-file-scenarios.ts'
import { runEndTraceScenario } from './run-end-trace-scenario.ts'
import { runtimeScenarios } from './runtime-scenarios.ts'
import { runtimeSettingsScenarios } from './runtime-settings-scenarios.ts'
import { settingsHistoryScenarios } from './settings-history-scenarios.ts'
import { sidebarPageScenarios } from './sidebar-page-scenarios.ts'
import { sidebarPollScenarios } from './sidebar-poll-scenarios.ts'
import { botFoldScenarios, sidebarScenarios } from './sidebar-scenarios.ts'
import { signInScenarios } from './sign-in-scenarios.ts'
import { skillScenarios } from './skill-scenarios.ts'
import { subscriptionUsageScenarios } from './subscription-usage-scenarios.ts'
import { splitPaneScenarios } from './split-pane-scenarios.ts'
import { sessionResourceScenarios } from './session-resource-scenarios.ts'
import { sessionRevokedScenario } from './session-revoked-scenario.ts'
import { stepUpScenarios } from './step-up-scenarios.ts'
import { deleteTeamStepUpScenario } from './delete-team-step-up-scenario.ts'
import { twoFactorResumeScenarios } from './two-factor-resume-scenarios.ts'
import { teammateBotScenarios } from './teammate-bot-scenarios.ts'
import { terminalScenarios } from './terminal-scenarios.ts'
import { threadModeScenario, threadScenarios } from './thread-scenarios.ts'
import { triggerHistoryScenarios } from './trigger-history-scenarios.ts'
import { instructionScenarios } from './instruction-scenarios.ts'
import { triggerScenarios } from './trigger-scenarios.ts'
import { usageQueueScenarios } from './usage-queue-scenarios.ts'
import { triggerLinkScenarios } from './trigger-link-scenarios.ts'
import { slowPsScenarios } from './slow-ps-scenarios.ts'
import { tunnelScenarios } from './tunnel-scenarios.ts'
import { turnScenarios } from './turn-scenarios.ts'
import { voiceScenarios } from './voice-scenarios.ts'
import { webhookScenarios } from './webhook-scenarios.ts'
import { newTask, send } from './ui.ts'
import { usageScenarios } from './usage-scenarios.ts'
import { webhookSecretScenarios } from './webhook-secret-scenarios.ts'

import type { Scenario } from './ui.ts'

const shard1: Scenario[] = [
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
  ...archivePopoverScenarios,
  ...leaveChatScenarios,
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
  ...linkChipScenarios,
  ...voiceScenarios,
  ...personalCredentialScenarios,
  ...personalConnectScenarios,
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
  },
  runEndTraceScenario,
]

const shard1b: Scenario[] = [
  ...signInScenarios,
  createBotScenario,
  finishBotSetupScenario,
  // Turns two-factor authentication on for this account, and off again.
  ...stepUpScenarios,
  // Also turns two-factor authentication on and off, and deletes a team it creates.
  deleteTeamStepUpScenario,
  ...twoFactorResumeScenarios,
  ...accessScenarios,
  // A second app of its own, signed in with a gmail.com address, which it quits again.
  ...emailDomainScenarios,
  ...runtimeScenarios,
  // After runtimeScenarios: it runs a Task on the second agent, which one of those needs unused.
  ...usageQueueScenarios,
  ...moveMidTurnScenarios,
  ...customProviderScenarios,
  ...opencodeProviderScenarios,
  ...agentProviderScenarios,
  ...runtimeSettingsScenarios,
  ...botTurnScenarios,
  ...providerUnreachableScenarios,
  // It needs the Bot the access scenarios create.
  ...computersEntryScenarios,
  // It removes a member from the team.
  ...dashboardScenarios,
  // Right after the one above: it opens the dashboards that scenario leaves behind.
  ...dashboardUiScenarios,
  // Right after the one above, which leaves the app in another team: it switches back.
  ...teamSwitchTasksScenarios,
  // Right after the one above, back on a Task that 404s: its new Task leaves it.
  // It needs the Bot the access scenarios create. It leaves the window split, then closes a pane.
  ...splitPaneScenarios,
  // Makes its own Task and Bot, so it can sit here while the main window is still in use.
  ...triggerLinkScenarios,
  // After every turn of this shard: it reads what the backend logged for them.
  runEndTraceScenario,
  // Self-contained, so they balance the shards from here (#5695): about 37 seconds for slow
  // ps and 36 for each proxy, which 2b no longer waits on.
  ...slowPsScenarios,
  // Another app of its own per proxy, reaching the backend only through it, which it quits again.
  ...proxyScenarios,
]

const bots: Scenario[] = [
  ...signInScenarios,
  createBotScenario,
  ...botChatScenarios,
  runEndTraceScenario,
]

const shard2: Scenario[] = [
  ...signInScenarios,
  ...computerScenarios,
  ...subscriptionUsageScenarios,
  ...computerUpdateScenarios,
  ...computerSettingsScenarios,
  ...mcpFileScenarios,
  ...mcpArchiveScenarios,
  ...desktopScreenScenarios,
  ...computerCardScenarios,
  ...commandScenarios,
  ...threadScenarios,
  ...settingsHistoryScenarios,
  newTaskGreetingScenario,
  ...offlineScenarios,
  ...mcpNotificationScenarios,
  ...webhookScenarios,
]

const shard2b: Scenario[] = [
  ...signInScenarios,
  // The laptop the turns below run on.
  ...computerScenarios,
  // Before the laptop's turns: a new Task over MCP starts where the last Task ran.
  ...mcpAgentTokenScenarios,
  ...outdatedTurnScenarios,
  ...mcpScenarios,
  ...skillScenarios,
  ...approvalFeedbackScenarios,
  threadModeScenario,
  ...botFoldScenarios,
  ...sidebarPageScenarios,
  // Makes 450 group chats and archives them again.
  ...sidebarPollScenarios,
  ...fallbackScenarios,
  ...memberStreamScenarios,
  // A computer of its own, which it stops and forgets again.
  ...modelRecoveryScenarios,
  // A second computer of its own, which it stops again.
  ...tunnelScenarios,
  ...terminalScenarios,
  ...cliBrowserScenarios,
  // Imports a Bot of its own and makes another with "+".
  ...botImportModeScenarios,
  // Last: this computer has Claude Code from then on.
  ...installScenarios,
  formScenario,
  // Last of all: it signs the app out.
  sessionRevokedScenario,
]

// The keys are the E2E_SHARD values the e2e job in ci.yml runs, one runner each;
// scripts/e2e/affected.ts reads these arrays to tell which shards a change reaches.
export const shards: Record<string, Scenario[]> = {
  '1': shard1,
  '1b': shard1b,
  bots,
  '2': shard2,
  '2b': shard2b,
}

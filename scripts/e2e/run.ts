// `bun run e2e`: the Desktop app against a real backend, database and OpenAB, with a
// deterministic agent in place of a model. Each scenario is a flow a person takes.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { accessScenarios } from './access-scenarios.ts'
import { agentEvents } from './agent-log.ts'
import { archivePopoverScenarios } from './archive-popover-scenarios.ts'
import { archiveSharedTaskScenarios } from './archive-shared-task-scenarios.ts'
import { agentWordScenarios } from './agent-word-scenarios.ts'
import { approvalFeedbackScenarios } from './approval-feedback-scenarios.ts'
import { avatarBackgroundScenarios } from './avatar-background-scenarios.ts'
import { backendFailures, backendLines } from './backend-log.ts'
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
import { startDesktop } from './desktop.ts'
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
import { artifacts, stopAll, until } from './processes.ts'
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
import { startStack } from './stack.ts'
import { stepUpScenarios } from './step-up-scenarios.ts'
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

import type { Desktop } from './desktop.ts'
import type { Scenario } from './ui.ts'

// CI runs the main scenarios as five shards on five runners (#4471, #4445, #5669), each
// on a stack of its own that it signs in to. A scenario picks up where the one before it
// left the app, so a scenario that needs something made earlier stays in its maker's
// shard, and a shard that needs it made again starts by making it (createBotScenario).
// The shards are cut where the measured time evens out; the Bot chats are one run in
// one chat and cannot be cut, so they set the slowest shard. `bun run e2e` runs them all.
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
  ...slowPsScenarios,
  // Another app of its own per proxy, reaching the backend only through it, which it quits again.
  ...proxyScenarios,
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
const shards: Record<string, Scenario[]> = {
  '1': shard1,
  '1b': shard1b,
  bots,
  '2': shard2,
  '2b': shard2b,
}
const shard = process.env.E2E_SHARD
if (shard && !(shard in shards))
  throw new Error(`E2E_SHARD=${shard} is none of ${Object.keys(shards).join(', ')}`)
// Without a shard, every shard in turn, each in a process and on a stack of its own as on CI:
// one stack cannot run them back to back, since each starts from a new sign-in.
if (!shard) {
  for (const name of Object.keys(shards)) {
    const dir = `${artifacts}/${name}`
    mkdirSync(dir, { recursive: true })
    const { status } = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      stdio: 'inherit',
      env: { ...process.env, E2E_SHARD: name, E2E_ARTIFACTS: dir },
    })
    if (status !== 0) process.exit(1)
  }
  process.exit(0)
}
const selected = shards[shard]

let desktop: Desktop | undefined
let failed = false

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()

  desktop = await startDesktop(stack.apiUrl)
  desktop.page.setDefaultTimeout(30_000)
  for (const [index, scenario] of selected.entries()) {
    await desktop.traceNextScenario()
    const from = backendLines()

    await scenario.run(desktop.page, stack, desktop)
    const failures = backendFailures(from, scenario.expected)

    await desktop.page.screenshot({ path: `${artifacts}/${String(index + 1)}.png` })
    if (failures.length > 0)
      throw new Error(`"${scenario.name}" made the backend fail:\n${failures.join('\n')}`)
    console.log(`PASS ${scenario.name}`)
  }
  console.log('PASS Desktop end-to-end (real backend, MongoDB and OpenAB; fixture agent)')
} catch (error) {
  failed = true
  console.error(error)
  console.error(`FAIL: logs, the last screenshot and trace.zip are in ${artifacts}`)
} finally {
  await desktop?.close(failed)
  await stopAll()
  if (desktop) rmSync(desktop.profile, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)

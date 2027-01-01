// Chain 1b (#5893): one CI runner, on one stack and one Desktop app, in this order.
import { accessScenarios } from '../access-scenarios.ts'
import { agentProviderScenarios } from '../agent-provider-scenarios.ts'
import { antigravityFirstRunScenarios } from '../antigravity-first-run-scenarios.ts'
import { createBotScenario, finishBotSetupScenario } from '../bot-chat-scenarios.ts'
import { botTurnScenarios } from '../bot-turn-scenarios.ts'
import { chain } from '../chain.ts'
import { computersEntryScenarios } from '../computers-entry-scenarios.ts'
import { customProviderScenarios } from '../custom-provider-scenarios.ts'
import { customRuntimeScenarios } from '../custom-runtime-scenarios.ts'
import { dashboardRetirementScenario } from '../dashboard-retirement-scenario.ts'
import { dashboardScenarios } from '../dashboard-scenarios.ts'
import { dashboardUiScenarios } from '../dashboard-ui-scenarios.ts'
import { deleteTeamStepUpScenario } from '../delete-team-step-up-scenario.ts'
import { emailDomainScenarios } from '../email-domain-scenarios.ts'
import { filePreviewScenarios } from '../file-preview-scenarios.ts'
import { forgottenSessionScenarios } from '../forgotten-session-scenarios.ts'
import { grokFreeUsageScenarios } from '../grok-free-usage-scenarios.ts'
import { moveMidTurnScenarios } from '../move-mid-turn-scenarios.ts'
import { opencodeProviderScenarios } from '../opencode-provider-scenarios.ts'
import {
  codexAccountBotScenarios,
  providerUnreachableScenarios,
} from '../provider-unreachable-scenarios.ts'
import { proxyScenarios } from '../proxy-scenarios.ts'
import { runEndTraceScenario } from '../run-end-trace-scenario.ts'
import { runtimeScenarios } from '../runtime-scenarios.ts'
import { runtimeSettingsScenarios } from '../runtime-settings-scenarios.ts'
import { serverProviderScenarios } from '../server-provider-scenarios.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'
import { slowPsScenarios } from '../slow-ps-scenarios.ts'
import { spendLimitScenarios } from '../spend-limit-scenarios.ts'
import { splitPaneScenarios } from '../split-pane-scenarios.ts'
import { stepUpScenarios } from '../step-up-scenarios.ts'
import { teamSwitchTasksScenarios } from '../team-switch-tasks-scenarios.ts'
import { triggerLinkScenarios } from '../trigger-link-scenarios.ts'
import { twoFactorResumeScenarios } from '../two-factor-resume-scenarios.ts'
import { usageQueueScenarios } from '../usage-queue-scenarios.ts'

chain('1b', [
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
  ...grokFreeUsageScenarios,
  ...moveMidTurnScenarios,
  ...customProviderScenarios,
  ...antigravityFirstRunScenarios,
  ...customRuntimeScenarios,
  ...opencodeProviderScenarios,
  ...agentProviderScenarios,
  ...serverProviderScenarios,
  ...runtimeSettingsScenarios,
  ...botTurnScenarios,
  ...providerUnreachableScenarios,
  ...filePreviewScenarios,
  // It needs the Bot the access scenarios create.
  ...computersEntryScenarios,
  // It removes a member from the team.
  ...dashboardScenarios,
  dashboardRetirementScenario,
  // It opens the dashboards the two above leave behind.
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
  // Late, as both leave the E2E Bot's last turn failed. The spend limit goes last: it holds the
  // Bot's queue until the limit resets, so no later message reaches its agent.
  ...codexAccountBotScenarios,
  // Makes a Bot of its own, which it leaves answering.
  ...forgottenSessionScenarios,
  ...spendLimitScenarios,
  // Self-contained, so they balance the shards from here (#5695): about 37 seconds for slow
  // ps and 36 for each proxy, which 2b no longer waits on.
  ...slowPsScenarios,
  // Another app of its own per proxy, reaching the backend only through it, which it quits again.
  ...proxyScenarios,
])

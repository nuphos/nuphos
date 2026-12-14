// Chain 2 (#5893): one CI runner, on one stack and one Desktop app, in this order.
import { chain } from '../chain.ts'
import { commandScenarios } from '../command-scenarios.ts'
import { computerCardSameScreenScenario } from '../computer-card-same-screen-scenario.ts'
import { computerCardScenarios } from '../computer-card-scenarios.ts'
import { computerScenarios } from '../computer-scenarios.ts'
import { computerSettingsScenarios } from '../computer-settings-scenarios.ts'
import { computerUpdateScenarios } from '../computer-update-scenarios.ts'
import { desktopRefusalScenario } from '../desktop-refusal-scenario.ts'
import { desktopScreenScenarios } from '../desktop-screen-scenarios.ts'
import { mcpArchiveScenarios } from '../mcp-archive-scenarios.ts'
import { mcpFileScenarios } from '../mcp-file-scenarios.ts'
import { mcpNotificationScenarios } from '../mcp-notification-scenarios.ts'
import { newTaskGreetingScenario } from '../new-task-greeting-scenario.ts'
import { offlineScenarios } from '../offline-scenarios.ts'
import { settingsHistoryScenarios } from '../settings-history-scenarios.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'
import { subscriptionUsageScenarios } from '../subscription-usage-scenarios.ts'
import { teamRoleScenarios } from '../team-role-scenarios.ts'
import { threadScenarios } from '../thread-scenarios.ts'
import { webhookScenarios } from '../webhook-scenarios.ts'

chain('2', [
  ...signInScenarios,
  ...computerScenarios,
  ...subscriptionUsageScenarios,
  ...computerUpdateScenarios,
  ...computerSettingsScenarios,
  ...mcpFileScenarios,
  ...mcpArchiveScenarios,
  ...desktopScreenScenarios,
  desktopRefusalScenario,
  ...computerCardScenarios,
  computerCardSameScreenScenario,
  ...commandScenarios,
  ...threadScenarios,
  ...settingsHistoryScenarios,
  ...teamRoleScenarios,
  newTaskGreetingScenario,
  ...offlineScenarios,
  ...mcpNotificationScenarios,
  ...webhookScenarios,
])

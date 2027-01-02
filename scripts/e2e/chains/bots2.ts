// Chain bots2 (#5893): one CI runner, on one stack and one Desktop app, in this order.
import { botBrowserScenario } from '../bot-browser-scenario.ts'
import { createBotScenario } from '../bot-chat-scenarios.ts'
import { botDmScenarios } from '../bot-dm-scenarios.ts'
import { botPersonaLimitScenarios } from '../bot-persona-limit-scenarios.ts'
import { botPersonalConnectScenarios } from '../bot-personal-connect-scenarios.ts'
import { botUnreadScenarios } from '../bot-unread-scenarios.ts'
import { browserCommentScenario } from '../browser-comment-scenario.ts'
import { browserSelfCloseScenario } from '../browser-self-close-scenario.ts'
import { chain } from '../chain.ts'
import { chatArtifactScenarios } from '../chat-artifact-scenarios.ts'
import { channelAwayScenarios } from '../channel-away-scenarios.ts'
import { channelRestartScenarios } from '../channel-restart-scenarios.ts'
import { botChatDismissScenarios } from '../chat-dismiss-scenarios.ts'
import { replyDiskScenario } from '../reply-disk-scenario.ts'
import { runEndTraceScenario } from '../run-end-trace-scenario.ts'
import { sidebarNavScenarios } from '../sidebar-nav-scenarios.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'

chain('bots2', [
  ...signInScenarios,
  createBotScenario,
  { name: 'a reply and low disk warning remain visible together', run: replyDiskScenario },
  ...botUnreadScenarios,
  ...botDmScenarios,
  ...chatArtifactScenarios,
  ...channelAwayScenarios,
  ...channelRestartScenarios,
  ...sidebarNavScenarios,
  ...botPersonalConnectScenarios,
  ...botChatDismissScenarios,
  ...botPersonaLimitScenarios,
  botBrowserScenario,
  browserCommentScenario,
  browserSelfCloseScenario,
  runEndTraceScenario,
])

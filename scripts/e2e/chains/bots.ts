// Chain bots (#5893): one CI runner, on one stack and one Desktop app, in this order.
import { botChatScenarios, createBotScenario } from '../bot-chat-scenarios.ts'
import { botPersonalConnectScenarios } from '../bot-personal-connect-scenarios.ts'
import { chain } from '../chain.ts'
import { botChatDismissScenarios } from '../chat-dismiss-scenarios.ts'
import { runEndTraceScenario } from '../run-end-trace-scenario.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'

chain('bots', [
  ...signInScenarios,
  createBotScenario,
  ...botChatScenarios,
  ...botPersonalConnectScenarios,
  ...botChatDismissScenarios,
  runEndTraceScenario,
])

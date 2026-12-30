// Chain bots (#5893): one CI runner, on one stack and one Desktop app, in this order. It holds the
// channel scenarios, a new one of which is a file in ../channel; bots2 has the other Bot chats.
import { createBotScenario } from '../bot-chat-scenarios.ts'
import { botWorkingDotsScenarios } from '../bot-working-dots-scenarios.ts'
import { chain } from '../chain.ts'
import { channelScenarios } from '../channel-scenarios.ts'
import { runEndTraceScenario } from '../run-end-trace-scenario.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'

chain('bots', [
  ...signInScenarios,
  createBotScenario,
  ...channelScenarios,
  // Not in bots2: its E2E_HOLD prompts stay in the Bot chat's history, which a new session reads.
  ...botWorkingDotsScenarios,
  runEndTraceScenario,
])

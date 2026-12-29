// Chain 2b (#5893): one CI runner, on one stack and one Desktop app, in this order.
import { antigravityTerminalSignInScenarios } from '../antigravity-terminal-sign-in-scenarios.ts'
import { approvalInboxScenario } from '../approval-inbox-scenario.ts'
import { approvalFeedbackScenarios } from '../approval-feedback-scenarios.ts'
import { botImportModeScenarios } from '../bot-import-mode-scenarios.ts'
import { botImportRuntimeScenarios } from '../bot-import-runtime-scenarios.ts'
import { chain } from '../chain.ts'
import { cliBrowserScenarios } from '../cli-browser-scenarios.ts'
import { codexDeviceCodeScenarios } from '../codex-device-code-scenarios.ts'
import { composerScenario } from '../composer-scenario.ts'
import { fallbackScenarios } from '../fallback-scenarios.ts'
import { formScenario } from '../form-scenario.ts'
import { installScenarios } from '../install-scenarios.ts'
import { instructionsSettingsScenarios } from '../instructions-settings-scenarios.ts'
import { mcpAgentTokenScenarios } from '../mcp-agent-token-scenarios.ts'
import { mcpRefusalScenarios } from '../mcp-refusal-scenarios.ts'
import { mcpScenarios } from '../mcp-scenarios.ts'
import { memberStreamScenarios } from '../member-stream-scenarios.ts'
import { modelRecoveryScenarios } from '../model-recovery-scenarios.ts'
import { outdatedTurnScenarios } from '../outdated-turn-scenarios.ts'
import { sessionRevokedScenario } from '../session-revoked-scenario.ts'
import { sidebarPageScenarios } from '../sidebar-page-scenarios.ts'
import { sidebarPollScenarios } from '../sidebar-poll-scenarios.ts'
import { botFoldScenarios } from '../sidebar-scenarios.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'
import { skillScenarios } from '../skill-scenarios.ts'
import { terminalScenarios } from '../terminal-scenarios.ts'
import { threadModeScenario } from '../thread-scenarios.ts'
import { tunnelScenarios } from '../tunnel-scenarios.ts'
import { whatsappScenarios } from '../whatsapp-scenarios.ts'

chain('2b', [
  ...signInScenarios,
  composerScenario,
  // computerScenarios run in chain 2 only (#6183).
  ...mcpAgentTokenScenarios,
  ...outdatedTurnScenarios,
  ...mcpScenarios,
  ...mcpRefusalScenarios,
  ...skillScenarios,
  ...instructionsSettingsScenarios,
  ...approvalFeedbackScenarios,
  approvalInboxScenario,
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
  ...botImportRuntimeScenarios,
  // Imports a Bot of its own and makes another with "+".
  ...botImportModeScenarios,
  ...whatsappScenarios,
  // Last: this computer has Claude Code from then on.
  ...installScenarios,
  ...antigravityTerminalSignInScenarios,
  // Adds a Codex of its own and removes it again.
  ...codexDeviceCodeScenarios,
  formScenario,
  // Last of all: it signs the app out.
  sessionRevokedScenario,
])

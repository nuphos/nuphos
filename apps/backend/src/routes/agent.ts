import './agent/routes-chat'
import './agent/routes-chat-post'
import './agent/routes-memories'
import './agent/routes-memories-insights'
import './agent/routes-memories-item'
import './agent/routes-conversations'
import './agent/routes-session-resources'
import './agent/routes-suggestions'
import './agent/routes-conversations-mutations'
import './agent/routes-conversation-title'
import './agent/routes-message-reactions'
import './agent/routes-conversation-move'
import './agent/routes-conversations-avatar'
import './agent/routes-conversations-pinned-boards'
import './agent/routes-bots-make'
import './agent/routes-bot-faces'
import './agent/routes-bot-guest-chats'
import './agent/routes-conversations-slack-pickup'
import './agent/routes-conversations-read'
import './agent/routes-conversations-watch'
import './agent/routes-conversation-queue'
import './agent/routes-conversation-decisions'
import './agent/routes-tool-approvals'
import './agent/routes-conversation-browser'
import './agent/routes-plans'
import './agent/routes-auto-mode'
import './agent/routes-devices'
import './agent/routes-device-runtime'
import './agent/routes-group-photo'

import { agent } from './agent/router'
import { channelRoutes } from './agent/routes-channels'
import { conversationParticipantsRoutes } from './agent/routes-conversation-participants'
import { createDeviceAccessAuditRoutes } from './agent/routes-devices-access-audit'
import { createDeviceShareRoutes } from './agent/routes-devices-share'
import { sessionConfigRoutes } from './agent/routes-session-config'

agent.route('/', conversationParticipantsRoutes.mount())
agent.route('/', sessionConfigRoutes.mount())
agent.route('/', createDeviceShareRoutes())
agent.route('/', createDeviceAccessAuditRoutes())
agent.route('/', channelRoutes.mount())

export { chatSurfaceMessage } from './agent/chat-surface'
export { launchQueuedChatTurn } from './agent/session-queue-turn'
export { resolveTriggerCredentialAccess } from './agent/credential-access'
export { renderAgentCredentialPrompt } from './agent/credential-prompt'
export { resolveAgentCredentialAccess } from './agent/credential-resolve'
export { renderPermissionWallPrompt } from './agent/permission-wall'
export { agent } from './agent/router'
export { drainInFlightAgentRuns } from './agent/run-frames'
export { startAgentRunStallSweeper } from './agent/run-stall'
export {
  admitChannelTurn,
  claimAgentRunForSession,
  claimAgentRunOrEnqueue,
  hasActiveAgentRunForSession,
} from './agent/run-registry'
export { resolveVerifiedTeamId } from './agent/team-scope'
export { runAgentForTrigger } from './agent/trigger-run'

export type { AgentRunOutcome } from './agent/run-pump-helpers'
export type { ClaimOrEnqueueResult } from './agent/run-registry'
export type { AgentRunFrameSink, TriggerRunParams } from './agent/trigger-run'

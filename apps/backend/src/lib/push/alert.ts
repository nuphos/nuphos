import type { SessionAps } from './live-activity-quiet'
import type { notificationIdentity } from './notification-identity'

export type Alert = {
  title: string
  body: string
  subtitle?: string
  sessionId?: string
  teamId?: string
  aps?: SessionAps
  speaker?: ReturnType<typeof notificationIdentity> // Not the conversation it opens: a Bot in a channel.
  mention?: boolean // Limited and collapsed apart from the conversation's other alerts.
  invite?: boolean // Limited apart from the conversation's other alerts.
}

/** A mention's own collapse ID, so the conversation's next push does not replace it. */
export const mentionCollapseId = ({ mention, sessionId }: Alert) =>
  mention && sessionId ? `mention:${sessionId}` : undefined

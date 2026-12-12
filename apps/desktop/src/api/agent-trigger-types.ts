export type AgentTriggerType = 'cron' | 'webhook' | 'composio'

/** An email or calendar Trigger: the account event it wakes on, through Composio. */
export type AgentTriggerComposio = {
  /** e.g. `gmail.new_message`, `google-calendar.event_starting_soon`. */
  event: string
  /** The Personal Credential whose connected account is watched. */
  credentialId: string
  /** As the backend stores it; a field this build does not know is still shown. */
  config?: {
    query?: string
    labelIds?: string
    calendarId?: string
    minutesBeforeStart?: number
    [field: string]: string | number | undefined
  }
}

// Who created the trigger: absent/'user' = this UI or the API. 'agent' (the
// removed agent trigger tools) and 'automation' only appear on older rows.
export type AgentTriggerSource = 'user' | 'agent' | 'automation'
export type AgentTrigger = {
  scheduleDescription?: string
  canDelete?: boolean
  canManage?: boolean
  nextRunAt?: string | null
  id: string
  userId: string
  createdByUserId?: string
  executionPrincipalUserId?: string
  executionAuthorizationStatus?: 'unchecked' | 'valid' | 'invalid'
  executionAuthorizationCheckedAt?: string
  executionAuthorizationError?: string
  teamId?: string
  name: string
  triggerType: AgentTriggerType
  cronExpression?: string
  timeZone?: string
  /** Every fire is delivered into this conversation instead of a new one. */
  targetSessionId?: string
  messageTemplate: string
  enabled: boolean
  quietWhenNoPost?: boolean
  source?: AgentTriggerSource
  sourceContext?: { sessionId?: string }
  // Auto-disable time (expiry sweep) — set on time-boxed / automation triggers.
  expiresAt?: string
  // Webhook flood guard: min seconds between runs (unset = server default).
  minIntervalSeconds?: number
  // Webhook and email/calendar Triggers: an event that fails these rules starts no turn.
  payloadFilters?: { path: string; in?: string[]; notIn?: string[] }[]
  composio?: AgentTriggerComposio
  lastRunAt?: string
  /** A scheduled fire last reached the worker, whatever the turn's outcome. */
  lastFiredAt?: string
  /** Due time of the latest scheduled fire that never ran; cleared by the next fire. */
  missedRunAt?: string
  createdAt: string
  updatedAt: string
  // Present only on the single-trigger GET and the create POST; stripped from
  // list responses to avoid shipping every secret on every refresh.
  webhookSecret?: string
}

export type UpdateAgentTriggerInput = {
  name?: string
  messageTemplate?: string
  cronExpression?: string
  /** Moves delivery to another conversation; a Trigger cannot be unbound. */
  targetSessionId?: string
  enabled?: boolean
  quietWhenNoPost?: boolean
}

export type DeleteAgentTriggerResult = { ok: true; deleted: true }

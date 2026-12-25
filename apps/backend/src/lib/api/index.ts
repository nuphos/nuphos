import { mergeAreas } from '@/routes/registry/merge-areas'

import { conversationSettingsApiOperations } from './conversation-settings'
import { credentialApiOperations } from './credentials'
import { feedbackApiOperations } from './feedback'
import { oauthApiOperations } from './oauth'
import { planApiOperations } from './plans'
import { reminderApiOperations } from './reminders'
import { triggerHistoryApiOperations } from './trigger-history'
import { zeaburProviderApiOperations } from './zeabur-providers'

/** The `openapi` part of every documented route, by route id, in the order of the document. */
export const atlasApiOperations = mergeAreas(
  credentialApiOperations,
  conversationSettingsApiOperations,
  zeaburProviderApiOperations,
  planApiOperations,
  feedbackApiOperations,
  oauthApiOperations,
  triggerHistoryApiOperations,
  reminderApiOperations,
)

export type { ApiOperation, ApiOperations, ApiAuth, HttpMethod } from './registry'

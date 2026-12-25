import { mergeAreas } from '@/routes/registry/merge-areas'

import { agentCredentialOperations } from './credentials/operations-agent'
import { firebaseOperations } from './credentials/firebase'
import { infraCredentialOperations } from './credentials/operations-infra'

export { agentCredentialSelectionSchema } from './credentials/agent-schemas'
export { gcpCloudRunServicePathSchema } from './credentials/paths'

export const credentialApiOperations = mergeAreas(
  agentCredentialOperations,
  infraCredentialOperations,
  firebaseOperations,
)

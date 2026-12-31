// The backend's single source of truth for environment variables. The value
// each key takes — and the comment explaining it — lives in one of the section
// modules under `src/config/`; this file only composes them into the `config`
// object every other module imports. Nothing outside `src/config.ts` and
// `src/config/` may read process.env (config.env-sync.test.ts enforces both
// that and .env.example staying in sync with the sections).

import { agentConfig } from './config/agent'
import { boxConfig } from './config/box'
import { byosCloudConfig } from './config/byos-cloud'
import { byosIntegrationsConfig } from './config/byos-integrations'
import { claudeCodePreviewConfig } from './config/claude-code-preview'
import { coreConfig } from './config/core'
import { dashboardsConfig } from './config/dashboards'
import { meetingsConfig } from './config/meetings'
import { messagingConfig } from './config/messaging'
import { monidConfig } from './config/monid'
import { otelConfig } from './config/otel'
import { platformConfig } from './config/platform'
import { storageConfig } from './config/storage'
import { voiceConfig } from './config/voice'
import { webhooksConfig } from './config/webhooks'
import { webrtcConfig } from './config/webrtc'

export const config = {
  ...coreConfig(),
  ...platformConfig(),
  ...messagingConfig(),
  // Split across two modules purely for size: the cloud half is the federated
  // credential machinery, the integrations half is the per-team SaaS keys.
  byos: {
    ...byosCloudConfig(),
    ...byosIntegrationsConfig(),
  },
  otel: otelConfig(),
  ...storageConfig(),
  agent: agentConfig(),
  claudeCodePreview: claudeCodePreviewConfig(),
  dashboards: dashboardsConfig(),
  box: boxConfig(),
  voice: voiceConfig(),
  meetings: meetingsConfig(),
  monid: monidConfig(),
  webhooks: webhooksConfig(),
  webrtc: webrtcConfig(),
}

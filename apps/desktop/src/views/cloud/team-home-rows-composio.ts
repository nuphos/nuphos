import { api } from '../../api'
import { t } from '../../i18n/index.ts'

import type { IntegrationPlatformRow, OpenConnectorInfo } from './team-home-bind'
import type {
  CanvaIntegration,
  FigmaIntegration,
  SupabaseIntegration,
  VercelIntegration,
} from '../../types'

type ComposioProvider = 'figma' | 'supabase' | 'vercel' | 'canva'

// Composio connectors share one row shape; only the provider and unbind call differ.
export function buildComposioRows({
  teamId,
  figmaIntegrations,
  supabaseIntegrations,
  vercelIntegrations,
  canvaIntegrations,
  onOpenConnectorInfo,
}: {
  teamId: string
  figmaIntegrations: FigmaIntegration[]
  supabaseIntegrations: SupabaseIntegration[]
  vercelIntegrations: VercelIntegration[]
  canvaIntegrations: CanvaIntegration[]
  onOpenConnectorInfo: OpenConnectorInfo
}): IntegrationPlatformRow[] {
  const rows = (
    provider: ComposioProvider,
    fallback: string,
    integrations: (FigmaIntegration | SupabaseIntegration | VercelIntegration | CanvaIntegration)[],
    unbind: (teamId: string, integrationId: string) => Promise<void>,
  ) =>
    integrations.map((integration) => ({
      key: `${provider}:${integration.id}`,
      provider,
      account: integration.label,
      principal: integration.email || integration.handle || fallback,
      status: fallback,
      onAction: () =>
        onOpenConnectorInfo({ provider, connectorId: integration.id, name: integration.label }),
      onDelete: () => unbind(teamId, integration.id),
    }))

  return [
    ...rows('figma', t('Figma account'), figmaIntegrations, api.atlasUnbindFigmaIntegration),
    ...rows(
      'supabase',
      t('Supabase account'),
      supabaseIntegrations,
      api.atlasUnbindSupabaseIntegration,
    ),
    ...rows('vercel', t('Vercel account'), vercelIntegrations, api.atlasUnbindVercelIntegration),
    ...rows('canva', t('Canva account'), canvaIntegrations, api.atlasUnbindCanvaIntegration),
  ]
}

import { CloudLogo } from '../../components/CloudLogo'
import { LinearMark } from '../../components/LinearMark'

import type { AddIntegrationKey } from '../addIntegrationCatalog'

export function CatalogLogo({
  provider,
  size = 20,
}: {
  provider: AddIntegrationKey
  size?: number
}) {
  if (provider === 'linear') return <LinearMark size={size} />

  return <CloudLogo provider={provider} size={size} />
}

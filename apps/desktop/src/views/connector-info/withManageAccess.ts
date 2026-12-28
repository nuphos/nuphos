import { t } from '../../i18n'

import type { OnpremCluster } from '../../types'
import type { ConnectorInfoAction } from './ConnectorInfoPage'

/** On-prem clusters edit their access credential from the detail view. */
export function withManageAccess(
  actions: ConnectorInfoAction[],
  cluster: OnpremCluster | undefined,
  open: (cluster: OnpremCluster) => void,
): ConnectorInfoAction[] {
  return cluster
    ? [...actions, { label: t('Manage access'), onOpen: () => open(cluster) }]
    : actions
}

import {
  Gauge as GaugeIcon,
  PanelsTopLeft as PanelsTopLeftIcon,
  TriangleAlert as TriangleAlertIcon,
  Bell,
  Database,
  GitPullRequest,
  LayoutDashboard,
  ShieldAlert,
  Workflow,
} from 'lucide-react'

import { t } from '../../i18n'
import { groupByConnectorCategory } from '../../lib/connectorCategories'
import { TEAM_SIDEBAR_NAV_ITEMS } from '../../lib/teamOverviewNav'
import { UiIcon } from '../ui/ui-icon'

import type { Item, Section } from './types'

export function betterStackSections(): Section[] {
  return [
    {
      title: t('Uptime'),
      items: [
        {
          key: 'betterstack.monitors',
          label: t('Monitors'),
          iconNode: <UiIcon size={14} icon={GaugeIcon} className="w-3.5 h-3.5 text-tertiary" />,
          enabled: true,
        },
        {
          key: 'betterstack.incidents',
          label: t('Incidents'),
          iconNode: (
            <UiIcon size={14} icon={TriangleAlertIcon} className="w-3.5 h-3.5 text-tertiary" />
          ),
          enabled: true,
        },
      ],
    },
    {
      title: t('Telemetry'),
      items: [
        {
          key: 'betterstack.sources',
          label: t('Sources'),
          iconNode: <UiIcon size={14} icon={Database} className="w-3.5 h-3.5 text-tertiary" />,
          enabled: true,
        },
        {
          key: 'betterstack.dashboards',
          label: t('Dashboards'),
          iconNode: (
            <UiIcon size={14} icon={PanelsTopLeftIcon} className="w-3.5 h-3.5 text-tertiary" />
          ),
          enabled: true,
        },
      ],
    },
  ]
}

export function uptimeKumaSections(): Section[] {
  return [
    {
      title: t('Uptime'),
      items: [
        {
          key: 'uptime-kuma.monitors',
          label: t('Monitors'),
          iconNode: <UiIcon size={14} icon={GaugeIcon} className="w-3.5 h-3.5 text-tertiary" />,
          enabled: true,
        },
      ],
    },
  ]
}

export function complianceSections(provider: 'secureframe' | 'vanta'): Section[] {
  return [
    {
      title: provider === 'vanta' ? 'Vanta' : 'Secureframe',
      items: [
        { key: 'compliance.tests', label: t('Failed Tests'), icon: ShieldAlert, enabled: true },
      ],
    },
  ]
}

export function teamSections(
  rootIntegrations: Item[] = [],
  rootIntegrationsLoading = false,
  /** Undefined while the first listing loads. */
  agentSessionItems?: Item[],
): Section[] {
  const connectorGroups = groupByConnectorCategory(rootIntegrations)
  // While the integrations load there is nothing to group yet; a title-less
  // section carries the skeleton so the nav doesn't jump on arrival. It has to
  // stay title-less: every connector group folds at rest, so borrowing one's
  // title would render the skeleton inside a collapsed group and hide it.
  const loadingPlaceholder: Section[] =
    rootIntegrationsLoading && connectorGroups.length === 0 ? [{ items: [], loading: true }] : []

  return [
    {
      items: TEAM_SIDEBAR_NAV_ITEMS.map((item) => ({
        key: item.key,
        label: item.label,
        icon: item.icon,
        enabled: true,
      })),
    },
    // Split into Chats and Tasks by withChatSections.
    { title: 'Agents', items: agentSessionItems ?? [], loading: !agentSessionItems },
    ...loadingPlaceholder,
    ...connectorGroups.map(({ category, items }) => ({
      title: category.label,
      items,
    })),
  ]
}

export function grafanaSections(instanceName: string): Section[] {
  return [
    {
      title: instanceName,
      items: [
        {
          key: 'observability.dashboards',
          label: t('Dashboards'),
          icon: LayoutDashboard,
          enabled: true,
        },
        {
          key: 'observability.alerts',
          label: t('Alerts'),
          icon: Bell,
          enabled: true,
        },
        {
          key: 'observability.datasources',
          label: t('Datasources'),
          icon: Database,
          enabled: true,
        },
      ],
    },
  ]
}

export function repositorySections(repoName: string): Section[] {
  return [
    {
      title: repoName,
      items: [
        {
          key: 'github.prs',
          label: t('PRs'),
          icon: GitPullRequest,
          enabled: true,
        },
        {
          key: 'github.actions',
          label: t('Workflows'),
          icon: Workflow,
          enabled: true,
        },
      ],
    },
  ]
}

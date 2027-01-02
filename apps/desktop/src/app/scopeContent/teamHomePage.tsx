import { ChartNoAxesColumn } from 'lucide-react'

import { t } from '../../i18n'
import { TeamHomeView } from '../../views/TeamHomeView'

import type { ScopeRenderContext } from './context'

export function renderTeamHomePage(ctx: ScopeRenderContext) {
  return ctx.renderPage(
    'team.home',
    t('Stats'),
    <ChartNoAxesColumn className="size-3.5 text-tertiary" strokeWidth={1.8} />,
    <TeamHomeView
      teamId={ctx.scope.teamId}
      refreshKey={ctx.refreshKey}
      isTeamAdmin={ctx.isTeamAdmin}
      onOpenConversation={ctx.onOpenConversation}
      onOpenLink={ctx.onOpenNodeLink}
    />,
  )
}

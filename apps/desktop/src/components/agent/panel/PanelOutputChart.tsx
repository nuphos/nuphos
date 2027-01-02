import { memo } from 'react'

import { ChartPlot } from '../../ChartPlot'

import type { ChartPayload } from '../chartPayload'

/** Chart content for a pinned panel; PinCard owns its title/chrome. */
export const PanelOutputChart = memo(
  ({ payload, fill = false }: { payload: ChartPayload; fill?: boolean }) => (
    <div className={fill ? 'h-full py-1' : 'py-1'}>
      <ChartPlot payload={payload} fill={fill} />
    </div>
  ),
)

PanelOutputChart.displayName = 'PanelOutputChart'

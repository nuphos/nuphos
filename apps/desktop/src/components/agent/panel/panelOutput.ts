// A Board runner's validated output. The `chart` variant is ChartPayload-shaped so it feeds
// straight into components/agent/Chart.tsx via tryParseChartPayload.
export type PanelOutput =
  | {
      kind: 'chart'
      type: 'area' | 'bar' | 'line'
      title: string
      description?: string
      xKey: string
      series: { key: string; label?: string }[]
      data: Record<string, string | number | null>[]
      stacked?: boolean
    }
  | {
      kind: 'scalar'
      title: string
      value: number
      unit: 'usd' | 'count' | 'percent'
      deltaPct?: number
      sublabel?: string
    }
  | {
      kind: 'table'
      title: string
      columns: { key: string; label?: string; numeric?: boolean }[]
      rows: Record<string, string | number | null>[]
    }

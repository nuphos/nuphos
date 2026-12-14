import { ReactFlow, Background, Controls, MarkerType, Position } from '@xyflow/react'
import { useCallback, useMemo, useState } from 'react'

import type { Edge, Node, OnNodesChange } from '@xyflow/react'

import '@xyflow/react/dist/style.css'
import { useTheme } from '../../hooks/useTheme'
import { DEFAULT_FIT_PADDING, reactFlowProps, selectionAfter } from '../../lib/reactFlow'

import { buildGraph } from './graph'

import type { RegistrySnapshot } from './types'

const COL = 300
const ROW = 46

// Dependency mind-map. Mirrors the architecture Canvas's ReactFlow usage:
// `forceColorMode` from the theme, hidden attribution, uniform pane background.
export function TokenGraph({
  registry,
  includeIsolated,
  onSelect,
}: {
  registry: RegistrySnapshot
  includeIsolated: boolean
  onSelect?: (name: string) => void
}) {
  const { resolved: colorMode } = useTheme()

  const { nodes, edges } = useMemo(() => {
    const g = buildGraph(registry, includeIsolated)

    const byDepth = new Map<number, string[]>()

    for (const n of g.nodes) {
      const arr = byDepth.get(n.depth) ?? []

      arr.push(n.name)
      byDepth.set(n.depth, arr)
    }
    const pos = new Map<string, { x: number; y: number }>()

    for (const [depth, list] of byDepth) {
      list.sort((a, b) => a.localeCompare(b))
      list.forEach((name, i) => pos.set(name, { x: depth * COL, y: i * ROW }))
    }

    const rfNodes: Node[] = g.nodes.map((n) => ({
      id: n.name,
      position: pos.get(n.name)!,
      // Higher-depth (semantic) tokens sit to the right and point left at the
      // literals they reference — so source handles face left, targets right.
      sourcePosition: Position.Left,
      targetPosition: Position.Right,
      data: {
        label: (
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span
              style={{
                width: 12,
                height: 12,
                flexShrink: 0,
                borderRadius: 3,
                border: '1px solid rgba(128,128,128,0.4)',
                background: `rgb(var(${n.name}))`,
              }}
            />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {n.name.replace('--color-', '')}
            </span>
          </span>
        ),
      },
      style: {
        fontSize: 11,
        padding: '4px 8px',
        borderRadius: 6,
        border: '1px solid rgb(var(--color-line-control))',
        background: 'rgb(var(--color-background-elevated))',
        color: 'rgb(var(--color-text-secondary))',
        width: COL - 48,
        textAlign: 'left' as const,
      },
    }))

    const rfEdges: Edge[] = g.edges.map((e) => ({
      id: `${e.from}->${e.to}`,
      source: e.from,
      target: e.to,
      style: { stroke: 'rgb(var(--color-line-control))' },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 12,
        height: 12,
        color: 'rgb(var(--color-text-tertiary))',
      },
    }))

    return { nodes: rfNodes, edges: rfEdges }
  }, [registry, includeIsolated])

  // The graph is laid out here, so React Flow only reports selection back.
  // React Flow 12 kept a dragged node selected without this; 13 does not.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const onNodesChange: OnNodesChange = useCallback((changes) => {
    const selections = changes.getByType('select')

    setSelected((prev) => selectionAfter(prev, selections))
  }, [])
  const shownNodes = useMemo(
    () => nodes.map((n) => (selected.has(n.id) ? { ...n, selected: true } : n)),
    [nodes, selected],
  )

  return (
    <ReactFlow
      nodes={shownNodes}
      edges={edges}
      onNodesChange={onNodesChange}
      {...reactFlowProps(colorMode)}
      fitView
      fitViewOptions={{ padding: DEFAULT_FIT_PADDING }}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      elementsSelectable
      onNodeClick={(_e, n) => onSelect?.(n.id)}
      style={{ background: 'rgb(var(--color-background-base))' }}
    >
      <Background />
      <Controls showInteractive={false} />
    </ReactFlow>
  )
}

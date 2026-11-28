/**
 * Top-down lineage chart: parents above, children below, one edge per
 * parent→veteran link (grandparents are NOT drawn — they live in the detail
 * panel). Layout comes from the core's layer/order; nodes are HTML cards over
 * an SVG edge layer. Provider-free: the page supplies `renderNode`.
 */
import type { ReactNode } from 'react';
import type { GraphEdge, LineageGraph as Graph } from '@/core/loopLineage';

export const NODE_W = 210;
export const NODE_H = 120;
const GAP_X = 28;
const GAP_Y = 64;
const PAD = 20;

export interface EdgeStyle {
  color: string;
  /** SVG stroke-dasharray, e.g. '6 5'; undefined = solid. */
  dash?: string;
  dimmed: boolean;
  title: string;
}

export function LineageGraph({
  graph,
  renderNode,
  edgeStyle,
}: {
  graph: Graph;
  renderNode: (id: string) => ReactNode;
  edgeStyle: (e: GraphEdge) => EdgeStyle;
}) {
  const widest = Math.max(1, ...graph.layers.map((l) => l.length));
  const width = PAD * 2 + widest * NODE_W + (widest - 1) * GAP_X;
  const height = PAD * 2 + graph.layers.length * NODE_H + Math.max(0, graph.layers.length - 1) * GAP_Y;

  const pos = new Map<string, { x: number; y: number }>();
  graph.layers.forEach((l, li) => {
    const rowW = l.length * NODE_W + (l.length - 1) * GAP_X;
    const x0 = (width - rowW) / 2;
    l.forEach((id, i) => pos.set(id, { x: x0 + i * (NODE_W + GAP_X), y: PAD + li * (NODE_H + GAP_Y) }));
  });

  // Draw dimmed edges first so highlighted lines sit on top.
  const edges = graph.edges.map((e) => ({ e, s: edgeStyle(e) })).sort((a, b) => Number(b.s.dimmed) - Number(a.s.dimmed));

  return (
    <div className="lp-graph" style={{ width, height }}>
      <svg className="lp-graph-edges" width={width} height={height} aria-hidden="true">
        {edges.map(({ e, s }) => {
          const a = pos.get(e.from);
          const b = pos.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + NODE_W / 2, y1 = a.y + NODE_H;
          const x2 = b.x + NODE_W / 2, y2 = b.y;
          const my = (y1 + y2) / 2;
          return (
            <path
              key={`${e.from}>${e.to}:${e.match.slot}`}
              d={`M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`}
              fill="none"
              stroke={s.color}
              strokeWidth={s.dimmed ? 1.5 : 2.5}
              strokeDasharray={s.dash}
              opacity={s.dimmed ? 0.25 : 0.9}
            >
              <title>{s.title}</title>
            </path>
          );
        })}
      </svg>
      {[...pos].map(([id, p]) => (
        <div key={id} className="lp-graph-slot" data-node-id={id} style={{ left: p.x, top: p.y, width: NODE_W, height: NODE_H }}>
          {renderNode(id)}
        </div>
      ))}
    </div>
  );
}

// Basic SVG chart renderer: column, bar, line, area, pie, doughnut (plus
// stacked variants), enough to show RDL charts faithfully in shape and data.

import type { EChart } from "./nodes";
import { chartPalette } from "./evaluate";
import { formatNumber } from "../expr/format";

const FONT = "Segoe UI, Arial, sans-serif";

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * p;
}

export function ChartView({ node }: { node: EChart }) {
  const W = node.width;
  const H = node.height;
  const colors = chartPalette(node.palette);
  const color = (i: number, s?: string) => s ?? colors[i % colors.length];
  const type = node.chartType.toLowerCase();
  const stacked = /stacked/i.test(node.subtype ?? "") || /stacked/i.test(type);
  const titleH = node.title ? 20 : 0;
  const isPie = type === "pie" || type === "doughnut" || type === "funnel" || type === "pyramid";
  const legendItems = isPie ? node.categories : node.series.map((s) => s.name);
  const showLegend = node.legend && legendItems.length > 0 && !(legendItems.length === 1 && !legendItems[0]);
  const legendW = showLegend ? Math.min(140, W * 0.3) : 0;

  if (node.noData) {
    return (
      <svg width={W} height={H} style={{ display: "block" }}>
        {node.title && (
          <text x={W / 2} y={15} textAnchor="middle" fontSize={13} fontWeight={600} fontFamily={FONT}>
            {node.title}
          </text>
        )}
        <text x={W / 2} y={H / 2} textAnchor="middle" fontSize={12} fill="#666" fontFamily={FONT}>
          {node.noData}
        </text>
      </svg>
    );
  }

  const plot = { x: 8, y: titleH + 8, w: W - legendW - 16, h: H - titleH - 16 };
  const elements: React.ReactNode[] = [];

  if (isPie) {
    const vals = node.categories.map((_, ci) => node.series.reduce((s, se) => s + Math.max(0, se.values[ci] ?? 0), 0));
    const total = vals.reduce((s, v) => s + v, 0) || 1;
    const r = Math.max(10, Math.min(plot.w, plot.h) / 2 - 4);
    const cx = plot.x + plot.w / 2;
    const cy = plot.y + plot.h / 2;
    let a0 = -Math.PI / 2;
    vals.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const x0 = cx + r * Math.cos(a0);
      const y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1);
      const y1 = cy + r * Math.sin(a1);
      const d = v >= total ? `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy} Z` : `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} Z`;
      elements.push(<path key={`p${i}`} d={d} fill={color(i)} stroke="#fff" strokeWidth={1} />);
      const lbl = node.series[0]?.labels?.[i];
      if (lbl) {
        const am = (a0 + a1) / 2;
        elements.push(
          <text key={`l${i}`} x={cx + r * 0.65 * Math.cos(am)} y={cy + r * 0.65 * Math.sin(am)} textAnchor="middle" fontSize={10} fontFamily={FONT}>
            {lbl}
          </text>,
        );
      }
      a0 = a1;
    });
    if (type === "doughnut") elements.push(<circle key="hole" cx={cx} cy={cy} r={r * 0.5} fill="#fff" />);
  } else {
    const horizontal = type === "bar";
    const cats = node.categories.length ? node.categories : [""];
    const n = cats.length;
    let maxV = 0;
    let minV = 0;
    for (let ci = 0; ci < n; ci++) {
      if (stacked) {
        const sum = node.series.reduce((s, se) => s + (se.values[ci] ?? 0), 0);
        maxV = Math.max(maxV, sum);
      } else
        for (const s of node.series) {
          maxV = Math.max(maxV, s.values[ci] ?? 0);
          minV = Math.min(minV, s.values[ci] ?? 0);
        }
    }
    const top = niceMax(maxV);
    const bottom = minV < 0 ? -niceMax(-minV) : 0;
    const axisL = 44;
    const axisB = 34;
    const area = horizontal
      ? { x: plot.x + 70, y: plot.y, w: plot.w - 70, h: plot.h - 20 }
      : { x: plot.x + axisL, y: plot.y, w: plot.w - axisL, h: plot.h - axisB - (node.categoryAxisTitle ? 14 : 0) };
    const scale = (v: number) => (horizontal ? area.x + ((v - bottom) / (top - bottom)) * area.w : area.y + area.h - ((v - bottom) / (top - bottom)) * area.h);
    const fmt = (v: number) => formatNumber(v, node.valueFormat || (Math.abs(top) >= 1000 ? "#,##0" : "G"));
    // grid + value axis
    for (let i = 0; i <= 4; i++) {
      const v = bottom + ((top - bottom) * i) / 4;
      const p = scale(v);
      elements.push(
        horizontal ? (
          <g key={`g${i}`}>
            <line x1={p} x2={p} y1={area.y} y2={area.y + area.h} stroke="#e5e5e5" />
            <text x={p} y={area.y + area.h + 12} textAnchor="middle" fontSize={9} fontFamily={FONT} fill="#444">
              {fmt(v)}
            </text>
          </g>
        ) : (
          <g key={`g${i}`}>
            <line x1={area.x} x2={area.x + area.w} y1={p} y2={p} stroke="#e5e5e5" />
            <text x={area.x - 4} y={p + 3} textAnchor="end" fontSize={9} fontFamily={FONT} fill="#444">
              {fmt(v)}
            </text>
          </g>
        ),
      );
    }
    const band = (horizontal ? area.h : area.w) / n;
    const groupW = band * 0.7;
    const isLine = type === "line" || type === "area" || type === "scatter";
    const barSeries = node.series.filter((s) => !/line|area/i.test(s.type) || !isLine);
    const barW = stacked ? groupW : groupW / Math.max(1, barSeries.length);
    cats.forEach((c, ci) => {
      const c0 = (horizontal ? area.y : area.x) + ci * band + (band - groupW) / 2;
      let acc = 0;
      node.series.forEach((s, si) => {
        const v = s.values[ci];
        if (v === null || v === undefined) return;
        const seriesIsLine = /line|area|scatter/i.test(s.type);
        if (seriesIsLine) return;
        const from = stacked ? acc : 0;
        const to = stacked ? acc + v : v;
        acc = to;
        const p0 = scale(from);
        const p1 = scale(to);
        const off = stacked ? 0 : si * barW;
        elements.push(
          horizontal ? (
            <rect key={`b${ci}-${si}`} x={Math.min(p0, p1)} y={c0 + off} width={Math.abs(p1 - p0)} height={barW * 0.95} fill={color(si, s.color)} />
          ) : (
            <rect key={`b${ci}-${si}`} x={c0 + off} y={Math.min(p0, p1)} width={barW * 0.95} height={Math.abs(p1 - p0)} fill={color(si, s.color)} />
          ),
        );
        const lbl = s.labels?.[ci];
        if (lbl)
          elements.push(
            <text key={`bl${ci}-${si}`} x={horizontal ? p1 + 3 : c0 + off + barW / 2} y={horizontal ? c0 + off + barW / 2 + 3 : p1 - 3} textAnchor={horizontal ? "start" : "middle"} fontSize={9} fontFamily={FONT}>
              {lbl}
            </text>,
          );
      });
      // category labels
      const label = c.length > 18 ? c.slice(0, 17) + "…" : c;
      elements.push(
        horizontal ? (
          <text key={`c${ci}`} x={area.x - 4} y={c0 + groupW / 2 + 3} textAnchor="end" fontSize={9} fontFamily={FONT} fill="#444">
            {label}
          </text>
        ) : (
          <text key={`c${ci}`} x={c0 + groupW / 2} y={area.y + area.h + 12} textAnchor="middle" fontSize={9} fontFamily={FONT} fill="#444">
            {label}
          </text>
        ),
      );
    });
    // line / area series
    node.series.forEach((s, si) => {
      if (!/line|area|scatter/i.test(s.type)) return;
      const pts = cats
        .map((_, ci) => (s.values[ci] === null ? null : ([area.x + ci * band + band / 2, scale(s.values[ci] ?? 0)] as [number, number])))
        .filter((p): p is [number, number] => p !== null);
      if (!pts.length) return;
      if (/area/i.test(s.type)) {
        const d = `M ${pts[0][0]} ${scale(0)} ` + pts.map((p) => `L ${p[0]} ${p[1]}`).join(" ") + ` L ${pts[pts.length - 1][0]} ${scale(0)} Z`;
        elements.push(<path key={`a${si}`} d={d} fill={color(si, s.color)} opacity={0.6} />);
      } else if (!/scatter/i.test(s.type)) {
        elements.push(<polyline key={`l${si}`} points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={color(si, s.color)} strokeWidth={2} />);
      }
      pts.forEach((p, i) => elements.push(<circle key={`m${si}-${i}`} cx={p[0]} cy={p[1]} r={2.5} fill={color(si, s.color)} />));
    });
    elements.push(<line key="ax" x1={area.x} x2={area.x} y1={area.y} y2={area.y + area.h} stroke="#999" />);
    elements.push(<line key="ay" x1={area.x} x2={area.x + area.w} y1={area.y + area.h} y2={area.y + area.h} stroke="#999" />);
    if (node.categoryAxisTitle)
      elements.push(
        <text key="cat" x={area.x + area.w / 2} y={H - 6} textAnchor="middle" fontSize={10} fontFamily={FONT}>
          {node.categoryAxisTitle}
        </text>,
      );
    if (node.valueAxisTitle)
      elements.push(
        <text key="val" x={10} y={area.y + area.h / 2} textAnchor="middle" fontSize={10} fontFamily={FONT} transform={`rotate(-90 10 ${area.y + area.h / 2})`}>
          {node.valueAxisTitle}
        </text>,
      );
  }

  return (
    <svg width={W} height={H} style={{ display: "block" }} data-chart="1">
      {node.title && (
        <text x={W / 2} y={15} textAnchor="middle" fontSize={13} fontWeight={600} fontFamily={FONT}>
          {node.title}
        </text>
      )}
      {elements}
      {showLegend &&
        legendItems.map((name, i) => (
          <g key={`lg${i}`} transform={`translate(${W - legendW + 4}, ${titleH + 10 + i * 16})`}>
            <rect width={10} height={10} fill={color(i, isPie ? undefined : node.series[i]?.color)} />
            <text x={14} y={9} fontSize={10} fontFamily={FONT}>
              {name.length > 20 ? name.slice(0, 19) + "…" : name}
            </text>
          </g>
        ))}
    </svg>
  );
}

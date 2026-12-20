// React components that draw evaluated report nodes.

import { createContext, useContext, type CSSProperties, type ReactNode } from "react";
import type { EAction, ENode, EParagraph, ERun, ETable, EText } from "./nodes";
import { makeBands, type Band } from "./layout";
import { cssFontStack, type Box, type BorderSide } from "./style";
import { ChartView } from "./Chart";
import { sanitizeHtml } from "./sanitize";

export interface Interact {
  toggle(key: string): void;
  action(a: EAction): void;
}

export const InteractContext = createContext<Interact>({ toggle: () => {}, action: () => {} });

// ---------------------------------------------------------------- style helpers

function borderCss(b: BorderSide | null): string | undefined {
  if (!b) return undefined;
  return `${b.width}px ${b.style} ${b.color}`;
}

export function boxCss(box: Box, withText = true): CSSProperties {
  const css: CSSProperties = {
    backgroundColor: box.backgroundColor,
    paddingTop: box.padding[0],
    paddingRight: box.padding[1],
    paddingBottom: box.padding[2],
    paddingLeft: box.padding[3],
    borderTop: borderCss(box.border.top),
    borderRight: borderCss(box.border.right),
    borderBottom: borderCss(box.border.bottom),
    borderLeft: borderCss(box.border.left),
  };
  if (withText) {
    Object.assign(css, {
      color: box.color,
      fontFamily: cssFontStack(box.fontFamily),
      fontSize: box.fontSize,
      fontWeight: box.fontWeight,
      fontStyle: box.fontStyle,
      textDecoration: box.textDecoration !== "none" ? box.textDecoration : undefined,
      lineHeight: box.lineHeight ? `${box.lineHeight}px` : "normal",
      direction: box.direction?.toLowerCase() === "rtl" ? "rtl" : undefined,
    });
    if (box.writingMode && /vertical|rotate270|tb-rl/i.test(box.writingMode)) {
      css.writingMode = "vertical-rl";
      if (/rotate270/i.test(box.writingMode)) css.transform = "rotate(180deg)";
    }
  }
  return css;
}

function alignOf(p: EParagraph, numeric: boolean): CSSProperties["textAlign"] {
  switch (p.align.toLowerCase()) {
    case "left":
      return "left";
    case "center":
      return "center";
    case "right":
      return "right";
    case "justify":
      return "justify";
    default:
      return numeric ? "right" : "left";
  }
}

// ---------------------------------------------------------------- text

function RunView({ run }: { run: ERun }) {
  const interact = useContext(InteractContext);
  const s = run.style;
  const css: CSSProperties = {
    color: s.color,
    fontFamily: s.fontFamily ? cssFontStack(s.fontFamily) : undefined,
    fontSize: s.fontSize,
    fontWeight: s.fontWeight,
    fontStyle: s.fontStyle,
    textDecoration: s.textDecoration && s.textDecoration !== "none" ? s.textDecoration : undefined,
  };
  const content = run.html ? <span style={css} dangerouslySetInnerHTML={{ __html: sanitizeHtml(run.text) }} /> : <span style={css}>{run.text}</span>;
  if (run.action) return <ActionWrap action={run.action} interact={interact}>{content}</ActionWrap>;
  if (run.tooltip) return <span title={run.tooltip}>{content}</span>;
  return content;
}

function ActionWrap({ action, interact, children }: { action: EAction; interact: Interact; children: ReactNode }) {
  if (action.hyperlink && !action.drillthrough) {
    return (
      <a className="rv-link" href={action.hyperlink} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }
  return (
    <span
      className="rv-link"
      role="link"
      tabIndex={0}
      onClick={() => interact.action(action)}
      onKeyDown={(e) => {
        if (e.key === "Enter") interact.action(action);
      }}
    >
      {children}
    </span>
  );
}

function Paragraphs({ node }: { node: EText }) {
  return (
    <>
      {node.paragraphs.map((p, i) => {
        const bullet = p.listStyle === "Bulleted" ? ["•", "◦", "▪"][(Math.max(1, p.listLevel) - 1) % 3] : p.listStyle === "Numbered" ? `${p.listIndex}.` : null;
        const indent = p.leftIndent + (p.listStyle ? Math.max(1, p.listLevel) * 24 : 0);
        return (
          <div
            key={i}
            className="rv-p"
            style={{
              textAlign: alignOf(p, node.isNumeric),
              paddingLeft: indent || undefined,
              paddingRight: p.rightIndent || undefined,
              textIndent: p.hangingIndent ? -p.hangingIndent : undefined,
              marginTop: p.spaceBefore || undefined,
              marginBottom: p.spaceAfter || undefined,
              position: bullet ? "relative" : undefined,
            }}
          >
            {bullet && <span style={{ position: "absolute", left: indent - 16 }}>{bullet}</span>}
            {i === 0 && node.toggle && <ToggleIcon toggleKey={node.toggle.key} expanded={node.toggle.expanded} />}
            {p.runs.map((r, j) => (
              <RunView key={j} run={r} />
            ))}
            {p.runs.every((r) => r.text === "") && "\u200b"}
          </div>
        );
      })}
    </>
  );
}

function ToggleIcon({ toggleKey, expanded }: { toggleKey: string; expanded: boolean }) {
  const interact = useContext(InteractContext);
  return (
    <button type="button" className="rv-toggle" aria-label={expanded ? "Collapse" : "Expand"} onClick={() => interact.toggle(toggleKey)}>
      {expanded ? "−" : "+"}
    </button>
  );
}

const VALIGN: Record<string, CSSProperties["justifyContent"]> = { top: "flex-start", middle: "center", bottom: "flex-end" };

function TextView({ node }: { node: EText }) {
  const interact = useContext(InteractContext);
  const css: CSSProperties = {
    ...boxCss(node.box),
    width: node.width,
    display: "flex",
    flexDirection: "column",
    justifyContent: VALIGN[node.box.verticalAlign.toLowerCase()] ?? "flex-start",
    overflow: "hidden",
  };
  if (node.canGrow && node.canShrink) css.height = "auto";
  else if (node.canGrow) css.minHeight = node.height;
  else if (node.canShrink) css.maxHeight = node.height;
  else css.height = node.height;
  const inner = (
    <div className="rv-text" style={css} title={node.tooltip} id={node.bookmark ? bookmarkId(node.bookmark) : undefined} data-name={node.name}>
      <Paragraphs node={node} />
    </div>
  );
  return node.action ? <ActionWrap action={node.action} interact={interact}>{inner}</ActionWrap> : inner;
}

export function bookmarkId(b: string): string {
  return `rv-bm-${b.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

// ---------------------------------------------------------------- other items

function ImageView({ node }: { node: ENode & { kind: "image" } }) {
  const interact = useContext(InteractContext);
  const fit = node.sizing === "Fit" ? "fill" : node.sizing === "FitProportional" ? "contain" : node.sizing === "Clip" ? "none" : "none";
  const css: CSSProperties = { ...boxCss(node.box, false), width: node.width, height: node.height, overflow: "hidden", boxSizing: "border-box" };
  if (node.sizing === "AutoSize") {
    css.height = "auto";
    css.minHeight = node.height;
  }
  const img = node.src ? (
    <img
      src={node.src}
      alt={node.tooltip ?? node.name}
      style={node.sizing === "AutoSize" ? { display: "block", maxWidth: "none" } : { display: "block", width: "100%", height: "100%", objectFit: fit, objectPosition: "left top" }}
      draggable={false}
    />
  ) : null;
  const el = (
    <div className="rv-image" style={css} title={node.tooltip}>
      {img}
    </div>
  );
  return node.action ? <ActionWrap action={node.action} interact={interact}>{el}</ActionWrap> : el;
}

function LineView({ node }: { node: ENode & { kind: "line" } }) {
  const b = node.box.border.top ?? node.box.border.left ?? node.box.border.bottom ?? node.box.border.right ?? { width: 1, style: "solid", color: "black" };
  const w = Math.abs(node.width);
  const h = Math.abs(node.height);
  const x1 = node.width < 0 ? w : 0;
  const y1 = node.height < 0 ? h : 0;
  const pad = b.width;
  const dash = b.style === "dashed" ? `${b.width * 4} ${b.width * 2}` : b.style === "dotted" ? `${b.width} ${b.width * 2}` : undefined;
  return (
    <svg width={w + pad * 2} height={h + pad * 2} style={{ display: "block", overflow: "visible", margin: -pad }} data-line="1">
      <line x1={x1 + pad} y1={y1 + pad} x2={w - x1 + pad} y2={h - y1 + pad} stroke={b.color} strokeWidth={b.width} strokeDasharray={dash} />
    </svg>
  );
}

function RectView({ node }: { node: ENode & { kind: "rect" } }) {
  const interact = useContext(InteractContext);
  const el = (
    <div className="rv-rect" style={{ ...boxCss(node.box), width: node.width, minHeight: node.designHeight, boxSizing: "border-box" }} title={node.tooltip} id={node.bookmark ? bookmarkId(node.bookmark) : undefined}>
      <Flow nodes={node.children} designHeight={node.designHeight} />
    </div>
  );
  return node.action ? <ActionWrap action={node.action} interact={interact}>{el}</ActionWrap> : el;
}

// ---------------------------------------------------------------- tables

export function TableView({ node, rows }: { node: ETable; rows?: { start: number; end: number; header: number[] } }) {
  const indices = rows ? [...rows.header, ...Array.from({ length: rows.end - rows.start }, (_, i) => rows.start + i)] : node.rows.map((_, i) => i);
  const total = node.columns.reduce((s, w) => s + w, 0);
  const visibleSet = new Set(indices);
  return (
    <table className="rv-table" style={{ ...boxCss(node.box), width: total, tableLayout: "fixed", borderCollapse: "collapse", borderSpacing: 0 }} id={node.bookmark ? bookmarkId(node.bookmark) : undefined}>
      <colgroup>
        {node.columns.map((w, i) => (
          <col key={i} style={{ width: w }} />
        ))}
      </colgroup>
      <tbody>
        {indices.map((ri) => {
          const r = node.rows[ri];
          return (
            <tr key={ri} data-row={ri} style={{ height: r.height }}>
              {r.cells.map((c, ci) => {
                if (!c) return null;
                // clip row spans to the rows rendered in this fragment
                let rowSpan = c.rowSpan;
                if (rowSpan > 1) {
                  let n = 1;
                  for (let k = 1; k < c.rowSpan; k++) if (visibleSet.has(ri + k)) n++;
                  rowSpan = n;
                }
                return <CellView key={ci} cell={c} rowSpan={rowSpan} height={r.height} />;
              })}
            </tr>
          );
        })}
      </tbody>
      {node.noRows && (
        <tbody>
          <tr>
            <td colSpan={node.columns.length} className="rv-norows">
              {node.noRows}
            </td>
          </tr>
        </tbody>
      )}
    </table>
  );
}

function CellView({ cell, rowSpan, height }: { cell: NonNullable<ETable["rows"][number]["cells"][number]>; rowSpan: number; height: number }) {
  const interact = useContext(InteractContext);
  const n = cell.node;
  if (!n || n.kind === "hidden") return <td colSpan={cell.colSpan} rowSpan={rowSpan} className="rv-cell" />;
  if (n.kind === "text") {
    const css: CSSProperties = { ...boxCss(n.box), verticalAlign: n.box.verticalAlign.toLowerCase() === "middle" ? "middle" : n.box.verticalAlign.toLowerCase() === "bottom" ? "bottom" : "top", overflow: "hidden" };
    const content = (
      <div className="rv-cell-inner" style={!n.canGrow ? { maxHeight: Math.max(height * rowSpan - n.box.padding[0] - n.box.padding[2], 0) || undefined, overflow: "hidden" } : undefined}>
        <Paragraphs node={n} />
      </div>
    );
    return (
      <td colSpan={cell.colSpan} rowSpan={rowSpan} className="rv-cell" style={css} title={n.tooltip} data-name={n.name} id={n.bookmark ? bookmarkId(n.bookmark) : undefined}>
        {n.action ? <ActionWrap action={n.action} interact={interact}>{content}</ActionWrap> : content}
      </td>
    );
  }
  return (
    <td colSpan={cell.colSpan} rowSpan={rowSpan} className="rv-cell" style={{ padding: 0, verticalAlign: "top" }}>
      <NodeView node={n} />
    </td>
  );
}

// ---------------------------------------------------------------- dispatch + flow

export function NodeView({ node, rows }: { node: ENode; rows?: { start: number; end: number; header: number[] } }) {
  switch (node.kind) {
    case "text":
      return <TextView node={node} />;
    case "rect":
      return <RectView node={node} />;
    case "image":
      return <ImageView node={node} />;
    case "line":
      return <LineView node={node} />;
    case "table":
      return <TableView node={node} rows={rows} />;
    case "chart":
      return (
        <div style={{ ...boxCss(node.box, false), width: node.width, height: node.height, boxSizing: "border-box" }} title={node.tooltip}>
          <ChartView node={node} />
        </div>
      );
    case "message":
      return (
        <div className="rv-message" style={{ ...boxCss(node.box), width: node.width, minHeight: node.height }}>
          {node.text}
        </div>
      );
    case "hidden":
      return null;
  }
}

export function BandView({ band, index, fragment }: { band: Band; index?: number; fragment?: { first: boolean; rows?: { start: number; end: number; header: number[] }; gap: number } }) {
  const gap = fragment ? fragment.gap : band.gap;
  return (
    <div className="rv-band" data-band={index} style={{ marginTop: gap }}>
      {band.nodes.map((n) => {
        if (n.kind === "hidden") return null;
        const isSplit = band.split === n;
        if (fragment && !fragment.first && !isSplit) return null;
        const top = fragment && !fragment.first && isSplit ? 0 : (n.kind === "line" ? Math.min(n.top, n.top + n.height) : n.top) - band.top;
        const left = n.kind === "line" ? Math.min(n.left, n.left + n.width) : n.left;
        return (
          <div key={n.key} className="rv-item" style={{ marginLeft: left, marginTop: top }} data-split={isSplit ? "1" : undefined}>
            <NodeView node={n} rows={isSplit ? fragment?.rows : undefined} />
          </div>
        );
      })}
    </div>
  );
}

export function Flow({ nodes, designHeight }: { nodes: ENode[]; designHeight?: number }) {
  const bands = makeBands(nodes);
  const last = bands[bands.length - 1];
  const trailing = designHeight !== undefined && last ? Math.max(0, designHeight - last.bottom) : 0;
  return (
    <div className="rv-flow">
      {bands.map((b, i) => (
        <BandView key={i} band={b} />
      ))}
      {trailing > 0 && <div style={{ height: trailing }} />}
    </div>
  );
}

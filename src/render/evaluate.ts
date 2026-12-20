// Turns the RDL model + runtime data into the evaluated tree (nodes.ts):
// textbox values formatted, styles resolved, tablix groups expanded, charts
// aggregated, visibility and toggles applied.

import type {
  Action,
  CellContents,
  ChartItem,
  Group,
  ImageItem,
  RectangleItem,
  ReportDef,
  ReportItem,
  SortExpr,
  SubreportItem,
  TablixItem,
  TablixMember,
  TextboxItem,
} from "../rdl/model";
import { evalBool, evalString, evaluate, EvalErrorValue, formatAny, ERROR, type EvalCtx, type ReportRuntime, type Row, type Scope } from "../expr/eval";
import { getCulture } from "../expr/format";
import { compare, isNothing, sortCompare, toNum, toStr } from "../expr/values";
import { size } from "../rdl/xml";
import { applyFilters } from "../data/run";
import { resolveBox, resolveText } from "./style";
import type { EAction, ECell, EChart, ENode, EParagraph, ERow, ETable, EText } from "./nodes";

export interface SubreportResult {
  def: ReportDef;
  runtime: ReportRuntime;
}

export interface RenderEnv {
  /** Toggle state: keys present have been flipped by the user. */
  toggles: Set<string>;
  /** Supplies a loaded subreport, or null while loading / on error (message). */
  subreport?: (item: SubreportItem, params: Record<string, unknown>) => SubreportResult | { message: string } | null;
}

interface RCtx {
  ec: EvalCtx;
  path: string;
  env: RenderEnv;
}

let keySeq = 0;

// ---------------------------------------------------------------- entry points

export function evaluateBody(def: ReportDef, rt: ReportRuntime, env: RenderEnv): ENode[] {
  keySeq = 0;
  installReportItemLookup(def, rt);
  const firstDs = def.dataSets[0]?.name;
  const scope: Scope | undefined = firstDs ? { kind: "dataset", name: firstDs, rows: rt.dataSets[firstDs] ?? [] } : undefined;
  const ctx: RCtx = { ec: { rt, scope }, path: "", env };
  return evalItems(def.body.items, ctx);
}

export function evaluateSection(
  items: ReportItem[],
  def: ReportDef,
  rt: ReportRuntime,
  env: RenderEnv,
  page: { number: number; total: number },
  pageItems: Map<string, unknown>,
): ENode[] {
  installReportItemLookup(def, rt);
  const firstDs = def.dataSets[0]?.name;
  const scope: Scope | undefined = firstDs ? { kind: "dataset", name: firstDs, rows: rt.dataSets[firstDs] ?? [] } : undefined;
  const ctx: RCtx = { ec: { rt, scope, page, pageItems }, path: `page${page.number}`, env };
  return evalItems(items, ctx);
}

function installReportItemLookup(def: ReportDef, rt: ReportRuntime) {
  const evaluating = new Set<string>();
  rt.reportItemValue = (name, ctx) => {
    const item = def.itemsByName.get(name) ?? [...def.itemsByName.entries()].find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
    if (!item || item.type !== "Textbox") return null;
    if (evaluating.has(name)) return null;
    evaluating.add(name);
    try {
      const v = evaluate(item.valueExpr, ctx);
      return v instanceof EvalErrorValue ? null : v;
    } finally {
      evaluating.delete(name);
    }
  };
}

// ---------------------------------------------------------------- items

function evalItems(items: ReportItem[], ctx: RCtx): ENode[] {
  const out: ENode[] = [];
  for (const it of items) {
    const n = evalItem(it, ctx);
    if (n) out.push(n);
  }
  return out;
}

function isHidden(vis: { hidden?: string; toggleItem?: string } | undefined, ctx: RCtx): boolean {
  if (!vis) return false;
  let hidden = evalBool(vis.hidden, ctx.ec, false);
  if (vis.toggleItem && ctx.env.toggles.has(`${vis.toggleItem}@${ctx.path}`)) hidden = !hidden;
  return hidden;
}

function evalAction(a: Action | undefined, ctx: RCtx): EAction | undefined {
  if (!a) return undefined;
  const out: EAction = {};
  if (a.hyperlink) {
    const h = evalString(a.hyperlink, ctx.ec, "");
    if (h) out.hyperlink = h;
  }
  if (a.bookmarkLink) {
    const b = evalString(a.bookmarkLink, ctx.ec, "");
    if (b) out.bookmark = b;
  }
  if (a.drillthrough) {
    const reportName = evalString(a.drillthrough.reportName, ctx.ec, "");
    if (reportName)
      out.drillthrough = {
        reportName,
        parameters: a.drillthrough.parameters
          .filter((p) => !evalBool(p.omit, ctx.ec, false))
          .map((p) => {
            const v = evaluate(p.value, ctx.ec);
            return { name: p.name, value: v instanceof EvalErrorValue ? null : v };
          }),
      };
  }
  return out.hyperlink || out.bookmark || out.drillthrough ? out : undefined;
}

function evalItem(it: ReportItem, ctx: RCtx, override?: { width: number; height: number }): ENode | null {
  const width = override?.width ?? it.width;
  const height = override?.height ?? it.height;
  const base = {
    key: `${it.name}#${++keySeq}`,
    name: it.name,
    left: override ? 0 : it.left,
    top: override ? 0 : it.top,
    width,
    height,
  };
  // A data region's own properties are evaluated against its dataset (outside any group).
  let vctx = ctx;
  if ((it.type === "Tablix" || it.type === "Chart") && it.dataSetName && ctx.ec.scope?.kind !== "group") {
    const rows = ctx.ec.rt.dataSets[it.dataSetName] ?? [];
    vctx = { ...ctx, ec: { ...ctx.ec, scope: { kind: "dataset", name: it.dataSetName, rows }, row: undefined } };
  }
  if (isHidden(it.visibility, vctx)) return { ...base, kind: "hidden", box: resolveBox({ props: {}, border: { default: {} } }, ctx.ec) };
  const pb = it.pageBreak && !evalBool(it.pageBreak.disabled, ctx.ec, false) ? it.pageBreak.location ?? "" : "";
  const common = {
    ...base,
    tooltip: it.toolTip ? evalString(it.toolTip, ctx.ec, "") || undefined : undefined,
    action: evalAction(it.action, ctx),
    bookmark: it.bookmark ? evalString(it.bookmark, ctx.ec, "") || undefined : undefined,
    breakBefore: pb === "Start" || pb === "StartAndEnd",
    breakAfter: pb === "End" || pb === "StartAndEnd",
  };
  switch (it.type) {
    case "Textbox":
      return evalTextbox(it, ctx, common);
    case "Rectangle":
      return evalRect(it, ctx, common);
    case "Image":
      return evalImage(it, ctx, common);
    case "Line":
      return { ...common, kind: "line", box: resolveBox(it.style, ctx.ec) };
    case "Tablix":
      return evalTablix(it, ctx, common);
    case "Chart":
      return evalChart(it, ctx, common);
    case "Subreport":
      return evalSubreport(it, ctx, common);
    default:
      return { ...common, kind: "message", text: "", box: resolveBox(it.style, ctx.ec) };
  }
}

type Common = Omit<EText, "kind" | "paragraphs" | "canGrow" | "canShrink" | "value" | "toggle" | "isNumeric" | "box">;

function evalTextbox(it: TextboxItem, ctx: RCtx, common: Common): EText {
  const value = evaluate(it.valueExpr, ctx.ec);
  const meCtx: EvalCtx = { ...ctx.ec, me: value instanceof EvalErrorValue ? null : value };
  const box = resolveBox(it.style, meCtx);
  const culture = getCulture(box.language ?? ctx.ec.rt.culture.name);
  let isNumeric = false;
  const listCounters = new Map<number, number>();
  const paragraphs: EParagraph[] = it.paragraphs.map((p) => {
    const pbox = resolveBox(p.style, meCtx);
    const runs = p.runs.map((r) => {
      const v = p.runs.length === 1 && it.paragraphs.length === 1 ? value : evaluate(r.value, ctx.ec);
      const ts = resolveText(r.style, meCtx);
      const fmt = (ts.format ?? box.format)?.trim() || undefined; // a blank format (e.g. from an empty dataset) means default
      let text: string;
      if (v instanceof EvalErrorValue) text = ERROR;
      else if (isNothing(v)) text = "";
      else if (typeof v === "number" || v instanceof Date) {
        isNumeric = true;
        text = fmt ? formatAny(v, fmt, ts.language ? getCulture(ts.language) : culture) : toStr(v);
      } else text = toStr(v);
      return {
        text,
        style: ts,
        html: (r.markupType ?? "").toLowerCase() === "html",
        action: evalAction(r.action, ctx),
        tooltip: r.toolTip ? evalString(r.toolTip, ctx.ec, "") || undefined : undefined,
      };
    });
    let listIndex = 0;
    if (p.listStyle === "Numbered") {
      const lvl = p.listLevel ?? 1;
      listIndex = (listCounters.get(lvl) ?? 0) + 1;
      listCounters.set(lvl, listIndex);
    }
    return {
      runs,
      align: (p.style.props.TextAlign !== undefined ? pbox.textAlign : box.textAlign) || "General",
      leftIndent: size(evalString(p.leftIndent, ctx.ec, "")),
      rightIndent: size(evalString(p.rightIndent, ctx.ec, "")),
      hangingIndent: size(evalString(p.hangingIndent, ctx.ec, "")),
      spaceBefore: size(evalString(p.spaceBefore, ctx.ec, "")),
      spaceAfter: size(evalString(p.spaceAfter, ctx.ec, "")),
      listStyle: p.listStyle && p.listStyle !== "None" ? p.listStyle : undefined,
      listLevel: p.listLevel ?? 0,
      listIndex,
    };
  });
  // Toggle: this textbox controls items whose ToggleItem is its name.
  let toggle: EText["toggle"];
  if (TOGGLERS.has(it.name)) {
    const key = `${it.name}@${ctx.path}`;
    const initial = evalBool(it.toggleImageInitial, ctx.ec, false);
    toggle = { key, expanded: ctx.env.toggles.has(key) ? !initial : initial };
  }
  return {
    ...common,
    kind: "text",
    box,
    paragraphs,
    canGrow: it.canGrow,
    canShrink: it.canShrink,
    value: value instanceof EvalErrorValue ? null : value,
    toggle,
    isNumeric,
  };
}

/** Names of textboxes used as a ToggleItem somewhere (filled per report). */
const TOGGLERS = new Set<string>();
export function indexToggles(def: ReportDef) {
  TOGGLERS.clear();
  const visit = (vis?: { toggleItem?: string }) => {
    if (vis?.toggleItem) TOGGLERS.add(vis.toggleItem);
  };
  const members = (ms: TablixMember[]) => {
    for (const m of ms) {
      visit(m.visibility);
      members(m.children);
    }
  };
  for (const it of def.itemsByName.values()) {
    visit(it.visibility);
    if (it.type === "Tablix") {
      members(it.rowHierarchy);
      members(it.columnHierarchy);
    }
  }
}

function evalRect(it: RectangleItem, ctx: RCtx, common: Common): ENode {
  return {
    ...common,
    kind: "rect",
    box: resolveBox(it.style, ctx.ec),
    children: evalItems(it.items, ctx),
    designHeight: common.height,
  };
}

function evalImage(it: ImageItem, ctx: RCtx, common: Common): ENode {
  let src: string | null = null;
  const v = evaluate(it.value, ctx.ec);
  if (!(v instanceof EvalErrorValue) && !isNothing(v)) {
    const sval = toStr(v);
    if (it.source === "Embedded") {
      const img = ctx.ec.rt.def.embeddedImages[sval];
      if (img) src = `data:${img.mimeType};base64,${img.data}`;
    } else if (it.source === "External") {
      src = sval;
    } else if (it.source === "Database") {
      const mime = evalString(it.mimeType, ctx.ec, "image/png") || "image/png";
      src = sval.startsWith("data:") ? sval : `data:${mime};base64,${sval}`;
    }
  }
  return { ...common, kind: "image", box: resolveBox(it.style, ctx.ec), src, sizing: it.sizing };
}

function evalSubreport(it: SubreportItem, ctx: RCtx, common: Common): ENode {
  const box = resolveBox(it.style, ctx.ec);
  const params: Record<string, unknown> = {};
  for (const p of it.parameters) {
    if (evalBool(p.omit, ctx.ec, false)) continue;
    const v = evaluate(p.value, ctx.ec);
    params[p.name] = v instanceof EvalErrorValue ? null : v;
  }
  const res = ctx.env.subreport?.(it, params);
  if (!res) return { ...common, kind: "message", box, text: "Loading…" };
  if ("message" in res) return { ...common, kind: "message", box, text: res.message };
  const { def, runtime } = res;
  installReportItemLookup(def, runtime);
  const firstDs = def.dataSets[0]?.name;
  const scope: Scope | undefined = firstDs ? { kind: "dataset", name: firstDs, rows: runtime.dataSets[firstDs] ?? [] } : undefined;
  const hasRows = def.dataSets.some((d) => (runtime.dataSets[d.name]?.length ?? 0) > 0);
  if (!hasRows && it.noRowsMessage) return { ...common, kind: "message", box, text: evalString(it.noRowsMessage, ctx.ec, "") };
  const children = evalItems(def.body.items, { ec: { rt: runtime, scope }, path: `${ctx.path}/${it.name}`, env: ctx.env });
  // restore the parent's ReportItems lookup
  installReportItemLookup(ctx.ec.rt.def, ctx.ec.rt);
  return { ...common, kind: "rect", box, children, designHeight: Math.max(common.height, def.body.height) };
}

// ---------------------------------------------------------------- grouping helpers

interface Instance {
  rows: Row[];
  key: string;
}

function groupRows(g: Group | undefined, rows: Row[], ctx: RCtx, scopeName: string): Instance[] {
  if (!g) return [{ rows, key: "" }];
  const filtered = g.filters.length ? applyFilters(rows, g.filters, ctx.ec.rt, scopeName, ctx.ec) : rows;
  if (!g.expressions.length || g.expressions.every((e) => !e?.trim())) return filtered.map((r, i) => ({ rows: [r], key: String(i) }));
  const map = new Map<string, Instance>();
  for (const r of filtered) {
    const ec: EvalCtx = { ...ctx.ec, row: r };
    const parts = g.expressions.map((e) => {
      const v = evaluate(e, ec);
      if (v instanceof Date) return `d${v.getTime()}`;
      return typeof v === "string" ? `s${v}` : `${typeof v}${String(v)}`;
    });
    const key = parts.join("\u0001");
    let inst = map.get(key);
    if (!inst) {
      inst = { rows: [], key };
      map.set(key, inst);
    }
    inst.rows.push(r);
  }
  return [...map.values()];
}

function sortInstances(insts: Instance[], sort: SortExpr[], ctx: RCtx, groupName: string): Instance[] {
  if (!sort.length) return insts;
  const keyed = insts.map((inst) => {
    const ec: EvalCtx = { ...ctx.ec, row: inst.rows[0], scope: { kind: "group", name: groupName, rows: inst.rows, parent: ctx.ec.scope } };
    return { inst, keys: sort.map((s) => evaluate(s.value, ec)) };
  });
  keyed.sort((a, b) => {
    for (let i = 0; i < sort.length; i++) {
      const c = sortCompare(a.keys[i], b.keys[i]);
      if (c !== 0) return sort[i].direction === "Descending" ? -c : c;
    }
    return 0;
  });
  return keyed.map((k) => k.inst);
}

function sortRows(rows: Row[], sort: SortExpr[], ctx: RCtx): Row[] {
  if (!sort.length) return rows;
  const keyed = rows.map((r) => ({ r, keys: sort.map((s) => evaluate(s.value, { ...ctx.ec, row: r })) }));
  keyed.sort((a, b) => {
    for (let i = 0; i < sort.length; i++) {
      const c = sortCompare(a.keys[i], b.keys[i]);
      if (c !== 0) return sort[i].direction === "Descending" ? -c : c;
    }
    return 0;
  });
  return keyed.map((k) => k.r);
}

// ---------------------------------------------------------------- tablix

interface HeaderRef {
  id: string; // instance identity for span merging
  cell: CellContents;
  size: number;
  ctx: RCtx;
}

interface ColLeaf {
  defIndex: number;
  width: number;
  ctx: RCtx;
  hidden: boolean;
  headers: HeaderRef[];
  scopeRows?: Set<Row>;
}

interface RowLeaf {
  defIndex: number;
  height: number;
  ctx: RCtx;
  hidden: boolean;
  headers: HeaderRef[];
  repeat: boolean;
  breakBefore: boolean;
}

function leafIndexMap(members: TablixMember[]): Map<TablixMember, number> {
  const map = new Map<TablixMember, number>();
  let i = 0;
  const walk = (ms: TablixMember[]) => {
    for (const m of ms) {
      if (m.children.length) walk(m.children);
      else map.set(m, i++);
    }
  };
  walk(members);
  return map;
}

function childCtx(ctx: RCtx, g: Group, inst: Instance, index: number): RCtx {
  const scope: Scope = { kind: "group", name: g.name, rows: inst.rows, parent: ctx.ec.scope };
  return { ec: { ...ctx.ec, scope, row: inst.rows[0] }, path: `${ctx.path}/${g.name}:${index}`, env: ctx.env };
}

function expandColumns(members: TablixMember[], ctx: RCtx, leafIdx: Map<TablixMember, number>, widths: number[], headers: HeaderRef[], hidden: boolean, out: ColLeaf[], rowsInScope?: Set<Row>) {
  for (const m of members) {
    const visit = (c: RCtx, inst: Instance | null, idx: number) => {
      const h = hidden || isHidden(m.visibility, ctx);
      const myHeaders = m.header ? [...headers, { id: `${c.path}|${idx}|${headersId(m)}`, cell: m.header.cell, size: m.header.size, ctx: c }] : headers;
      const scopeRows = inst ? new Set(inst.rows) : rowsInScope;
      if (m.children.length) expandColumns(m.children, c, leafIdx, widths, myHeaders, h, out, scopeRows);
      else {
        const di = leafIdx.get(m) ?? 0;
        out.push({ defIndex: di, width: widths[di] ?? 0, ctx: c, hidden: h, headers: myHeaders, scopeRows });
      }
    };
    if (m.group) {
      const rows = ctx.ec.scope?.rows ?? [];
      const insts = sortInstances(groupRows(m.group, rows, ctx, m.group.name), m.sort, ctx, m.group.name);
      insts.forEach((inst, i) => visit(childCtx(ctx, m.group!, inst, i), inst, i));
    } else visit(ctx, null, 0);
  }
}

let headerIds = new WeakMap<TablixMember, number>();
let headerSeq = 0;
function headersId(m: TablixMember): number {
  let id = headerIds.get(m);
  if (id === undefined) {
    id = ++headerSeq;
    headerIds.set(m, id);
  }
  return id;
}

function expandRows(
  members: TablixMember[],
  ctx: RCtx,
  leafIdx: Map<TablixMember, number>,
  heights: number[],
  headers: HeaderRef[],
  hidden: boolean,
  out: RowLeaf[],
  topLevelStatic: boolean,
) {
  let seenDynamic = false;
  for (const m of members) {
    const emit = (c: RCtx, idx: number, h: boolean, breakFirst: boolean, isStaticTop: boolean) => {
      const myHeaders = m.header ? [...headers, { id: `${c.path}|${idx}|${headersId(m)}`, cell: m.header.cell, size: m.header.size, ctx: c }] : headers;
      const start = out.length;
      if (m.children.length) expandRows(m.children, c, leafIdx, heights, myHeaders, h, out, isStaticTop);
      else {
        const di = leafIdx.get(m) ?? 0;
        out.push({
          defIndex: di,
          height: heights[di] ?? 0,
          ctx: c,
          hidden: h,
          headers: myHeaders,
          repeat: isStaticTop && !!m.repeatOnNewPage,
          breakBefore: false,
        });
      }
      if (breakFirst && out.length > start) out[start].breakBefore = true;
    };
    if (m.group) {
      seenDynamic = true;
      const rows = ctx.ec.scope?.rows ?? [];
      let insts = groupRows(m.group, rows, ctx, m.group.name);
      insts = sortInstances(insts, m.sort, ctx, m.group.name);
      const pb = m.group.pageBreak && !evalBool(m.group.pageBreak.disabled, ctx.ec, false) ? m.group.pageBreak.location ?? "" : "";
      insts.forEach((inst, i) => {
        const c = childCtx(ctx, m.group!, inst, i);
        // Visibility on a group member is evaluated per instance; toggles use the parent path.
        let h = hidden || evalBool(m.visibility?.hidden, c.ec, false);
        if (m.visibility?.toggleItem && ctx.env.toggles.has(`${m.visibility.toggleItem}@${ctx.path}`)) h = hidden || !evalBool(m.visibility?.hidden, c.ec, false);
        const breakFirst = (pb === "Between" && i > 0) || ((pb === "Start" || pb === "StartAndEnd") && i > 0) || ((pb === "End" || pb === "StartAndEnd") && i > 0);
        emit(c, i, h, breakFirst, false);
      });
    } else {
      const h = hidden || isHidden(m.visibility, ctx);
      emit(ctx, 0, h, false, topLevelStatic && !seenDynamic);
    }
  }
}

function evalCell(cell: CellContents, width: number, height: number, ctx: RCtx): ENode | null {
  if (!cell.item) return null;
  return evalItem(cell.item, ctx, { width, height });
}

function evalTablix(it: TablixItem, ctx: RCtx, common: Common): ENode {
  const rt = ctx.ec.rt;
  const dsName = it.dataSetName ?? rt.def.dataSets[0]?.name ?? "";
  const dsRows = rt.dataSets[dsName] ?? [];
  let rows = applyFilters(dsRows, it.filters, rt, it.name, ctx.ec);
  rows = sortRows(rows, it.sort, ctx);
  const dsScope: Scope = { kind: "dataset", name: dsName, rows: dsRows, parent: ctx.ec.scope?.kind === "group" ? ctx.ec.scope : undefined };
  const regionScope: Scope = { kind: "region", name: it.name, rows, parent: ctx.ec.scope?.kind === "group" ? { ...dsScope, parent: ctx.ec.scope } : dsScope };
  const rctx: RCtx = { ec: { ...ctx.ec, scope: regionScope, row: undefined }, path: `${ctx.path}/${it.name}`, env: ctx.env };
  const box = resolveBox(it.style, rctx.ec);

  if (rows.length === 0 && it.noRowsMessage) {
    return { ...common, kind: "message", box: { ...box }, text: evalString(it.noRowsMessage, rctx.ec, "") };
  }

  // Columns
  const colLeafIdx = leafIndexMap(it.columnHierarchy);
  const colLeaves: ColLeaf[] = [];
  if (it.columnHierarchy.length) expandColumns(it.columnHierarchy, rctx, colLeafIdx, it.columns, [], false, colLeaves);
  else it.columns.forEach((w, i) => colLeaves.push({ defIndex: i, width: w, ctx: rctx, hidden: false, headers: [] }));
  const cols = colLeaves.filter((c) => !c.hidden);

  // Rows
  const rowLeafIdx = leafIndexMap(it.rowHierarchy);
  const rowLeaves: RowLeaf[] = [];
  expandRows(it.rowHierarchy, rctx, rowLeafIdx, it.rows.map((r) => r.height), [], false, rowLeaves, true);
  const visRows = rowLeaves.filter((r) => !r.hidden);

  const colHeaderLevels = Math.max(0, ...colLeaves.map((c) => c.headers.length));
  const rowHeaderLevels = Math.max(0, ...rowLeaves.map((r) => r.headers.length));
  const rowHeaderWidths: number[] = [];
  for (const r of rowLeaves) r.headers.forEach((h, i) => (rowHeaderWidths[i] = Math.max(rowHeaderWidths[i] ?? 0, h.size)));
  const colHeaderHeights: number[] = [];
  for (const c of colLeaves) c.headers.forEach((h, i) => (colHeaderHeights[i] = Math.max(colHeaderHeights[i] ?? 0, h.size)));

  const columns = [...rowHeaderWidths.slice(0, rowHeaderLevels), ...cols.map((c) => c.width)];
  const out: ERow[] = [];

  // --- column header rows (with corner)
  for (let lvl = 0; lvl < colHeaderLevels; lvl++) {
    const cells: (ECell | null)[] = [];
    if (lvl === 0) {
      // corner spans all column-header rows
      for (let ci = 0; ci < rowHeaderLevels; ci++) {
        const cc = it.corner[0]?.[ci];
        if (cc === undefined && ci > 0 && cells[ci - 1] === null) {
          cells.push(null);
          continue;
        }
        const span = cc?.colSpan ?? 1;
        const w = columns.slice(ci, ci + span).reduce((s, x) => s + x, 0);
        const h = colHeaderHeights.slice(0, colHeaderLevels).reduce((s, x) => s + x, 0);
        cells.push({ colSpan: span, rowSpan: colHeaderLevels, width: w, node: cc ? evalCell(cc, w, h, rctx) : null });
        for (let k = 1; k < span; k++) cells.push(null);
        ci += span - 1;
      }
    } else for (let ci = 0; ci < rowHeaderLevels; ci++) cells.push(null);
    for (let i = 0; i < cols.length; ) {
      const h = cols[i].headers[lvl];
      if (!h) {
        cells.push({ colSpan: 1, rowSpan: 1, width: cols[i].width, node: null });
        i++;
        continue;
      }
      let j = i + 1;
      while (j < cols.length && cols[j].headers[lvl]?.id === h.id) j++;
      const span = j - i;
      const rspan = Math.max(1, Math.min(h.cell.rowSpan, colHeaderLevels - lvl));
      const w = cols.slice(i, j).reduce((s, c) => s + c.width, 0);
      cells.push({ colSpan: span, rowSpan: rspan, width: w, node: evalCell(h.cell, w, colHeaderHeights[lvl] ?? 0, h.ctx) });
      for (let k = 1; k < span; k++) cells.push(null);
      i = j;
    }
    out.push({ height: colHeaderHeights[lvl] ?? 0, cells, repeat: true, breakBefore: false, breakable: lvl === 0 });
  }
  // mark cells covered by column-header rowspans
  for (let r = 0; r < out.length; r++) {
    out[r].cells.forEach((c, ci) => {
      if (c && c.rowSpan > 1) for (let k = 1; k < c.rowSpan && r + k < out.length; k++) out[r + k].cells[ci] = null;
    });
  }

  // --- body rows
  const firstBody = out.length;
  const openSpans: number[] = new Array(rowHeaderLevels).fill(0);
  visRows.forEach((rl, ri) => {
    const cells: (ECell | null)[] = [];
    // row headers with rowspan over the instance's visible leaves
    for (let lvl = 0; lvl < rowHeaderLevels; lvl++) {
      if (openSpans[lvl] > 0) {
        openSpans[lvl]--;
        cells.push(null);
        continue;
      }
      const h = rl.headers[lvl];
      if (!h) {
        // a static member without header at this level: leave a blank cell
        cells.push({ colSpan: 1, rowSpan: 1, width: rowHeaderWidths[lvl] ?? 0, node: null });
        continue;
      }
      let span = 1;
      while (ri + span < visRows.length && visRows[ri + span].headers[lvl]?.id === h.id) span++;
      const cspan = Math.max(1, Math.min(h.cell.colSpan, rowHeaderLevels - lvl));
      const w = rowHeaderWidths.slice(lvl, lvl + cspan).reduce((s, x) => s + x, 0);
      const hgt = visRows.slice(ri, ri + span).reduce((s, r) => s + r.height, 0);
      cells.push({ colSpan: cspan, rowSpan: span, width: w, node: evalCell(h.cell, w, hgt, h.ctx) });
      openSpans[lvl] = span - 1;
      for (let k = 1; k < cspan; k++) {
        cells.push(null);
        openSpans[lvl + k] = span - 1;
        lvl++;
      }
    }
    const defRow = it.rows[rl.defIndex];
    for (let i = 0; i < cols.length; ) {
      const col = cols[i];
      const cc = defRow?.cells[col.defIndex];
      if (!cc) {
        // covered by a span in the definition (hidden column), or empty
        cells.push({ colSpan: 1, rowSpan: 1, width: col.width, node: null });
        i++;
        continue;
      }
      // span across following visible leaves whose def index falls inside the span
      let j = i + 1;
      while (j < cols.length && cols[j].defIndex > col.defIndex && cols[j].defIndex < col.defIndex + cc.colSpan && cols[j].ctx === col.ctx) j++;
      const span = j - i;
      const w = cols.slice(i, j).reduce((s, c) => s + c.width, 0);
      let cellCtx = rl.ctx;
      if (col.scopeRows) {
        const inter = (rl.ctx.ec.scope?.rows ?? []).filter((r) => col.scopeRows!.has(r));
        cellCtx = { ...rl.ctx, ec: { ...rl.ctx.ec, scope: { kind: "group", name: col.ctx.ec.scope?.name ?? "", rows: inter, parent: rl.ctx.ec.scope }, row: inter[0] } };
      }
      cells.push({ colSpan: span, rowSpan: 1, width: w, node: evalCell(cc, w, rl.height, cellCtx) });
      for (let k = 1; k < span; k++) cells.push(null);
      i = j;
    }
    out.push({ height: rl.height, cells, repeat: rl.repeat, breakBefore: rl.breakBefore, breakable: openSpans.every((s) => s === 0) });
  });
  // breakable means "a page break may come before this row": shift by one
  for (let r = out.length - 1; r > firstBody; r--) out[r].breakable = out[r - 1].breakable;
  if (out.length > firstBody) out[firstBody].breakable = true;
  // repeated header rows must be the leading rows only
  let lead = true;
  for (const r of out) {
    if (!r.repeat) lead = false;
    else if (!lead) r.repeat = false;
  }

  const table: ETable = { ...common, kind: "table", box, columns, rows: out };
  if (rows.length === 0 && it.noRowsMessage) table.noRows = evalString(it.noRowsMessage, rctx.ec, "");
  return table;
}

// ---------------------------------------------------------------- charts

const PALETTES: Record<string, string[]> = {
  Default: ["#418CF0", "#FCB441", "#E0400A", "#056492", "#BFBFBF", "#1A3B69", "#FFE382", "#129CDD", "#CA6B4B", "#005CDB"],
  BrightPastel: ["#418CF0", "#FCB441", "#E0400A", "#056492", "#BFBFBF", "#1A3B69", "#FFE382", "#129CDD", "#CA6B4B", "#005CDB"],
  Pastel: ["#87CEEB", "#32CD32", "#BA55D3", "#F08080", "#4682B4", "#9ACD32", "#40E0D0", "#FF69B4", "#F0E68C", "#D2B48C"],
  Excel: ["#9999FF", "#993366", "#FFFFCC", "#CCFFFF", "#660066", "#FF8080", "#0066CC", "#CCCCFF", "#000080", "#FF00FF"],
  EarthTones: ["#FF8000", "#B8860B", "#C04000", "#6B8E23", "#CD853F", "#C0C000", "#228B22", "#D2691E", "#808000", "#20B2AA"],
  SemiTransparent: ["#FF6969", "#69FF69", "#6969FF", "#FFFF69", "#69FFFF", "#FF69FF", "#CDB075", "#FFAFAF", "#AFFFAF", "#AFAFFF"],
  Grayscale: ["#C8C8C8", "#BDBDBD", "#B2B2B2", "#A7A7A7", "#9C9C9C", "#919191", "#868686", "#7B7B7B", "#707070", "#656565"],
  Light: ["#E6E6FA", "#FFF0F5", "#FFDAB9", "#FFFACD", "#FFE4E1", "#F0FFF0", "#F0F8FF", "#F5F5F5", "#FAEBD7", "#E0FFFF"],
  Berry: ["#8A2BE2", "#BA55D3", "#4169E1", "#C71585", "#0000FF", "#8A2BE2", "#DA70D6", "#7B68EE", "#C000C0", "#0000CD"],
  Chocolate: ["#A0522D", "#D2691E", "#8B0000", "#CD853F", "#A52A2A", "#F4A460", "#8B4513", "#C04000", "#B22222", "#B65C3A"],
  Fire: ["#FFD700", "#FF0000", "#FF1493", "#DC143C", "#FF8C00", "#FF00FF", "#FFFF00", "#FF4500", "#C71585", "#DDE221"],
  SeaGreen: ["#2E8B57", "#66CDAA", "#4682B4", "#008B8B", "#5F9EA0", "#3CB371", "#48D1CC", "#B0C4DE", "#FFFFFF", "#87CEEB"],
};

export function chartPalette(name?: string): string[] {
  return PALETTES[name ?? "Default"] ?? PALETTES.Default;
}

function evalChart(it: ChartItem, ctx: RCtx, common: Common): EChart {
  const rt = ctx.ec.rt;
  const dsName = it.dataSetName ?? rt.def.dataSets[0]?.name ?? "";
  const rows = applyFilters(rt.dataSets[dsName] ?? [], it.filters, rt, it.name, ctx.ec);
  const box = resolveBox(it.style, ctx.ec);
  const regionScope: Scope = { kind: "region", name: it.name, rows, parent: { kind: "dataset", name: dsName, rows: rt.dataSets[dsName] ?? [] } };
  const rctx: RCtx = { ec: { ...ctx.ec, scope: regionScope }, path: `${ctx.path}/${it.name}`, env: ctx.env };
  const cg = it.categoryGroups[0];
  const sg = it.seriesGroups[0];
  const catInsts = cg ? groupRows(cg, rows, rctx, cg.name) : [{ rows, key: "" }];
  const catLabels = catInsts.map((inst) => {
    const ec: EvalCtx = { ...rctx.ec, row: inst.rows[0], scope: { kind: "group", name: cg?.name ?? "", rows: inst.rows, parent: regionScope } };
    const lbl = it.categoryLabel ?? cg?.expressions[0];
    return evalString(lbl, ec, "");
  });
  const series: EChart["series"] = [];
  const pushSeries = (name: string, def: (typeof it.series)[number], filterRows: (r: Row[]) => Row[]) => {
    const values: (number | null)[] = [];
    const labels: string[] = [];
    catInsts.forEach((inst) => {
      const scopeRows = filterRows(inst.rows);
      const ec: EvalCtx = { ...rctx.ec, row: scopeRows[0], scope: { kind: "group", name: cg?.name ?? "", rows: scopeRows, parent: regionScope } };
      const v = scopeRows.length ? evaluate(def.value, ec) : null;
      const n = v instanceof EvalErrorValue || isNothing(v) ? null : toNum(v);
      values.push(n);
      labels.push(def.showLabel ? (def.label ? evalString(def.label, ec, "") : n === null ? "" : def.labelFormat ? formatAny(n, evalString(def.labelFormat, ec, "")) : toStr(n)) : "");
    });
    series.push({ name, values, type: def.type, labels: def.showLabel ? labels : undefined, color: def.color && !def.color.startsWith("=") ? def.color : undefined });
  };
  if (sg) {
    const sInsts = groupRows(sg, rows, rctx, sg.name);
    for (const s of sInsts) {
      const set = new Set(s.rows);
      const ec: EvalCtx = { ...rctx.ec, row: s.rows[0], scope: { kind: "group", name: sg.name, rows: s.rows, parent: regionScope } };
      const name = evalString(it.seriesLabel ?? sg.expressions[0], ec, "");
      for (const def of it.series) pushSeries(name, def, (r) => r.filter((x) => set.has(x)));
    }
  } else for (const def of it.series) pushSeries(evalString(def.name, rctx.ec, def.name), def, (r) => r);
  return {
    ...common,
    kind: "chart",
    box,
    chartType: it.chartType,
    subtype: it.subtype,
    title: it.title ? evalString(it.title, rctx.ec, "") : undefined,
    categories: catLabels,
    series,
    legend: it.legend,
    categoryAxisTitle: it.categoryAxisTitle ? evalString(it.categoryAxisTitle, rctx.ec, "") : undefined,
    valueAxisTitle: it.valueAxisTitle ? evalString(it.valueAxisTitle, rctx.ec, "") : undefined,
    valueFormat: it.valueFormat ? evalString(it.valueFormat, rctx.ec, "") : undefined,
    palette: it.palette,
    noData: rows.length === 0 ? (it.noDataMessage ? evalString(it.noDataMessage, rctx.ec, "") : "No data available") : undefined,
  };
}

export { compare };

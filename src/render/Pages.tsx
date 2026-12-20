// Measures the evaluated body off-screen, splits it into pages, and draws
// each page with its page header and footer.

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReportDef } from "../rdl/model";
import type { ReportRuntime } from "../expr/eval";
import type { ENode } from "./nodes";
import { makeBands, paginate, type Band, type BandMeasure, type PagePlan } from "./layout";
import { BandView, Flow, boxCss } from "./NodeViews";
import { evaluateSection, type RenderEnv } from "./evaluate";
import { resolveBox } from "./style";

export interface PageGeometry {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  headerHeight: number;
  footerHeight: number;
  bodyWidth: number;
  bodyHeight: number;
}

export function pageGeometry(def: ReportDef): PageGeometry {
  const p = def.page;
  const headerHeight = p.header?.height ?? 0;
  const footerHeight = p.footer?.height ?? 0;
  const bodyWidth = Math.max(def.width, 10);
  const width = Math.max(p.width, bodyWidth + p.marginLeft + p.marginRight);
  const bodyHeight = Math.max(40, p.height - p.marginTop - p.marginBottom - headerHeight - footerHeight);
  return { width, height: p.height, marginTop: p.marginTop, marginRight: p.marginRight, marginBottom: p.marginBottom, marginLeft: p.marginLeft, headerHeight, footerHeight, bodyWidth, bodyHeight };
}

export interface Paged {
  bands: Band[];
  plans: PagePlan[];
}

/** Off-screen measuring pass; calls onPaged with the page plans. */
export function Paginator({ body, geometry, designHeight, onPaged }: { body: ENode[]; geometry: PageGeometry; designHeight: number; onPaged: (p: Paged) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const bands = useMemo(() => makeBands(body), [body]);
  const trailing = bands.length ? Math.max(0, designHeight - bands[bands.length - 1].bottom) : 0;

  useLayoutEffect(() => {
    let cancelled = false;
    const run = () => {
      const root = ref.current;
      if (!root || cancelled) return;
      const measures: BandMeasure[] = bands.map((b, i) => {
        const el = root.querySelector<HTMLElement>(`[data-band="${i}"]`);
        if (!el) return { height: b.bottom - b.top };
        const r = el.getBoundingClientRect();
        const m: BandMeasure = { height: r.height };
        if (b.split) {
          let others = 0;
          for (const item of Array.from(el.children) as HTMLElement[]) {
            if (item.dataset.split) continue;
            others = Math.max(others, item.getBoundingClientRect().bottom - r.top);
          }
          m.othersBottom = others;
          const t = el.querySelector<HTMLElement>("[data-split] table");
          if (t) {
            m.tableTop = t.getBoundingClientRect().top - r.top;
            const trs = Array.from(t.querySelectorAll<HTMLElement>(":scope > tbody > tr[data-row]"));
            m.rowHeights = b.split.rows.map((_, ri) => trs[ri]?.getBoundingClientRect().height ?? b.split!.rows[ri].height);
          }
        }
        return m;
      });
      const plans = paginate(bands, measures, geometry.bodyHeight);
      // Trailing body whitespace never creates a page by itself.
      void trailing;
      onPaged({ bands, plans });
    };
    // Wait for web fonts so measurements match the final rendering.
    const fonts = (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts;
    if (fonts?.ready) fonts.ready.then(() => requestAnimationFrame(run));
    else requestAnimationFrame(run);
    return () => {
      cancelled = true;
    };
  }, [bands, geometry.bodyHeight, onPaged, trailing]);

  return (
    <div className="rv-measure" aria-hidden="true">
      <div ref={ref} style={{ width: geometry.bodyWidth }} className="rv-flow">
        {bands.map((b, i) => (
          <BandView key={i} band={b} index={i} />
        ))}
      </div>
    </div>
  );
}

/** Collects textbox values on a page, for ReportItems!x in headers and footers. */
export function pageItems(bands: Band[], plan: PagePlan): Map<string, unknown> {
  const map = new Map<string, unknown>();
  const visit = (n: ENode, rows?: { start: number; end: number }) => {
    switch (n.kind) {
      case "text":
        if (!map.has(n.name)) map.set(n.name, n.value);
        break;
      case "rect":
        n.children.forEach((c) => visit(c));
        break;
      case "table": {
        const rs = rows ? n.rows.slice(rows.start, rows.end) : n.rows;
        for (const r of rs) for (const c of r.cells) if (c?.node) visit(c.node);
        break;
      }
    }
  };
  for (const f of plan.fragments) {
    const b = bands[f.band];
    for (const n of b.nodes) {
      if (f.rows && b.split === n) visit(n, f.rows);
      else if (f.first) visit(n);
    }
  }
  return map;
}

export function PageView({
  def,
  rt,
  env,
  geometry,
  paged,
  index,
}: {
  def: ReportDef;
  rt: ReportRuntime;
  env: RenderEnv;
  geometry: PageGeometry;
  paged: Paged;
  index: number;
}) {
  const plan = paged.plans[index];
  const total = paged.plans.length;
  const first = index === 0;
  const last = index === total - 1;
  const items = useMemo(() => pageItems(paged.bands, plan), [paged.bands, plan]);
  const header = def.page.header;
  const footer = def.page.footer;
  const showHeader = !!header && (total === 1 ? header.printOnFirstPage || header.printOnLastPage : (!first || header.printOnFirstPage) && (!last || header.printOnLastPage));
  const showFooter = !!footer && (total === 1 ? footer.printOnFirstPage || footer.printOnLastPage : (!first || footer.printOnFirstPage) && (!last || footer.printOnLastPage));
  const page = { number: index + 1, total };
  const headerNodes = useMemo(() => (showHeader && header ? evaluateSection(header.items, def, rt, env, page, items) : []), [showHeader, header, def, rt, env, index, total, items]); // eslint-disable-line react-hooks/exhaustive-deps
  const footerNodes = useMemo(() => (showFooter && footer ? evaluateSection(footer.items, def, rt, env, page, items) : []), [showFooter, footer, def, rt, env, index, total, items]); // eslint-disable-line react-hooks/exhaustive-deps
  const pageBox = useMemo(() => resolveBox(def.page.style, { rt }), [def, rt]);
  const bodyBox = useMemo(() => resolveBox(def.body.style, { rt }), [def, rt]);

  return (
    <div className="rv-page" data-page={index + 1} style={{ width: geometry.width, height: geometry.height, ...boxCss(pageBox, false), backgroundColor: pageBox.backgroundColor ?? "#fff" }}>
      <div
        className="rv-page-inner"
        style={{ position: "absolute", left: geometry.marginLeft, top: geometry.marginTop, width: geometry.width - geometry.marginLeft - geometry.marginRight, height: geometry.height - geometry.marginTop - geometry.marginBottom }}
      >
        {header && (
          <div className="rv-header" style={{ height: geometry.headerHeight, ...boxCss(resolveBox(header.style, { rt }), false), overflow: "hidden" }}>
            {showHeader && <Flow nodes={headerNodes} />}
          </div>
        )}
        <div className="rv-body" style={{ height: geometry.bodyHeight, width: geometry.bodyWidth, overflow: "hidden", ...boxCss(bodyBox, false) }}>
          <div className="rv-flow">
            {plan.fragments.map((f, i) => (
              <BandView key={i} band={paged.bands[f.band]} fragment={f} />
            ))}
          </div>
        </div>
        {footer && (
          <div className="rv-footer" style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: geometry.footerHeight, ...boxCss(resolveBox(footer.style, { rt }), false), overflow: "hidden" }}>
            {showFooter && <Flow nodes={footerNodes} />}
          </div>
        )}
      </div>
    </div>
  );
}

export function useStableCallback<T extends (...args: never[]) => unknown>(fn: T): T {
  const ref = useRef(fn);
  ref.current = fn;
  const [stable] = useState(() => ((...args: never[]) => ref.current(...args)) as T);
  return stable;
}

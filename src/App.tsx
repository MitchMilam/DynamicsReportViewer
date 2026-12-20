import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseRdl } from "./rdl/parse";
import type { ReportDef, SubreportItem } from "./rdl/model";
import { readQuery, buildQuery, type ViewerQuery } from "./data/query";
import { DataverseSource, SampleSource, inDynamics, type RecordContext, type ReportRecord, type ReportSource } from "./data/source";
import { runReport, errText, type ParamState, type RunResult, type UserParamValues } from "./data/run";
import type { UserInfo } from "./data/dataverse";
import { evaluateBody, indexToggles, type RenderEnv, type SubreportResult } from "./render/evaluate";
import type { EAction, ENode } from "./render/nodes";
import { InteractContext, bookmarkId, type Interact } from "./render/NodeViews";
import { PageView, Paginator, pageGeometry, type Paged } from "./render/Pages";
import { ParamsPanel, visibleParams } from "./ui/ParamsPanel";
import { exportPdf } from "./export/pdf";
import { exportCsv, exportHtml, exportXlsx } from "./export/data";
import { toStr } from "./expr/values";

type Phase = { kind: "picker" } | { kind: "loading"; text: string } | { kind: "error"; text: string } | { kind: "ready" };
type Zoom = "width" | "page" | number;
type Job = { kind: "print" } | { kind: "export"; format: "pdf" | "xlsx" | "csv" | "html" };

interface Loaded {
  source: ReportSource;
  record: ReportRecord;
  def: ReportDef;
  user: UserInfo;
  rc: RecordContext;
}

const ZOOMS: Zoom[] = ["width", "page", 0.5, 0.75, 1, 1.25, 1.5, 2];

/** Export file name: "<Table>-<record name>" (e.g. Quote-ACME Install) for a single record, otherwise the report name. */
function fileBase(record: ReportRecord | undefined, rc: RecordContext | undefined): string {
  const base = rc?.recordName && rc.entityLabel ? `${rc.entityLabel}-${rc.recordName}` : record?.name || "Report";
  return base.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim() || "Report";
}

function paramsFromQuery(q: ViewerQuery): UserParamValues {
  const out: UserParamValues = {};
  for (const [k, vs] of Object.entries(q.params)) out[k] = { value: vs.length > 1 ? vs : vs[0] };
  return out;
}

export function App() {
  const query = useMemo(() => readQuery(), []);
  const [phase, setPhase] = useState<Phase>({ kind: "loading", text: query.helpId ? `Loading ${query.helpId}…` : "Loading report…" });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [userValues, setUserValues] = useState<UserParamValues>(() => paramsFromQuery(query));
  const [runSeq, setRunSeq] = useState(0);
  const [toggles, setToggles] = useState<Set<string>>(() => new Set());
  const [subVersion, setSubVersion] = useState(0);
  const [paged, setPaged] = useState<Paged | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoom] = useState<Zoom>(1);
  const [showParams, setShowParams] = useState(true);
  const [showInfo, setShowInfo] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [samples, setSamples] = useState<string[]>([]);
  const subCache = useRef(new Map<string, SubreportResult | { message: string } | "loading">());

  // ---- load the report definition
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const useSamples = import.meta.env.DEV && !inDynamics() && (query.sample || !query.id);
        if (useSamples && !query.sample) {
          const list = await fetch("/__samples").then((r) => (r.ok ? r.json() : []));
          if (!cancelled) {
            setSamples(list);
            setPhase({ kind: "picker" });
          }
          return;
        }
        const source: ReportSource = useSamples ? new SampleSource() : new DataverseSource();
        const id = useSamples ? query.sample! : query.id;
        if (!id) throw new Error("No report was specified. Open this page with ?id={report id}.");
        const [record, user] = await Promise.all([source.loadReport(id), source.user()]);
        if (cancelled) return;
        setPhase({ kind: "loading", text: `Loading ${record.name}…` });
        document.title = record.name;
        const def = parseRdl(record.rdl);
        indexToggles(def);
        const rc = await source.resolveRecordContext(query.recordsType, query.context, query.records);
        if (cancelled) return;
        setLoaded({ source, record, def, user, rc });
      } catch (e) {
        if (!cancelled) setPhase({ kind: "error", text: errText(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [query]);

  // ---- run (parameters + datasets)
  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    setRunning(true);
    runReport({ source: loaded.source, user: loaded.user, rc: loaded.rc, def: loaded.def, report: loaded.record, userValues })
      .then((r) => {
        if (cancelled) return;
        subCache.current.clear();
        setResult(r);
        setToggles(new Set());
        setPaged(null);
        setPageIndex(0);
        setPhase({ kind: "ready" });
        if (!r.needsInput && visibleParams(r.params).length === 0) setShowParams(false);
      })
      .catch((e) => !cancelled && setPhase({ kind: "error", text: errText(e) }))
      .finally(() => !cancelled && setRunning(false));
    return () => {
      cancelled = true;
    };
  }, [loaded, userValues, runSeq]);

  // ---- subreports (loaded on demand, then the body is re-evaluated)
  const subreport = useCallback(
    (item: SubreportItem, params: Record<string, unknown>) => {
      if (!loaded) return null;
      const key = `${item.reportName}|${JSON.stringify(params)}`;
      const hit = subCache.current.get(key);
      if (hit === "loading") return null;
      if (hit) return hit;
      if (subCache.current.size > 300) return { message: "Too many subreport instances." };
      subCache.current.set(key, "loading");
      (async () => {
        try {
          const rec = await loaded.source.findReport(item.reportName, loaded.record);
          if (!rec) throw new Error(`Subreport "${item.reportName}" was not found.`);
          const def = parseRdl(rec.rdl);
          const uv: UserParamValues = {};
          for (const [k, v] of Object.entries(params)) uv[k] = { value: v };
          const r = await runReport({ source: loaded.source, user: loaded.user, rc: loaded.rc, report: rec, def, userValues: uv, force: true });
          subCache.current.set(key, { def, runtime: r.runtime });
        } catch (e) {
          subCache.current.set(key, { message: errText(e) });
        }
        setSubVersion((v) => v + 1);
      })();
      return null;
    },
    [loaded],
  );

  const env: RenderEnv = useMemo(() => ({ toggles, subreport }), [toggles, subreport]);

  const body: ENode[] | null = useMemo(() => {
    if (!loaded || !result || result.needsInput) return null;
    try {
      return evaluateBody(loaded.def, result.runtime, env);
    } catch (e) {
      console.error(e);
      setPhase({ kind: "error", text: `The report could not be rendered: ${errText(e)}` });
      return null;
    }
  }, [loaded, result, env, subVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const geometry = useMemo(() => (loaded ? pageGeometry(loaded.def) : null), [loaded]);
  const total = paged?.plans.length ?? 0;
  const onPaged = useCallback((p: Paged) => {
    setPaged(p);
    setPageIndex((i) => Math.min(i, p.plans.length - 1));
  }, []);

  // ---- interactions
  const interact: Interact = useMemo(
    () => ({
      toggle: (key: string) =>
        setToggles((s) => {
          const n = new Set(s);
          if (n.has(key)) n.delete(key);
          else n.add(key);
          return n;
        }),
      action: (a: EAction) => void handleAction(a),
    }),
    [loaded, paged], // eslint-disable-line react-hooks/exhaustive-deps
  );

  async function handleAction(a: EAction) {
    if (a.bookmark && paged) {
      const id = bookmarkId(a.bookmark);
      const idx = findPage(paged, (n) => n.bookmark === a.bookmark);
      if (idx >= 0) setPageIndex(idx);
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "center" }));
      return;
    }
    if (a.drillthrough && loaded) {
      try {
        const rec = await loaded.source.findReport(a.drillthrough.reportName, loaded.record);
        if (!rec) throw new Error(`The drillthrough report "${a.drillthrough.reportName}" was not found.`);
        const params: Record<string, string[]> = {};
        for (const p of a.drillthrough.parameters) {
          const vals = Array.isArray(p.value) ? p.value : [p.value];
          params[p.name] = vals.map((v) => (v instanceof Date ? v.toISOString() : toStr(v)));
        }
        const qs = buildQuery(loaded.source.kind === "sample" ? { sample: rec.id, params } : { id: rec.id, params, helpId: rec.fileName });
        window.open(`${window.location.pathname}?${qs}`, "_blank", "noopener");
      } catch (e) {
        setToast(errText(e));
      }
      return;
    }
    if (a.hyperlink) window.open(a.hyperlink, "_blank", "noopener");
  }

  // ---- zoom
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ w: 1000, h: 800 });
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewport({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [phase.kind]);
  const scale = useMemo(() => {
    if (!geometry) return 1;
    if (zoom === "width") return Math.max(0.1, (viewport.w - 48) / geometry.width);
    if (zoom === "page") return Math.max(0.1, Math.min((viewport.w - 48) / geometry.width, (viewport.h - 32) / geometry.height));
    return zoom;
  }, [zoom, viewport, geometry]);

  // ---- paging: every page is shown in one scrolling view; the pager scrolls to a page,
  // and scrolling updates the page number.
  const goToPage = (i: number) => {
    const n = Math.max(0, Math.min(total - 1, i));
    setPageIndex(n);
    viewportRef.current?.querySelector(`.rv-pages [data-page="${n + 1}"]`)?.scrollIntoView({ block: "start" });
  };
  const trackPage = () => {
    const vp = viewportRef.current;
    if (!vp) return;
    const mid = vp.getBoundingClientRect().top + vp.clientHeight / 3;
    let current = 0;
    vp.querySelectorAll<HTMLElement>(".rv-pages > .rv-page").forEach((el, i) => {
      if (el.getBoundingClientRect().top <= mid) current = i;
    });
    setPageIndex((p) => (p === current ? p : current));
  };

  // ---- find
  const pageTexts = useMemo(() => (paged ? paged.plans.map((_, i) => pageText(paged, i).toLowerCase()) : []), [paged]);
  const [findHit, setFindHit] = useState<{ term: string; page: number } | null>(null);
  const doFind = (dir: 1 | -1) => {
    const term = find.trim().toLowerCase();
    if (!term || !pageTexts.length) return;
    const start = findHit && findHit.term === term ? pageIndex + dir : pageIndex;
    for (let k = 0; k < pageTexts.length; k++) {
      const i = (((start + dir * k) % pageTexts.length) + pageTexts.length) % pageTexts.length;
      if (pageTexts[i].includes(term)) {
        goToPage(i);
        setFindHit({ term, page: i });
        return;
      }
    }
    setToast(`"${find}" was not found in the report.`);
    setFindHit(null);
  };
  useEffect(() => highlight(viewportRef.current, findHit?.term ?? ""), [findHit, paged, scale]);

  // ---- print / export jobs (render every page at 100% off-screen first)
  const jobRoot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!job || !paged || !geometry) return;
    let cancelled = false;
    const run = async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const root = jobRoot.current;
      if (!root || cancelled) return;
      const name = fileBase(loaded?.record, loaded?.rc);
      try {
        if (job.kind === "print") {
          const style = document.createElement("style");
          style.id = "rv-page-size";
          style.textContent = `@page { size: ${geometry.width}px ${geometry.height}px; margin: 0; }`;
          document.head.appendChild(style);
          const done = () => {
            style.remove();
            window.removeEventListener("afterprint", done);
            setJob(null);
          };
          window.addEventListener("afterprint", done);
          window.print();
          return;
        }
        if (job.format === "pdf") await exportPdf(root, name, loaded?.record.name);
        else if (job.format === "xlsx") exportXlsx(body ?? [], name, loaded?.record.name);
        else if (job.format === "csv") exportCsv(body ?? [], name);
        else if (job.format === "html") exportHtml(root, name, loaded?.record.name ?? name);
      } catch (e) {
        setToast(`Export failed: ${errText(e)}`);
      }
      setJob(null);
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- keyboard
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input,textarea,select")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p" && paged) {
        e.preventDefault();
        setJob({ kind: "print" });
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [paged]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  // ---------------------------------------------------------------- render

  if (phase.kind === "picker") return <SamplePicker samples={samples} />;
  if (phase.kind === "error")
    return (
      <div className="rv-full-message">
        <div className="rv-error-box">
          <h2>The report can't be displayed</h2>
          <p>{phase.text}</p>
        </div>
      </div>
    );

  const def = loaded?.def;
  const vis = result ? visibleParams(result.params) : [];
  const warnings = result?.warnings ?? [];
  const busy = running || phase.kind === "loading" || (!!body && !paged);
  const ready = !!paged && !!body && !!geometry && !!result && !!def;

  return (
    <InteractContext.Provider value={interact}>
      <div className="rv-app">
        <header className="rv-toolbar" role="toolbar" aria-label="Report toolbar">
          <div className="rv-title" title={loaded?.record.description ?? loaded?.record.name}>
            <span className="rv-title-name">{loaded?.record.name ?? "Report"}</span>
            {loaded?.rc.context === "records" && (
              <span className="rv-chip" title={loaded.rc.ids.join(", ")}>
                {loaded.rc.recordName ?? `${loaded.rc.ids.length} selected ${loaded.rc.ids.length === 1 ? "record" : "records"}`}
              </span>
            )}
            {loaded?.source.kind === "sample" && <span className="rv-chip rv-chip-warn">SAMPLE DATA</span>}
          </div>
          <div className="rv-tools">
            {vis.length > 0 && (
              <button type="button" className={`rv-btn ${showParams ? "rv-on" : ""}`} onClick={() => setShowParams((s) => !s)} title="Show or hide parameters">
                ⚙ Parameters
              </button>
            )}
            <button type="button" className="rv-btn" onClick={() => setRunSeq((n) => n + 1)} disabled={!loaded || running} title="Refresh (run the report again)">
              ⟳ Refresh
            </button>
            <span className="rv-sep" />
            <button type="button" className="rv-btn rv-icon" disabled={!ready || pageIndex === 0} onClick={() => goToPage(0)} title="First page" aria-label="First page">
              ⏮
            </button>
            <button type="button" className="rv-btn rv-icon" disabled={!ready || pageIndex === 0} onClick={() => goToPage(pageIndex - 1)} title="Previous page" aria-label="Previous page">
              ◀
            </button>
            <span className="rv-pager">
              <input
                aria-label="Page number"
                type="number"
                min={1}
                max={total || 1}
                value={ready ? pageIndex + 1 : ""}
                disabled={!ready}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (!isNaN(n)) goToPage(n - 1);
                }}
              />
              <span> of {ready ? total : "–"}</span>
            </span>
            <button type="button" className="rv-btn rv-icon" disabled={!ready || pageIndex >= total - 1} onClick={() => goToPage(pageIndex + 1)} title="Next page" aria-label="Next page">
              ▶
            </button>
            <button type="button" className="rv-btn rv-icon" disabled={!ready || pageIndex >= total - 1} onClick={() => goToPage(total - 1)} title="Last page" aria-label="Last page">
              ⏭
            </button>
            <span className="rv-sep" />
            <select aria-label="Zoom" value={String(zoom)} onChange={(e) => setZoom(e.target.value === "width" || e.target.value === "page" ? e.target.value : Number(e.target.value))}>
              {ZOOMS.map((z) => (
                <option key={String(z)} value={String(z)}>
                  {z === "width" ? "Page width" : z === "page" ? "Whole page" : `${Math.round(z * 100)}%`}
                </option>
              ))}
            </select>
            <span className="rv-sep" />
            <form
              className="rv-find"
              onSubmit={(e) => {
                e.preventDefault();
                doFind(1);
              }}
            >
              <input type="search" placeholder="Find text" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find text" disabled={!ready} />
              <button type="submit" className="rv-btn" disabled={!ready || !find.trim()}>
                Find
              </button>
              <button type="button" className="rv-btn" disabled={!ready || !findHit} onClick={() => doFind(1)}>
                Next
              </button>
            </form>
            <span className="rv-sep" />
            <button type="button" className="rv-btn" disabled={!ready || !!job} onClick={() => setJob({ kind: "print" })} title="Print">
              🖶 Print
            </button>
            <ExportMenu disabled={!ready || !!job} onPick={(format) => setJob({ kind: "export", format })} />
            <button type="button" className="rv-btn rv-primary" disabled={!ready || !!job} onClick={() => setJob({ kind: "export", format: "pdf" })} title="Save the report as a PDF file">
              {job?.kind === "export" && job.format === "pdf" ? "Saving…" : "Save as PDF"}
            </button>
            {warnings.length > 0 && (
              <button type="button" className={`rv-btn rv-warn ${showInfo ? "rv-on" : ""}`} onClick={() => setShowInfo((s) => !s)} title="Report messages">
                ⚠ {warnings.length}
              </button>
            )}
          </div>
        </header>

        {showParams && result && vis.length > 0 && <ParamsPanel params={result.params} busy={running} onRun={(v) => setUserValues((old) => ({ ...old, ...v }))} />}

        {showInfo && warnings.length > 0 && (
          <div className="rv-info">
            <ul>
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            {result && result.queries.length > 0 && (
              <details>
                <summary>Queries run ({result.queries.length})</summary>
                {result.queries.map((q, i) => (
                  <div key={i} className="rv-query">
                    <strong>
                      {q.dataSet}: {q.rows} row{q.rows === 1 ? "" : "s"}
                    </strong>
                    {q.query && <pre>{q.query}</pre>}
                  </div>
                ))}
              </details>
            )}
          </div>
        )}

        <main className="rv-viewport" ref={viewportRef} onScroll={trackPage}>
          {result?.needsInput && <div className="rv-hint">Enter the report parameters, then select View Report.</div>}
          {busy && !result?.needsInput && (
            <div className="rv-loading" role="status">
              <span className="rv-spinner" /> {phase.kind === "loading" ? phase.text : "Running report…"}
            </div>
          )}
          {body && geometry && def && <Paginator body={body} geometry={geometry} designHeight={def.body.height} onPaged={onPaged} />}
          {ready && (
            <div className="rv-pages" style={{ zoom: scale } as React.CSSProperties}>
              {paged!.plans.map((_, i) => (
                <PageView key={i} def={def!} rt={result!.runtime} env={env} geometry={geometry!} paged={paged!} index={i} />
              ))}
            </div>
          )}
        </main>

        {job && ready && (
          <div className={job.kind === "print" ? "rv-print-root" : "rv-export-root"} ref={jobRoot} aria-hidden={job.kind !== "print"}>
            {paged!.plans.map((_, i) => (
              <PageView key={i} def={def!} rt={result!.runtime} env={env} geometry={geometry!} paged={paged!} index={i} />
            ))}
          </div>
        )}
        {job?.kind === "export" && (
          <div className="rv-toast" role="status">
            Preparing {job.format.toUpperCase()}…
          </div>
        )}
        {toast && (
          <div className="rv-toast" role="alert" onClick={() => setToast(null)}>
            {toast}
          </div>
        )}
      </div>
    </InteractContext.Provider>
  );
}

function ExportMenu({ disabled, onPick }: { disabled: boolean; onPick: (f: "pdf" | "xlsx" | "csv" | "html") => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  const pick = (f: "pdf" | "xlsx" | "csv" | "html") => {
    setOpen(false);
    onPick(f);
  };
  return (
    <div className="rv-menu" ref={ref}>
      <button type="button" className="rv-btn" disabled={disabled} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        Export ▾
      </button>
      {open && (
        <div className="rv-menu-list" role="menu">
          <button role="menuitem" type="button" onClick={() => pick("pdf")}>
            PDF
          </button>
          <button role="menuitem" type="button" onClick={() => pick("xlsx")}>
            Excel (.xlsx)
          </button>
          <button role="menuitem" type="button" onClick={() => pick("csv")}>
            CSV (comma delimited)
          </button>
          <button role="menuitem" type="button" onClick={() => pick("html")}>
            Web page (.html)
          </button>
        </div>
      )}
    </div>
  );
}

function SamplePicker({ samples }: { samples: string[] }) {
  return (
    <div className="rv-full-message">
      <div className="rv-error-box">
        <h2>Sample reports</h2>
        <p>
          Local preview with invented data. In Dynamics the page reads <code>?id=</code> like <code>viewer.aspx</code>.
        </p>
        <ul>
          {samples.map((s) => (
            <li key={s}>
              <a href={`?sample=${encodeURIComponent(s)}&action=run&context=records&recordstype=1084&records=%7B00000000-0000-0000-0000-000000000001%7D&helpID=${encodeURIComponent(s)}`}>{s}</a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- helpers

function walkPage(paged: Paged, index: number, fn: (n: ENode) => void) {
  const plan = paged.plans[index];
  const visit = (n: ENode, rows?: { start: number; end: number; header: number[] }) => {
    fn(n);
    if (n.kind === "rect") n.children.forEach((c) => visit(c));
    if (n.kind === "table") {
      const idx = rows ? [...rows.header, ...Array.from({ length: rows.end - rows.start }, (_, i) => rows.start + i)] : n.rows.map((_, i) => i);
      for (const ri of idx) for (const c of n.rows[ri].cells) if (c?.node) visit(c.node);
    }
  };
  for (const f of plan.fragments) {
    const b = paged.bands[f.band];
    for (const n of b.nodes) {
      if (f.rows && b.split === n) visit(n, f.rows);
      else if (f.first) visit(n);
    }
  }
}

function pageText(paged: Paged, index: number): string {
  const parts: string[] = [];
  walkPage(paged, index, (n) => {
    if (n.kind === "text") parts.push(n.paragraphs.map((p) => p.runs.map((r) => r.text).join("")).join(" "));
  });
  return parts.join(" \u0001 ");
}

function findPage(paged: Paged, pred: (n: ENode) => boolean): number {
  for (let i = 0; i < paged.plans.length; i++) {
    let hit = false;
    walkPage(paged, i, (n) => {
      if (pred(n)) hit = true;
    });
    if (hit) return i;
  }
  return -1;
}

/** Highlights matches using the CSS Custom Highlight API (no DOM changes). */
function highlight(root: HTMLElement | null, term: string) {
  const css = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS;
  const HL = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!css?.highlights || !HL) return;
  css.highlights.delete("rv-find");
  if (!root || !term) return;
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root.querySelector(".rv-pages") ?? root, NodeFilter.SHOW_TEXT);
  const t = term.toLowerCase();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const s = (n.textContent ?? "").toLowerCase();
    let i = s.indexOf(t);
    while (i >= 0) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + t.length);
      ranges.push(r);
      i = s.indexOf(t, i + t.length);
    }
  }
  if (ranges.length) {
    css.highlights.set("rv-find", new HL(...ranges));
    ranges[0].startContainer.parentElement?.scrollIntoView({ block: "center" });
  }
}

export type { ParamState };

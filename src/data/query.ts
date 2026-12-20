// Reads the viewer.aspx-compatible query string:
//   id          report id (GUID, braces optional)
//   action      run | filter
//   context     records | default | form
//   recordstype entity type code (e.g. 1084) or logical name
//   records     selected record ids: {GUID} or {GUID},{GUID} / ;-separated
//   helpID      the report's file name (shown while loading)
// Extensions: p:<ParameterName>=<value> pre-sets report parameters (used
// for drillthrough), sample=<file.rdl> runs a sample report in `npm run dev`.
// When opened as a web resource with a `data` parameter, the same keys are
// read from inside it too.

export interface ViewerQuery {
  id: string | null;
  action: string;
  context: string;
  recordsType: string | null;
  records: string[];
  helpId: string | null;
  sample: string | null;
  params: Record<string, string[]>;
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function readQuery(search: string = window.location.search): ViewerQuery {
  const outer = new URLSearchParams(search);
  const merged = new URLSearchParams();
  const data = outer.get("data") ?? outer.get("Data");
  if (data) {
    try {
      new URLSearchParams(data).forEach((v, k) => merged.append(k, v));
    } catch {
      /* ignore */
    }
  }
  outer.forEach((v, k) => {
    if (k.toLowerCase() !== "data") merged.append(k, v);
  });
  const get = (name: string): string | null => {
    for (const [k, v] of merged) if (k.toLowerCase() === name.toLowerCase()) return v;
    return null;
  };
  const params: Record<string, string[]> = {};
  merged.forEach((v, k) => {
    if (k.toLowerCase().startsWith("p:")) (params[k.slice(2)] ??= []).push(v);
  });
  const id = get("id")?.match(GUID)?.[0]?.toLowerCase() ?? null;
  const records = (get("records") ?? "").match(GUID)?.map((g) => g.toLowerCase()) ?? [];
  return {
    id,
    action: (get("action") ?? "run").toLowerCase(),
    context: (get("context") ?? (records.length ? "records" : "default")).toLowerCase(),
    recordsType: get("recordstype"),
    records,
    helpId: get("helpID"),
    sample: get("sample"),
    params,
  };
}

export function buildQuery(q: Partial<ViewerQuery> & { params?: Record<string, string[]> }): string {
  const sp = new URLSearchParams();
  if (q.id) sp.set("id", `{${q.id}}`);
  if (q.sample) sp.set("sample", q.sample);
  sp.set("action", q.action ?? "run");
  if (q.context) sp.set("context", q.context);
  if (q.recordsType) sp.set("recordstype", q.recordsType);
  if (q.records?.length) sp.set("records", q.records.map((r) => `{${r}}`).join(","));
  if (q.helpId) sp.set("helpID", q.helpId);
  for (const [k, vs] of Object.entries(q.params ?? {})) for (const v of vs) sp.append(`p:${k}`, v);
  return sp.toString();
}

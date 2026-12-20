// Resolves report parameters (Dynamics CRM_ parameters, defaults, valid
// values, user input) and runs the datasets, producing the runtime the
// renderer evaluates expressions against.

import type { ParameterDef, ReportDef } from "../rdl/model";
import { evaluate, EvalErrorValue, type EvalCtx, type ParamValue, type ReportRuntime, type Row } from "../expr/eval";
import { getCulture } from "../expr/format";
import { toBool, toDate, toNum, toStr } from "../expr/values";
import type { UserInfo } from "./dataverse";
import type { RecordContext, ReportRecord, ReportSource } from "./source";

export interface ParamState {
  def: ParameterDef;
  /** Current value(s); arrays for multi-value. */
  value: unknown;
  label: unknown;
  validValues?: { value: unknown; label: string }[];
  missing: boolean;
  isNull: boolean;
}

export interface RunResult {
  runtime: ReportRuntime;
  params: ParamState[];
  /** True when a visible parameter still needs a value; datasets were not run. */
  needsInput: boolean;
  warnings: string[];
  queries: { dataSet: string; query?: string; rows: number }[];
}

export type UserParamValues = Record<string, { value: unknown; isNull?: boolean }>;

const CRM_PARAMS = /^CRM_/i;

function crmParam(name: string, user: UserInfo, rc: RecordContext, clientUrl: string, report: ReportRecord): unknown | undefined {
  const n = name.toLowerCase();
  const c = getCulture(user.culture);
  switch (n) {
    case "crm_fullname":
      return user.name;
    case "crm_userid":
    case "crm_systemuserid":
      return user.id;
    case "crm_usertimezonename":
    case "crm_usertimezone":
      return user.timeZoneName;
    case "crm_uilanguageid":
    case "crm_languagecode":
      return user.languageId;
    case "crm_numberlanguagecode":
    case "crm_locale":
      return user.culture;
    case "crm_calendartype":
      return "0";
    case "crm_url":
      return `${clientUrl}/main.aspx`;
    case "crm_filtertext":
      return rc.context === "records" ? `${rc.entityDisplayName ?? rc.entity ?? "Records"}: ${rc.ids.length} selected record${rc.ids.length === 1 ? "" : "s"}` : "";
    case "crm_showall":
      return "";
    case "crm_formatdate":
      return c.shortDate;
    case "crm_formattime":
      return c.shortTime;
    case "crm_currencysymbol":
      return c.currencySymbol;
    case "crm_reportname":
      return report.name;
  }
  return undefined;
}

function convert(v: unknown, def: ParameterDef): unknown {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.map((x) => convert(x, def));
  if (v instanceof EvalErrorValue) return null;
  try {
    switch (def.dataType) {
      case "Integer":
        return v === "" ? null : Math.trunc(toNum(v));
      case "Float":
        return v === "" ? null : toNum(v);
      case "Boolean":
        return toBool(v);
      case "DateTime":
        return v === "" ? null : toDate(v);
      default:
        return toStr(v);
    }
  } catch {
    return v;
  }
}

export interface RunInput {
  source: ReportSource;
  report: ReportRecord;
  def: ReportDef;
  user: UserInfo;
  rc: RecordContext;
  /** Values typed by the user or passed on the URL (p:Name=). */
  userValues: UserParamValues;
  /** Run the datasets even if visible parameters lack values (they become Nothing). */
  force?: boolean;
}

export async function runReport(input: RunInput): Promise<RunResult> {
  const { source, report, def, user, rc } = input;
  const culture = getCulture(user.culture);
  const warnings: string[] = [...def.warnings];
  const queries: RunResult["queries"] = [];
  const parameters: Record<string, ParamValue> = {};
  const dataSets: Record<string, Row[]> = {};
  const runtime: ReportRuntime = {
    def,
    culture,
    parameters,
    dataSets,
    globals: {
      ExecutionTime: new Date(),
      ReportName: report.name,
      ReportFolder: "/",
      ReportServerUrl: source.clientUrl,
      RenderFormat: { Name: "RPL", IsInteractive: true },
      Language: user.culture,
    },
    user: { UserID: user.domainName ?? user.name, Language: user.culture },
    variables: new Map(),
  };
  const errorsSeen = new Set<string>();
  runtime.onError = (expr, err) => {
    const key = `${expr}`;
    if (errorsSeen.has(key)) return;
    errorsSeen.add(key);
    console.warn("[report] expression error", expr, err);
  };

  const cache = new Map<string, Promise<Row[]>>();
  const runDs = (name: string): Promise<Row[]> => {
    const ds = def.dataSets.find((d) => d.name.toLowerCase() === name.toLowerCase());
    if (!ds) return Promise.resolve([]);
    const ctx: EvalCtx = { rt: runtime };
    const qp: Record<string, unknown> = {};
    for (const p of ds.queryParameters) {
      const v = evaluate(p.value, ctx);
      qp[p.name.replace(/^@/, "")] = v instanceof EvalErrorValue ? null : v;
    }
    const key = `${ds.name}|${JSON.stringify(qp)}`;
    let pr = cache.get(key);
    if (!pr) {
      const provider = def.dataSources.find((s) => s.name === ds.dataSourceName) ?? def.dataSources[0];
      pr = source.runDataSet(ds, provider, qp, report, rc).then((r) => {
        if (r.warning && !warnings.includes(r.warning)) warnings.push(r.warning);
        let rows = r.rows;
        // calculated fields
        const calc = ds.fields.filter((f) => f.value !== undefined && f.dataField === undefined);
        if (calc.length) {
          for (const row of rows) {
            for (const f of calc) {
              const v = evaluate(f.value, { rt: runtime, row, scope: { kind: "dataset", name: ds.name, rows } });
              row[f.name] = v instanceof EvalErrorValue ? null : v;
            }
          }
        }
        if (ds.filters.length) rows = applyFilters(rows, ds.filters, runtime, ds.name);
        queries.push({ dataSet: ds.name, query: r.query, rows: rows.length });
        return rows;
      });
      cache.set(key, pr);
    }
    return pr;
  };

  // ---- parameters, in order (later defaults may depend on earlier values)
  const states: ParamState[] = [];
  let needsInput = false;
  for (const p of def.parameters) {
    const st: ParamState = { def: p, value: null, label: null, missing: false, isNull: false };
    const ctx: EvalCtx = { rt: runtime };

    // valid values
    if (p.validValues) {
      st.validValues = p.validValues.map((vv) => {
        const value = convert(evaluate(vv.value, ctx), p);
        const lbl = vv.label !== undefined ? evaluate(vv.label, ctx) : value;
        return { value, label: toStr(lbl instanceof EvalErrorValue ? value : lbl) };
      });
    } else if (p.validDataSet) {
      try {
        const rows = await runDs(p.validDataSet.dataSetName);
        const vf = p.validDataSet.valueField;
        const lf = p.validDataSet.labelField ?? vf;
        st.validValues = rows.map((r) => ({ value: convert(r[vf], p), label: toStr(r[lf]) }));
      } catch (e) {
        warnings.push(`Could not load the choices for parameter "${p.prompt ?? p.name}": ${errText(e)}`);
        st.validValues = [];
      }
    }

    // value: user > CRM built-in > default
    const uv = input.userValues[p.name] ?? input.userValues[Object.keys(input.userValues).find((k) => k.toLowerCase() === p.name.toLowerCase()) ?? ""];
    let value: unknown = undefined;
    if (uv) {
      value = uv.isNull ? null : uv.value;
      st.isNull = !!uv.isNull;
    } else if (CRM_PARAMS.test(p.name) && crmParam(p.name, user, rc, source.clientUrl, report) !== undefined) {
      value = crmParam(p.name, user, rc, source.clientUrl, report);
    } else if (p.defaultValues) {
      const vals = p.defaultValues.map((v) => (v === undefined ? null : evaluate(v, ctx)));
      value = p.multiValue ? vals.flatMap((v) => (Array.isArray(v) ? v : [v])) : vals[0];
      if (vals.length === 0) value = undefined;
    } else if (p.defaultDataSet) {
      try {
        const rows = await runDs(p.defaultDataSet.dataSetName);
        const vals = rows.map((r) => r[p.defaultDataSet!.valueField]);
        value = p.multiValue ? vals : vals[0];
      } catch (e) {
        warnings.push(`Could not load the default for parameter "${p.prompt ?? p.name}": ${errText(e)}`);
      }
    } else if (p.hidden || CRM_PARAMS.test(p.name)) {
      value = p.multiValue ? [] : null;
    }

    // Multi-value integer choice lists in CRM reports (e.g. cbDisplayChoices) with no default: select all.
    if (value === undefined && p.hidden && st.validValues) value = p.multiValue ? st.validValues.map((v) => v.value) : st.validValues[0]?.value;

    if (value === undefined) {
      st.missing = !p.nullable;
      value = p.multiValue ? [] : null;
      if (p.nullable) st.isNull = true;
    } else {
      value = convert(value, p);
      if (p.multiValue && !Array.isArray(value)) value = value === null ? [] : [value];
      if (!p.multiValue && Array.isArray(value)) value = value[0] ?? null;
      if (value === null && !p.nullable && !p.hidden && !CRM_PARAMS.test(p.name)) st.missing = true;
      if (!p.allowBlank && value === "" && !p.hidden && p.dataType === "String" && !CRM_PARAMS.test(p.name)) st.missing = true;
    }
    st.value = value;
    // label from valid values
    const labelOf = (v: unknown) => st.validValues?.find((x) => toStr(x.value) === toStr(v))?.label ?? toStr(v);
    st.label = Array.isArray(value) ? value.map(labelOf) : labelOf(value);
    parameters[p.name] = { value, label: st.label, multi: p.multiValue };
    if (st.missing && !p.hidden) needsInput = true;
    states.push(st);
  }

  if (needsInput && !input.force) return { runtime, params: states, needsInput: true, warnings, queries };

  // ---- datasets
  await Promise.all(
    def.dataSets.map(async (ds) => {
      try {
        dataSets[ds.name] = await runDs(ds.name);
      } catch (e) {
        dataSets[ds.name] = [];
        warnings.push(`Dataset "${ds.name}" failed: ${errText(e)}`);
      }
    }),
  );
  return { runtime, params: states, needsInput: false, warnings, queries };
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------- filters (shared with the renderer)

import type { Filter } from "../rdl/model";
import { compare, likeToRegex } from "../expr/values";

export function applyFilters(rows: Row[], filters: Filter[], rt: ReportRuntime, scopeName: string, parentCtx?: EvalCtx): Row[] {
  if (!filters.length) return rows;
  const scope = { kind: "dataset" as const, name: scopeName, rows, parent: parentCtx?.scope };
  // TopN / BottomN / Percent operate on the whole set
  let out = rows;
  for (const f of filters) {
    const op = f.operator.toLowerCase();
    const ctxFor = (row?: Row): EvalCtx => ({ rt, row, scope });
    if (op === "topn" || op === "bottomn" || op === "toppercent" || op === "bottompercent") {
      const n = toNum(evaluate(f.values[0], ctxFor()));
      const sorted = [...out].sort((a, b) => compare(evaluate(f.expression, ctxFor(b)), evaluate(f.expression, ctxFor(a))));
      if (op.startsWith("bottom")) sorted.reverse();
      const count = op.endsWith("percent") ? Math.ceil((sorted.length * n) / 100) : n;
      const keep = new Set(sorted.slice(0, count));
      out = out.filter((r) => keep.has(r));
      continue;
    }
    out = out.filter((row) => {
      const c = ctxFor(row);
      const v = evaluate(f.expression, c);
      const vals = f.values.map((x) => evaluate(x, c));
      const first = vals[0];
      switch (op) {
        case "equal":
          return compare(v, first) === 0;
        case "notequal":
          return compare(v, first) !== 0;
        case "greaterthan":
          return compare(v, first) > 0;
        case "greaterthanorequal":
          return compare(v, first) >= 0;
        case "lessthan":
          return compare(v, first) < 0;
        case "lessthanorequal":
          return compare(v, first) <= 0;
        case "like":
          return likeToRegex(toStr(first)).test(toStr(v));
        case "in": {
          const list = vals.flatMap((x) => (Array.isArray(x) ? x : [x]));
          return list.some((x) => compare(v, x) === 0);
        }
        case "between":
          return compare(v, vals[0]) >= 0 && compare(v, vals[1]) <= 0;
        default:
          return true;
      }
    });
  }
  return out;
}

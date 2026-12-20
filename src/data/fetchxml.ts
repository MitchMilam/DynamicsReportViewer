// Runs a report's FetchXML dataset the way the Dynamics MSCRMFETCH data
// extension does: query parameters are substituted, pre-filtering is applied
// to the entity marked enableprefiltering, every page is read, and each row
// is exposed with MSCRMFETCH field names:
//   name        formatted value (string)
//   nameValue   raw value (number, Date, boolean, GUID)
//   nameEntityName   logical name of a lookup's target
// Link-entity attributes are named <alias>_<attribute>.

/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Dataverse } from "./dataverse";
import type { FieldDef } from "../rdl/model";
import type { Row } from "../expr/eval";

const FORMATTED = "@OData.Community.Display.V1.FormattedValue";
const LOOKUP_ENTITY = "@Microsoft.Dynamics.CRM.lookuplogicalname";
const MAX_PAGES = 100;

export interface PrefilterSpec {
  /** "records": restrict to these ids of this table; "default": use the report's default filter. */
  mode: "records" | "default" | "none";
  entity?: string;
  ids?: string[];
  /** Default-filter FetchXML per prefilter parameter name (from report.defaultfilter). */
  defaultFilters?: Map<string, Element>;
}

export interface FetchRun {
  xml: string;
  rows: Row[];
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function paramText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "boolean") return v ? "1" : "0";
  return String(v);
}

/** Parses the defaultfilter column (ReportFilter/ReportEntity[paramname]/fetch) into a map. */
export function parseDefaultFilter(xml: string | null | undefined): Map<string, Element> {
  const map = new Map<string, Element>();
  if (!xml) return map;
  try {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    for (const re of Array.from(doc.getElementsByTagName("ReportEntity"))) {
      const name = re.getAttribute("paramname") ?? "";
      const entity = re.getElementsByTagName("entity")[0];
      if (entity) map.set(name.toLowerCase(), entity);
    }
  } catch {
    /* ignore a malformed default filter */
  }
  return map;
}

/**
 * Applies query parameters and prefiltering to a FetchXML command text.
 * Returns the final FetchXML and the logical name of the root entity.
 */
export async function prepareFetch(
  commandText: string,
  params: Record<string, unknown>,
  prefilter: PrefilterSpec,
  dv: Dataverse | null,
): Promise<{ xml: string; entity: string; aliasMap: Map<string, string> }> {
  const doc = new DOMParser().parseFromString(commandText.trim(), "application/xml");
  if (doc.getElementsByTagName("parsererror")[0]) throw new Error("The dataset query is not valid FetchXML.");
  const fetch = doc.documentElement;
  const root = fetch.getElementsByTagName("entity")[0];
  if (!root) throw new Error("The FetchXML has no <entity>.");

  // 1. Query parameters (@Name placeholders in attribute values and text).
  const lowerParams = new Map(Object.entries(params).map(([k, v]) => [k.toLowerCase(), v]));
  const all = Array.from(fetch.getElementsByTagName("*"));
  for (const el of all) {
    if (el.localName === "condition") {
      const v = el.getAttribute("value");
      const m = v && /^@(\w+)$/.exec(v.trim());
      if (m && lowerParams.has(m[1].toLowerCase())) {
        const pv = lowerParams.get(m[1].toLowerCase());
        if (Array.isArray(pv)) {
          el.removeAttribute("value");
          for (const item of pv) {
            const ve = doc.createElement("value");
            ve.textContent = paramText(item);
            el.appendChild(ve);
          }
        } else el.setAttribute("value", paramText(pv));
        continue;
      }
    }
    for (const attr of Array.from(el.attributes)) {
      if (attr.value.includes("@")) {
        attr.value = attr.value.replace(/@(\w+)/g, (s, n: string) => (lowerParams.has(n.toLowerCase()) ? paramText(lowerParams.get(n.toLowerCase())) : s));
      }
    }
    if (el.localName === "value" && el.textContent?.trim().startsWith("@")) {
      const n = el.textContent.trim().slice(1).toLowerCase();
      if (lowerParams.has(n)) {
        const pv = lowerParams.get(n);
        if (Array.isArray(pv)) {
          const parent = el.parentNode!;
          for (const item of pv) {
            const ve = doc.createElement("value");
            ve.textContent = paramText(item);
            parent.insertBefore(ve, el);
          }
          parent.removeChild(el);
        } else el.textContent = paramText(pv);
      }
    }
  }

  // 2. Prefiltering.
  const targets = [root, ...Array.from(root.getElementsByTagName("link-entity"))].filter((e) => {
    const v = (e.getAttribute("enableprefiltering") ?? "").toLowerCase();
    return v === "1" || v === "true";
  });
  for (const t of targets) {
    const entity = t.getAttribute("name") ?? "";
    const paramName = (t.getAttribute("prefilterparametername") ?? `CRM_${entity}`).toLowerCase();
    t.removeAttribute("enableprefiltering");
    t.removeAttribute("prefilterparametername");
    if (prefilter.mode === "records" && prefilter.ids?.length && prefilter.entity?.toLowerCase() === entity.toLowerCase()) {
      const pk = dv ? (await dv.entityMeta(entity)).primaryId : `${entity}id`;
      const filter = doc.createElement("filter");
      filter.setAttribute("type", "and");
      const cond = doc.createElement("condition");
      cond.setAttribute("attribute", pk);
      cond.setAttribute("operator", "in");
      for (const id of prefilter.ids) {
        const ve = doc.createElement("value");
        ve.textContent = id;
        cond.appendChild(ve);
      }
      filter.appendChild(cond);
      t.appendChild(filter);
    } else if (prefilter.mode !== "none") {
      const df = prefilter.defaultFilters?.get(paramName) ?? findDefaultFor(prefilter.defaultFilters, entity);
      if (df) {
        for (const c of Array.from(df.childNodes)) {
          if (c.nodeType === 1 && ((c as Element).localName === "filter" || (c as Element).localName === "link-entity")) {
            t.appendChild(doc.importNode(c, true));
          }
        }
      }
    }
  }
  // Strip other report-only attributes the Web API rejects.
  for (const el of Array.from(fetch.getElementsByTagName("*"))) {
    el.removeAttribute("enableprefiltering");
    el.removeAttribute("prefilterparametername");
  }

  // 3. Give unaliased link-entities an alias so their columns are addressable.
  const aliasMap = new Map<string, string>();
  const used = new Set<string>();
  for (const le of Array.from(fetch.getElementsByTagName("link-entity"))) {
    let alias = le.getAttribute("alias");
    if (!alias) {
      const name = le.getAttribute("name") ?? "link";
      alias = name;
      let i = 1;
      while (used.has(alias)) alias = `${name}${i++}`;
      le.setAttribute("alias", alias);
      aliasMap.set(alias, name);
    }
    used.add(alias);
  }

  const xml = new XMLSerializer().serializeToString(fetch);
  return { xml, entity: root.getAttribute("name") ?? "", aliasMap };
}

function findDefaultFor(map: Map<string, Element> | undefined, entity: string): Element | undefined {
  if (!map) return undefined;
  for (const el of map.values()) if ((el.getAttribute("name") ?? "").toLowerCase() === entity.toLowerCase()) return el;
  return undefined;
}

/** Executes FetchXML via the Web API, following paging cookies. */
export async function executeFetch(dv: Dataverse, xml: string, entity: string): Promise<any[]> {
  const meta = await dv.entityMeta(entity);
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const fetch = doc.documentElement;
  const aggregate = (fetch.getAttribute("aggregate") ?? "").toLowerCase() === "true";
  const limited = fetch.hasAttribute("top") || fetch.hasAttribute("count");
  const out: any[] = [];
  let page = parseInt(fetch.getAttribute("page") ?? "1", 10) || 1;
  for (let i = 0; i < MAX_PAGES; i++) {
    if (!aggregate && !limited) {
      fetch.setAttribute("page", String(page));
      fetch.setAttribute("count", "5000");
    }
    const q = new XMLSerializer().serializeToString(fetch);
    const res = await dv.get(`${meta.entitySetName}?fetchXml=${encodeURIComponent(q)}`);
    out.push(...(res.value ?? []));
    if (aggregate || limited || !res["@Microsoft.Dynamics.CRM.morerecords"]) break;
    const cookieXml: string | undefined = res["@Microsoft.Dynamics.CRM.fetchxmlpagingcookie"];
    page++;
    if (cookieXml) {
      const c = new DOMParser().parseFromString(cookieXml, "application/xml").documentElement;
      const pc = c.getAttribute("pagingcookie");
      if (pc) fetch.setAttribute("paging-cookie", decodeURIComponent(decodeURIComponent(pc)));
    }
  }
  return out;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function rawValue(v: any): unknown {
  if (typeof v === "string" && ISO_DATE.test(v)) {
    if (v.length === 10) {
      const [y, m, d] = v.split("-").map(Number);
      return new Date(y, m - 1, d);
    }
    return new Date(v);
  }
  return v;
}

/** Converts Web API records to MSCRMFETCH-style rows for the RDL field list. */
export function toRows(records: any[], fields: FieldDef[]): Row[] {
  return records.map((rec) => {
    const norm = new Map<string, { raw: unknown; formatted?: string; entity?: string }>();
    for (const key of Object.keys(rec)) {
      if (key.includes("@") || key.startsWith("@")) continue;
      let base = key;
      const lk = /^_(.+)_value$/.exec(key);
      if (lk) base = lk[1];
      base = base.replace(/\./g, "_");
      const fv = rec[`${key}${FORMATTED}`];
      norm.set(base, { raw: rawValue(rec[key]), formatted: fv !== undefined ? String(fv) : undefined, entity: rec[`${key}${LOOKUP_ENTITY}`] });
    }
    const lowerIndex = new Map<string, string>();
    for (const k of norm.keys()) lowerIndex.set(k.toLowerCase(), k);

    const resolve = (name: string): unknown => {
      const exact = (k: string) => norm.get(k) ?? norm.get(lowerIndex.get(k.toLowerCase()) ?? "");
      let n = exact(name);
      if (n) return n.formatted ?? n.raw;
      if (name.endsWith("Value")) {
        n = exact(name.slice(0, -5));
        if (n) return n.raw;
      }
      if (name.endsWith("EntityName")) {
        n = exact(name.slice(0, -10));
        if (n) return n.entity ?? null;
      }
      // Unaliased link-entity naming fallbacks: match on the attribute part.
      const us = name.indexOf("_");
      if (us > 0) {
        const attr = name.slice(us + 1).toLowerCase();
        const matches = [...norm.keys()].filter((k) => k.toLowerCase().endsWith(`_${attr}`));
        if (matches.length === 1) {
          const m = norm.get(matches[0])!;
          return m.formatted ?? m.raw;
        }
      }
      return null;
    };

    const row: Row = {};
    for (const f of fields) {
      if (f.value !== undefined && f.dataField === undefined) continue; // calculated, filled later
      const df = f.dataField ?? f.name;
      row[f.name] = coerce(resolve(df), f.typeName);
    }
    // Keep everything else too, under its base name, for expressions that reference unlisted fields.
    for (const [k, v] of norm) {
      if (!(k in row)) row[k] = v.formatted ?? v.raw;
      if (!(`${k}Value` in row)) row[`${k}Value`] = v.raw;
    }
    return row;
  });
}

export function coerce(v: unknown, typeName?: string): unknown {
  if (v === null || v === undefined) return null;
  switch ((typeName ?? "").replace(/^System\./, "")) {
    case "Decimal":
    case "Double":
    case "Single":
    case "Int32":
    case "Int64":
    case "Int16":
    case "Byte":
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      {
        const n = Number(String(v).replace(/[^0-9.eE+-]/g, ""));
        return isNaN(n) ? v : n;
      }
    case "DateTime":
      if (v instanceof Date) return v;
      {
        const d = new Date(String(v));
        return isNaN(d.getTime()) ? v : d;
      }
    case "Boolean":
      if (typeof v === "boolean") return v;
      return String(v).toLowerCase() === "true" || v === 1;
    case "String":
      if (v instanceof Date) return v.toLocaleString();
      return typeof v === "string" ? v : String(v);
    default:
      return v;
  }
}

export { xmlEscape };

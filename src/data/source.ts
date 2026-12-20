// Where the report definition and its data come from: Dataverse (normal use,
// as the signed-in user) or sample files with invented data (`npm run dev`).

/* eslint-disable @typescript-eslint/no-explicit-any */
import type { DataSetDef, DataSourceDef } from "../rdl/model";
import type { Row } from "../expr/eval";
import { Dataverse, getXrm, type UserInfo } from "./dataverse";
import { executeFetch, parseDefaultFilter, prepareFetch, toRows, type PrefilterSpec } from "./fetchxml";
import { sampleRows } from "./mock";

export interface ReportRecord {
  id: string;
  name: string;
  fileName: string;
  rdl: string;
  defaultFilter?: string;
  description?: string;
  parentId?: string;
}

export interface RecordContext {
  context: string; // records | default
  entity?: string; // logical name of recordstype
  entityDisplayName?: string;
  /** Singular table name, e.g. "Quote". */
  entityLabel?: string;
  /** Primary name of the record when exactly one record is selected. */
  recordName?: string;
  ids: string[];
}

export interface ReportSource {
  kind: "dataverse" | "sample";
  dv: Dataverse | null;
  loadReport(id: string): Promise<ReportRecord>;
  /** Subreport / drillthrough target by name (relative to the parent report). */
  findReport(name: string, parent: ReportRecord): Promise<ReportRecord | null>;
  resolveRecordContext(recordsType: string | null, context: string, ids: string[]): Promise<RecordContext>;
  runDataSet(ds: DataSetDef, provider: DataSourceDef | undefined, params: Record<string, unknown>, report: ReportRecord, rc: RecordContext): Promise<{ rows: Row[]; query?: string; warning?: string }>;
  user(): Promise<UserInfo>;
  clientUrl: string;
}

const SELECT = "$select=reportid,name,filename,bodytext,defaultfilter,reporttypecode,bodyurl,description,_parentreportid_value";

export class DataverseSource implements ReportSource {
  kind = "dataverse" as const;
  dv: Dataverse;
  clientUrl: string;

  constructor(base?: string) {
    this.dv = new Dataverse(base);
    this.clientUrl = this.dv.base.replace(/\/api\/data\/v9\.2\/$/, "");
  }

  private toRecord(r: any): ReportRecord {
    if (r.reporttypecode === 3 && r.bodyurl) throw new Error(`This is a linked report. Open it at ${r.bodyurl}`);
    if (!r.bodytext) throw new Error("This report has no report definition (it may not be a Reporting Services report).");
    return {
      id: r.reportid,
      name: r.name,
      fileName: r.filename ?? r.name,
      rdl: r.bodytext,
      defaultFilter: r.defaultfilter ?? undefined,
      description: r.description ?? undefined,
      parentId: r._parentreportid_value ?? undefined,
    };
  }

  async loadReport(id: string): Promise<ReportRecord> {
    return this.toRecord(await this.dv.get(`reports(${id})?${SELECT}`));
  }

  async findReport(name: string, parent: ReportRecord): Promise<ReportRecord | null> {
    const n = name.replace(/^.*\//, "").replace(/\.rdl$/i, "").replace(/'/g, "''");
    const tries = [
      `reports?${SELECT}&$filter=_parentreportid_value eq ${parent.id} and (name eq '${n}' or filename eq '${n}.rdl')`,
      `reports?${SELECT}&$filter=name eq '${n}' or filename eq '${n}.rdl' or filename eq '${n}'`,
    ];
    for (const q of tries) {
      const r = await this.dv.get(q);
      if (r.value?.length) return this.toRecord(r.value[0]);
    }
    return null;
  }

  async resolveRecordContext(recordsType: string | null, context: string, ids: string[]): Promise<RecordContext> {
    if (!recordsType || context !== "records" || !ids.length) return { context: "default", ids: [] };
    const meta = /^\d+$/.test(recordsType) ? await this.dv.entityMetaByTypeCode(parseInt(recordsType, 10)) : await this.dv.entityMeta(recordsType);
    let recordName: string | undefined;
    if (ids.length === 1 && meta.primaryName) {
      try {
        const r = await this.dv.get(`${meta.entitySetName}(${ids[0]})?$select=${meta.primaryName}`);
        recordName = r?.[meta.primaryName] ?? undefined;
      } catch {
        /* no read access or deleted: fall back to the report name */
      }
    }
    return { context: "records", entity: meta.logicalName, entityDisplayName: meta.displayCollectionName, entityLabel: meta.displayName, recordName, ids };
  }

  async runDataSet(ds: DataSetDef, provider: DataSourceDef | undefined, params: Record<string, unknown>, report: ReportRecord, rc: RecordContext) {
    const p = (provider?.provider ?? "").toUpperCase();
    if (p && p !== "MSCRMFETCH") {
      return {
        rows: [],
        warning: `Dataset "${ds.name}" uses a ${provider?.provider} query, which only works on Dynamics on-premises Reporting Services. It returns no rows here; convert it to FetchXML to use it online.`,
      };
    }
    if (!ds.commandText?.trim()) return { rows: [] };
    const prefilter: PrefilterSpec = {
      mode: rc.context === "records" ? "records" : "default",
      entity: rc.entity,
      ids: rc.ids,
      defaultFilters: parseDefaultFilter(report.defaultFilter),
    };
    const { xml, entity } = await prepareFetch(ds.commandText, params, prefilter, this.dv);
    const records = await executeFetch(this.dv, xml, entity);
    return { rows: toRows(records, ds.fields), query: xml };
  }

  user(): Promise<UserInfo> {
    return this.dv.user();
  }
}

/** `npm run dev`: report files served by the dev server, data invented from the field list. */
export class SampleSource implements ReportSource {
  kind = "sample" as const;
  dv = null;
  clientUrl = window.location.origin;

  async loadReport(id: string): Promise<ReportRecord> {
    const res = await fetch(`/__samples/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(`Sample report ${id} not found.`);
    return { id, name: id.replace(/\.rdl$/i, ""), fileName: id, rdl: await res.text() };
  }

  async findReport(name: string): Promise<ReportRecord | null> {
    try {
      return await this.loadReport(name.toLowerCase().endsWith(".rdl") ? name : `${name}.rdl`);
    } catch {
      return null;
    }
  }

  async resolveRecordContext(recordsType: string | null, context: string, ids: string[]): Promise<RecordContext> {
    const isQuote = recordsType === "1084" || recordsType?.toLowerCase() === "quote";
    return {
      context: ids.length ? "records" : context,
      entity: recordsType ?? undefined,
      entityLabel: isQuote ? "Quote" : recordsType ?? undefined,
      recordName: ids.length === 1 ? "Sample Quote 1001" : undefined,
      ids,
    };
  }

  async runDataSet(ds: DataSetDef, _provider: DataSourceDef | undefined, params: Record<string, unknown>, _report: ReportRecord, rc: RecordContext) {
    let query: string | undefined;
    if (ds.commandText?.trim().startsWith("<fetch")) {
      try {
        query = (await prepareFetch(ds.commandText, params, { mode: rc.context === "records" ? "records" : "default", entity: rc.entity, ids: rc.ids }, null)).xml;
      } catch {
        /* show sample data anyway */
      }
    }
    return { rows: sampleRows(ds), query };
  }

  async user(): Promise<UserInfo> {
    return { id: "00000000-0000-0000-0000-000000000001", name: "Sample User", languageId: 1033, culture: navigator.language || "en-US", timeZoneName: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }
}

export function inDynamics(): boolean {
  if (getXrm()) return true;
  return /\/webresources\//i.test(window.location.pathname);
}

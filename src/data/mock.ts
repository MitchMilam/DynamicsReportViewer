// Invented rows for running sample reports without Dynamics (`npm run dev`).
// Values follow the MSCRMFETCH naming (x / xValue / xEntityName) so layouts,
// formats and visibility rules behave as they would with real data.

import type { DataSetDef } from "../rdl/model";
import type { Row } from "../expr/eval";

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const WORDS: [RegExp, (i: number) => string][] = [
  [/^dateformat$/i, () => "M/d/yyyy"],
  [/^timeformat$/i, () => "h:mm tt"],
  [/e?mail/i, () => "sample@example.com"],
  [/phone|fax|telephone/i, () => "(555) 123-4567"],
  [/city/i, () => "Denver"],
  [/state|province/i, () => "CO"],
  [/zip|postal/i, () => "80202"],
  [/country/i, () => "United States"],
  [/line1|street1|address1_line1/i, (i) => `${120 + i} Main Street`],
  [/line2|street2/i, () => "Suite 200"],
  [/line3|street3/i, () => ""],
  [/fullname|owner|preparedby|contact/i, () => "Pat Sample"],
  [/productnumber|productid$/i, (i) => `PN-${1001 + i}`],
  [/quotenumber/i, () => "QUO-01234-ABCD"],
  [/revision/i, () => "0"],
  [/description|comment|note/i, () => "Sample description text for preview purposes."],
  [/customer|account|company/i, () => "Contoso Ltd."],
  [/bracket/i, (i) => ["0-30", "31-60", "61-90", "91+"][i % 4]],
  [/status/i, (i) => ["Active", "On Hold", "Waiting"][i % 3]],
  [/shipping|payment|terms|method/i, () => "Net 30"],
  [/taxrate/i, () => "8.25"],
  [/name$/i, (i) => `Sample item ${i + 1}`],
];

const MONEY = /amount|price|total|tax|discount|cost|freight|support|training|install|warranty|plant|suppl|setup|fee|value$/i;

function sampleString(name: string, i: number): string {
  for (const [re, fn] of WORDS) if (re.test(name)) return fn(i);
  return `${name} ${i + 1}`;
}

function rowCount(ds: DataSetDef): number {
  const q = ds.commandText ?? "";
  if (/<entity[^>]*enableprefiltering\s*=\s*"(1|true)"/i.test(q)) return 1;
  if (/user|info|format|currency/i.test(ds.name)) return 1;
  return 6;
}

export function sampleRows(ds: DataSetDef): Row[] {
  const n = rowCount(ds);
  const rand = rng(hash(ds.name));
  const rows: Row[] = [];
  const names = new Set(ds.fields.map((f) => f.name));
  for (let i = 0; i < n; i++) {
    const row: Row = {};
    // raw values first (xValue fields), then their formatted partners
    for (const f of ds.fields) {
      const t = (f.typeName ?? "System.String").replace(/^System\./, "");
      const base = f.name.endsWith("Value") ? f.name.slice(0, -5) : f.name;
      if (t === "String" && /count$|^count/i.test(base) && !/name|text/i.test(base)) {
        row[f.name] = 1 + Math.floor(rand() * 40); // count-like field typed as text (common in SQL datasets)
        continue;
      }
      if (f.name.endsWith("EntityName")) {
        row[f.name] = /customer/i.test(f.name) ? "account" : f.name.replace(/idEntityName$|EntityName$/, "");
        continue;
      }
      switch (t) {
        case "Decimal":
        case "Double":
        case "Single":
          row[f.name] = MONEY.test(base) ? Math.round(rand() * 250000) / 100 : Math.round(rand() * 1000) / 100;
          if (/percentage|rate/i.test(base)) row[f.name] = Math.round(rand() * 1000) / 100;
          if (/quantity/i.test(base)) row[f.name] = 1 + Math.floor(rand() * 9);
          break;
        case "Int32":
        case "Int64":
        case "Int16":
          row[f.name] = /count/i.test(base) ? 1 + Math.floor(rand() * 40) : /line|number|state|status/i.test(base) ? i + 1 : Math.floor(rand() * 20);
          break;
        case "DateTime":
          row[f.name] = new Date(Date.now() + (i - 3) * 86400000 * 7);
          break;
        case "Boolean":
          row[f.name] = rand() > 0.5;
          break;
        case "Guid":
          row[f.name] = `00000000-0000-0000-0000-${String(hash(f.name + i)).padStart(12, "0").slice(0, 12)}`;
          break;
        default:
          break;
      }
    }
    for (const f of ds.fields) {
      if (f.name in row) continue;
      const raw = row[`${f.name}Value`];
      if (typeof raw === "number") {
        row[f.name] = MONEY.test(f.name) && !/percentage|rate|quantity/i.test(f.name) ? raw.toLocaleString("en-US", { style: "currency", currency: "USD" }) : raw.toLocaleString("en-US");
      } else if (raw instanceof Date) {
        row[f.name] = raw.toLocaleDateString("en-US");
      } else if (typeof raw === "boolean") {
        row[f.name] = raw ? "Yes" : "No";
      } else if (typeof raw === "string" && names.has(`${f.name}EntityName`)) {
        row[f.name] = sampleString(f.name, i);
      } else {
        row[f.name] = sampleString(f.name, i);
      }
    }
    rows.push(row);
  }
  return rows;
}

// Excel, CSV and web page exports, built from the evaluated report.

import { zipSync, strToU8 } from "fflate";
import type { ENode, EText } from "../render/nodes";
import { makeBands } from "../render/layout";
import { download } from "./download";

type Cell = string | number | null;

function textOf(n: EText): string {
  return n.paragraphs.map((p) => p.runs.map((r) => (r.html ? r.text.replace(/<[^>]+>/g, "") : r.text)).join("")).join("\n");
}

function cellValue(n: ENode | null): Cell {
  if (!n || n.kind !== "text") return n && n.kind === "message" ? n.text : null;
  const t = textOf(n);
  if (typeof n.value === "number" && isFinite(n.value) && n.paragraphs.length === 1 && n.paragraphs[0].runs.length === 1) {
    // Keep numbers numeric unless the formatted text is not a plain rendering of a number
    return n.value;
  }
  return t;
}

/** Flattens the report body into rows of cells (tables keep their grid). */
export function flatten(nodes: ENode[]): Cell[][] {
  const out: Cell[][] = [];
  for (const band of makeBands(nodes)) {
    const loose: ENode[] = [];
    const sorted = [...band.nodes].sort((a, b) => a.left - b.left);
    for (const n of sorted) {
      if (n.kind === "table") {
        if (loose.length) {
          out.push(loose.map(cellValue));
          loose.length = 0;
        }
        for (const r of n.rows) {
          const row: Cell[] = [];
          for (const c of r.cells) {
            if (!c) {
              row.push(null);
              continue;
            }
            if (c.node && c.node.kind !== "text" && c.node.kind !== "hidden") {
              const inner = flatten([{ ...c.node, left: 0, top: 0 }]).map((x) => x.filter((v) => v !== null && v !== "").join(" ")).join(" ");
              row.push(inner);
            } else row.push(cellValue(c.node));
          }
          if (row.some((v) => v !== null && v !== "")) out.push(row);
        }
        if (n.noRows) out.push([n.noRows]);
      } else if (n.kind === "rect") {
        if (loose.length) {
          out.push(loose.map(cellValue));
          loose.length = 0;
        }
        out.push(...flatten(n.children));
      } else if (n.kind === "text" || n.kind === "message") loose.push(n);
      else if (n.kind === "chart") {
        if (n.title) out.push([n.title]);
        out.push(["", ...n.series.map((s) => s.name)]);
        n.categories.forEach((c, i) => out.push([c, ...n.series.map((s) => s.values[i])]));
      }
    }
    if (loose.length) {
      const row = loose.map(cellValue);
      if (row.some((v) => v !== null && v !== "")) out.push(row);
    }
  }
  return out;
}

export function exportCsv(nodes: ENode[], fileName: string) {
  const rows = flatten(nodes);
  const esc = (v: Cell) => {
    if (v === null) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "\ufeff" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
  download(csv, "text/csv;charset=utf-8", `${fileName}.csv`);
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

function colName(i: number): string {
  let s = "";
  i++;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

export function exportXlsx(nodes: ENode[], fileName: string, sheetName = "Report") {
  const rows = flatten(nodes);
  const width = Math.max(1, ...rows.map((r) => r.length));
  const colWidths = Array.from({ length: width }, (_, c) => Math.min(60, Math.max(8, ...rows.map((r) => String(r[c] ?? "").length + 2))));
  const sheetRows = rows
    .map((r, ri) => {
      const cells = r
        .map((v, ci) => {
          if (v === null || v === "") return "";
          const ref = `${colName(ci)}${ri + 1}`;
          if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("")}</cols><sheetData>${sheetRows}</sheetData></worksheet>`;
  const safeSheet = xmlEsc(sheetName.replace(/[\\/*?:[\]]/g, " ").slice(0, 31) || "Report");
  const files = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${safeSheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
  };
  const zip = zipSync(files, { level: 6 });
  download(zip as BlobPart, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `${fileName}.xlsx`);
}

/** Self-contained HTML of the rendered pages (opens in any browser, prints faithfully). */
export function exportHtml(root: HTMLElement, fileName: string, title: string) {
  const css = Array.from(document.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .join("\n");
  const pages = Array.from(root.querySelectorAll<HTMLElement>(".rv-page"))
    .map((p) => p.outerHTML)
    .join("\n");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${xmlEsc(title)}</title><style>${css}
body{background:#e9e9e9;margin:0;padding:16px}.rv-page{margin:0 auto 16px}</style></head><body class="rv-export">${pages}</body></html>`;
  download(html, "text/html;charset=utf-8", `${fileName}.html`);
}


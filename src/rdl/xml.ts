// Small namespace-agnostic helpers over DOM Elements (works with the browser's
// DOMParser and with @xmldom/xmldom in tests).

export type El = Element;

export function kids(el: El | null | undefined, name?: string): El[] {
  if (!el) return [];
  const out: El[] = [];
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (!name || (n as El).localName === name)) out.push(n as El);
  }
  return out;
}

export function kid(el: El | null | undefined, name: string): El | null {
  if (!el) return null;
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n as El).localName === name) return n as El;
  }
  return null;
}

/** Follows a path of child names: path(el, "Page", "PageHeader"). */
export function path(el: El | null | undefined, ...names: string[]): El | null {
  let cur: El | null | undefined = el;
  for (const n of names) {
    cur = kid(cur, n);
    if (!cur) return null;
  }
  return cur ?? null;
}

export function text(el: El | null | undefined, name?: string): string | undefined {
  const e = name ? kid(el, name) : el;
  if (!e) return undefined;
  return e.textContent ?? undefined;
}

export function bool(el: El | null | undefined, name: string, dflt = false): boolean {
  const t = text(el, name);
  if (t == null) return dflt;
  return t.trim().toLowerCase() === "true";
}

export function parseXml(xml: string): Document {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const err = doc.getElementsByTagName("parsererror")[0];
  if (err) throw new Error(`The report definition is not valid XML: ${err.textContent?.slice(0, 300)}`);
  return doc;
}

const DPI = 96;

/** RDL size string ("1.5in", "2cm", "10pt", "12px") → CSS px at 96 DPI. */
export function size(v: string | undefined | null, dflt = 0): number {
  if (v == null) return dflt;
  const m = /^\s*(-?[0-9]*\.?[0-9]+)\s*([a-z]*)\s*$/i.exec(v);
  if (!m) return dflt;
  const n = parseFloat(m[1]);
  switch (m[2].toLowerCase()) {
    case "in":
      return n * DPI;
    case "cm":
      return (n * DPI) / 2.54;
    case "mm":
      return (n * DPI) / 25.4;
    case "pt":
      return (n * DPI) / 72;
    case "pc":
      return (n * DPI) / 6;
    case "px":
    case "":
      return n;
    default:
      return dflt;
  }
}

// VB-style value conversions and comparisons.

import { defaultDate, defaultNumber, getCulture } from "./format";

export type Value = unknown;

export class ExprError extends Error {}

export const isNothing = (v: Value): boolean => v === null || v === undefined || (typeof v === "number" && isNaN(v) && false);

export function toNum(v: Value): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? -1 : 0;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "") return 0;
    let neg = false;
    let t = s;
    if (/^\(.*\)$/.test(t)) {
      neg = true;
      t = t.slice(1, -1);
    }
    t = t.replace(/[$€£¥,\s%]/g, "");
    const n = Number(t);
    if (isNaN(n)) throw new ExprError(`Conversion from string "${v}" to a number is not valid.`);
    return neg ? -n : n;
  }
  if (Array.isArray(v)) return toNum(v[0]);
  return Number(v);
}

export function tryNum(v: Value): number | null {
  try {
    if (typeof v === "string" && v.trim() === "") return null;
    const n = toNum(v);
    return isNaN(n) ? null : n;
  } catch {
    return null;
  }
}

export function toStr(v: Value): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return defaultNumber(v, getCulture());
  if (typeof v === "boolean") return v ? "True" : "False";
  if (v instanceof Date) return defaultDate(v, getCulture(), true);
  if (Array.isArray(v)) return "System.Object[]";
  return String(v);
}

export function toBool(v: Value): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "true") return true;
    if (s === "false" || s === "") return false;
    const n = Number(s);
    if (!isNaN(n)) return n !== 0;
    throw new ExprError(`Conversion from string "${v}" to type 'Boolean' is not valid.`);
  }
  return !!v;
}

export function toDate(v: Value): Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v;
  if (typeof v === "number") return new Date(v);
  if (typeof v === "string") {
    const s = v.trim();
    // Date-only ISO strings are local dates, not UTC.
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    const d = new Date(s);
    if (isNaN(d.getTime())) throw new ExprError(`Conversion from string "${v}" to type 'Date' is not valid.`);
    return d;
  }
  throw new ExprError("Value cannot be converted to a date.");
}

/** VB comparison: returns <0, 0, >0. Nothing compares as the "empty" value of the other side's type. */
export function compare(a: Value, b: Value): number {
  if (isNothing(a) && isNothing(b)) return 0;
  if (isNothing(a)) a = emptyLike(b);
  if (isNothing(b)) b = emptyLike(a);
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    return (da?.getTime() ?? 0) - (db?.getTime() ?? 0);
  }
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return (a ? 1 : 0) - (b ? 1 : 0);
  if (typeof a === "number" || typeof b === "number" || typeof a === "boolean" || typeof b === "boolean") {
    const na = tryNum(a);
    const nb = tryNum(b);
    if (na !== null && nb !== null) return na - nb;
  }
  const sa = toStr(a);
  const sb = toStr(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function emptyLike(v: Value): Value {
  if (typeof v === "number") return 0;
  if (typeof v === "boolean") return false;
  if (v instanceof Date) return new Date(0);
  return "";
}

/** Sorting comparator: Nothing sorts first, like SSRS. */
export function sortCompare(a: Value, b: Value): number {
  const na = isNothing(a);
  const nb = isNothing(b);
  if (na || nb) return na && nb ? 0 : na ? -1 : 1;
  if (typeof a === "string" && typeof b === "string") return a.localeCompare(b, undefined, { sensitivity: "base" });
  return compare(a, b);
}

export function likeToRegex(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else if (ch === "#") re += "\\d";
    else if (ch === "[") {
      const end = pattern.indexOf("]", i);
      let cls = pattern.slice(i + 1, end);
      if (cls.startsWith("!")) cls = "^" + cls.slice(1);
      re += `[${cls}]`;
      i = end;
    } else re += ch.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "s");
}

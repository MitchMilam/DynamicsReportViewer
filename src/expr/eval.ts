// Evaluates RDL expressions: VB operators, the RDL collections (Fields,
// Parameters, ReportItems, Globals, User, Variables), aggregates with
// scopes, and the common VB / .NET functions used in reports.

import type { ReportDef } from "../rdl/model";
import { parseExpr, type Node } from "./parser";
import { formatDate, formatNumber, getCulture, type Culture } from "./format";
import { compare, ExprError, isNothing, likeToRegex, sortCompare, toBool, toDate, toNum, toStr, tryNum, type Value } from "./values";

export type Row = Record<string, unknown>;

export interface Scope {
  kind: "dataset" | "region" | "group" | "page";
  name: string;
  rows: Row[];
  parent?: Scope;
  dataSetName?: string;
}

export interface ParamValue {
  value: unknown; // array when multi-value
  label: unknown;
  multi: boolean;
}

export interface ReportRuntime {
  def: ReportDef;
  culture: Culture;
  parameters: Record<string, ParamValue>;
  dataSets: Record<string, Row[]>;
  globals: Record<string, unknown>;
  user: Record<string, unknown>;
  variables: Map<string, unknown>;
  /** Value of a report item by name in the given context (renderer supplied). */
  reportItemValue?: (name: string, ctx: EvalCtx) => unknown;
  /** Called once per distinct expression error, for diagnostics. */
  onError?: (expr: string, err: unknown) => void;
}

export interface EvalCtx {
  rt: ReportRuntime;
  scope?: Scope;
  row?: Row;
  page?: { number: number; total: number };
  /** ReportItems values recorded on the current page (for headers/footers). */
  pageItems?: Map<string, unknown>;
  /** Value of the current textbox (Me.Value), for style expressions. */
  me?: unknown;
}

export const ERROR = "#Error";

// ---------------------------------------------------------------- public API

export function isExpr(raw: unknown): raw is string {
  return typeof raw === "string" && raw.trimStart().startsWith("=");
}

/** Evaluates an RDL value: "=..." is an expression, anything else a constant string. */
export function evaluate(raw: string | undefined, ctx: EvalCtx): Value {
  if (raw === undefined) return undefined;
  if (!isExpr(raw)) return raw;
  const src = raw.trimStart().slice(1);
  try {
    return evalNode(parseExpr(src), ctx);
  } catch (e) {
    ctx.rt.onError?.(raw, e);
    return new EvalErrorValue(e instanceof Error ? e.message : String(e));
  }
}

export class EvalErrorValue {
  constructor(public message: string) {}
  toString() {
    return ERROR;
  }
}

export function evalString(raw: string | undefined, ctx: EvalCtx, dflt = ""): string {
  const v = evaluate(raw, ctx);
  if (v instanceof EvalErrorValue) return dflt;
  return v === undefined ? dflt : toStr(v);
}

export function evalBool(raw: string | undefined, ctx: EvalCtx, dflt = false): boolean {
  if (raw === undefined || raw.trim() === "") return dflt;
  const v = evaluate(raw, ctx);
  if (v instanceof EvalErrorValue) return dflt;
  try {
    return toBool(v);
  } catch {
    return dflt;
  }
}

// ---------------------------------------------------------------- markers

class Collection {
  constructor(public kind: string) {}
}
class FieldRef {
  constructor(public name: string) {}
}
class ParamRef {
  constructor(public name: string) {}
}
class ItemRef {
  constructor(public name: string) {}
}
class VarRef {
  constructor(public name: string) {}
}
class Ns {
  constructor(public path: string) {}
}

const NAMESPACES = new Set([
  "system",
  "microsoft",
  "datetime",
  "math",
  "convert",
  "string",
  "strings",
  "environment",
  "decimal",
  "int32",
  "int64",
  "int16",
  "integer",
  "double",
  "single",
  "boolean",
  "char",
  "timespan",
  "code",
  "cultureinfo",
  "globalization",
  "text",
  "regex",
  "visualbasic",
  "dateandtime",
  "conversion",
  "information",
  "interaction",
  "financial",
  "uri",
  "guid",
]);

// ---------------------------------------------------------------- evaluation

function evalNode(n: Node, ctx: EvalCtx): Value {
  switch (n.t) {
    case "lit":
      return n.v;
    case "id":
      return evalIdent(n.name, ctx);
    case "bang":
      return evalBang(evalNode(n.obj, ctx), n.name, ctx);
    case "mem":
      return evalMember(n, ctx);
    case "call":
      return evalCall(n, ctx);
    case "un": {
      const a = evalNode(n.a, ctx);
      if (n.op === "-") return isNothing(a) ? 0 : -toNum(a);
      if (n.op === "not") {
        if (typeof a === "number") return ~a;
        return !toBool(a);
      }
      throw new ExprError(`Unknown operator ${n.op}`);
    }
    case "bin":
      return evalBinary(n.op, n.a, n.b, ctx);
  }
}

function evalBinary(op: string, an: Node, bn: Node, ctx: EvalCtx): Value {
  // short-circuit forms
  if (op === "andalso") return toBool(evalNode(an, ctx)) && toBool(evalNode(bn, ctx));
  if (op === "orelse") return toBool(evalNode(an, ctx)) || toBool(evalNode(bn, ctx));
  const a = evalNode(an, ctx);
  const b = evalNode(bn, ctx);
  switch (op) {
    case "&":
      return toStr(unwrap(a)) + toStr(unwrap(b));
    case "+": {
      if (isNothing(a) && isNothing(b)) return null;
      if (typeof a === "string" && typeof b === "string") return a + b;
      if ((typeof a === "string" && isNothing(b)) || (typeof b === "string" && isNothing(a))) return toStr(a) + toStr(b);
      if (a instanceof Date || b instanceof Date) return toStr(a) + toStr(b);
      if (typeof a === "string" || typeof b === "string") {
        const na = tryNum(a);
        const nb = tryNum(b);
        if (na !== null && nb !== null) return na + nb;
        return toStr(a) + toStr(b);
      }
      return toNum(a) + toNum(b);
    }
    case "-":
      if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
      return toNum(a) - toNum(b);
    case "*":
      return toNum(a) * toNum(b);
    case "/": {
      const d = toNum(b);
      return toNum(a) / d;
    }
    case "\\": {
      const d = Math.round(toNum(b));
      if (d === 0) throw new ExprError("Attempted to divide by zero.");
      return Math.trunc(Math.round(toNum(a)) / d);
    }
    case "mod":
      return toNum(a) % toNum(b);
    case "^":
      return Math.pow(toNum(a), toNum(b));
    case "=":
      return compare(unwrap(a), unwrap(b)) === 0;
    case "<>":
      return compare(unwrap(a), unwrap(b)) !== 0;
    case "<":
      return compare(a, b) < 0;
    case ">":
      return compare(a, b) > 0;
    case "<=":
      return compare(a, b) <= 0;
    case ">=":
      return compare(a, b) >= 0;
    case "is":
      return isNothing(a) && isNothing(b) ? true : a === b;
    case "isnot":
      return !(isNothing(a) && isNothing(b)) && a !== b;
    case "like":
      return likeToRegex(toStr(b)).test(toStr(a));
    case "and":
      if (typeof a === "number" && typeof b === "number") return a & b;
      return toBool(a) && toBool(b);
    case "or":
      if (typeof a === "number" && typeof b === "number") return a | b;
      return toBool(a) || toBool(b);
    case "xor":
      if (typeof a === "number" && typeof b === "number") return a ^ b;
      return toBool(a) !== toBool(b);
    case "<<":
      return toNum(a) << toNum(b);
    case ">>":
      return toNum(a) >> toNum(b);
  }
  throw new ExprError(`Unknown operator ${op}`);
}

function unwrap(v: Value): Value {
  return Array.isArray(v) && v.length === 1 ? v[0] : v;
}

const VB_CONSTANTS: Record<string, Value> = {
  vbcrlf: "\r\n",
  vbnewline: "\r\n",
  vbcr: "\r",
  vblf: "\n",
  vbtab: "\t",
  vbnullstring: "",
  vbnullchar: "\0",
  vbback: "\b",
  vbformfeed: "\f",
  vbverticaltab: "\v",
};

function evalIdent(name: string, ctx: EvalCtx): Value {
  const lower = name.toLowerCase();
  switch (lower) {
    case "fields":
    case "parameters":
    case "reportitems":
    case "globals":
    case "user":
    case "variables":
    case "datasets":
    case "datasources":
      return new Collection(lower);
    case "me":
      return ctx.me;
  }
  if (lower in VB_CONSTANTS) return VB_CONSTANTS[lower];
  if (NAMESPACES.has(lower)) return new Ns(lower);
  // parameterless functions used as properties: Now, Today, ...
  const fn = FUNCS[lower];
  if (fn) return fn([], ctx, []);
  throw new ExprError(`'${name}' is not declared.`);
}

function evalBang(obj: Value, name: string, ctx: EvalCtx): Value {
  if (obj instanceof Collection) return collectionItem(obj.kind, name, ctx);
  throw new ExprError(`'!' is not valid on this value (${name}).`);
}

function collectionItem(kind: string, name: string, ctx: EvalCtx): Value {
  switch (kind) {
    case "fields":
      return new FieldRef(name);
    case "parameters":
      return new ParamRef(name);
    case "reportitems":
      return new ItemRef(name);
    case "variables":
      return new VarRef(name);
    case "globals":
      return globalValue(name, ctx);
    case "user": {
      const u = ctx.rt.user;
      const key = Object.keys(u).find((k) => k.toLowerCase() === name.toLowerCase());
      return key ? u[key] : null;
    }
    case "datasets":
    case "datasources":
      return null;
  }
  return null;
}

function globalValue(name: string, ctx: EvalCtx): Value {
  switch (name.toLowerCase()) {
    case "pagenumber":
    case "overallpagenumber":
      return ctx.page?.number ?? 1;
    case "totalpages":
    case "overalltotalpages":
      return ctx.page?.total ?? 1;
    case "pagename":
      return "";
    default: {
      const g = ctx.rt.globals;
      const key = Object.keys(g).find((k) => k.toLowerCase() === name.toLowerCase());
      return key ? g[key] : null;
    }
  }
}

function currentRow(ctx: EvalCtx): Row | undefined {
  if (ctx.row) return ctx.row;
  // Outside a row context SSRS uses the first row of the scope.
  let s = ctx.scope;
  while (s) {
    if (s.rows.length) return s.rows[0];
    s = s.parent;
  }
  return undefined;
}

function fieldValue(name: string, ctx: EvalCtx): Value {
  const row = currentRow(ctx);
  if (!row) return null;
  if (name in row) return row[name];
  const key = Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? row[key] : null;
}

function fieldMissing(name: string, ctx: EvalCtx): boolean {
  const row = currentRow(ctx);
  return !row || !(name in row);
}

function param(name: string, ctx: EvalCtx): ParamValue | undefined {
  const p = ctx.rt.parameters;
  if (name in p) return p[name];
  const key = Object.keys(p).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? p[key] : undefined;
}

function itemValue(name: string, ctx: EvalCtx): Value {
  if (ctx.pageItems?.has(name)) return ctx.pageItems.get(name);
  return ctx.rt.reportItemValue ? ctx.rt.reportItemValue(name, ctx) : null;
}

function variableValue(name: string, ctx: EvalCtx): Value {
  const vars = ctx.rt.variables;
  if (vars.has(name)) return vars.get(name);
  const def = ctx.rt.def.variables.find((v) => v.name.toLowerCase() === name.toLowerCase());
  if (!def) throw new ExprError(`Variable '${name}' is not defined.`);
  vars.set(name, null); // guard against self-reference
  const v = evaluate(def.value, { rt: ctx.rt, scope: ctx.scope });
  vars.set(name, v);
  return v;
}

function evalMember(n: Extract<Node, { t: "mem" }>, ctx: EvalCtx): Value {
  const obj = evalNode(n.obj, ctx);
  const name = n.name;
  const lower = name.toLowerCase();
  if (obj instanceof Ns) {
    const full = `${obj.path}.${lower}`;
    const sp = staticProperty(full, ctx);
    if (sp !== NO_VALUE) return sp;
    return new Ns(full);
  }
  if (obj instanceof Collection) return collectionItem(obj.kind, name, ctx);
  if (obj instanceof FieldRef) {
    if (lower === "value") return fieldValue(obj.name, ctx);
    if (lower === "ismissing") return fieldMissing(obj.name, ctx);
    if (lower === "label" || lower === "uniquename" || lower === "key") return fieldValue(obj.name, ctx);
    return null;
  }
  if (obj instanceof ParamRef) {
    const p = param(obj.name, ctx);
    if (!p) throw new ExprError(`Parameter '${obj.name}' is not defined.`);
    if (lower === "value") return p.value;
    if (lower === "label") return p.label;
    if (lower === "count") return Array.isArray(p.value) ? p.value.length : 1;
    if (lower === "ismultivalue") return p.multi;
    return null;
  }
  if (obj instanceof ItemRef) {
    if (lower === "value") return itemValue(obj.name, ctx);
    return null;
  }
  if (obj instanceof VarRef) {
    if (lower === "value") return variableValue(obj.name, ctx);
    return null;
  }
  return instanceMember(obj, lower, [], false);
}

const NO_VALUE = Symbol("none");

function staticProperty(path: string, ctx: EvalCtx): Value | typeof NO_VALUE {
  const p = path.replace(/^system\./, "");
  switch (p) {
    case "datetime.now":
      return new Date();
    case "datetime.today":
      return today();
    case "datetime.utcnow":
      return new Date();
    case "datetime.minvalue":
      return new Date(1, 0, 1);
    case "datetime.maxvalue":
      return new Date(9999, 11, 31, 23, 59, 59);
    case "string.empty":
      return "";
    case "environment.newline":
      return "\r\n";
    case "math.pi":
      return Math.PI;
    case "math.e":
      return Math.E;
    case "decimal.zero":
      return 0;
    case "dbnull.value":
      return null;
  }
  void ctx;
  return NO_VALUE;
}

function today(): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function evalCall(n: Extract<Node, { t: "call" }>, ctx: EvalCtx): Value {
  const fn = n.fn;
  if (fn.t === "id") {
    const lower = fn.name.toLowerCase();
    if (lower === "fields" || lower === "parameters" || lower === "reportitems" || lower === "variables" || lower === "globals" || lower === "user") {
      const key = toStr(evalNode(n.args[0], ctx));
      return collectionItem(lower, key, ctx);
    }
    const agg = AGGREGATES[lower];
    if (agg) return agg(n.args, ctx);
    const special = SPECIAL[lower];
    if (special) return special(n.args, ctx);
    const f = FUNCS[lower];
    if (f) {
      const args = n.args.map((a) => evalNode(a, ctx));
      return f(args, ctx, n.args);
    }
    // calling a variable value with an index, e.g. arr(0) isn't possible with plain ids
    throw new ExprError(`'${fn.name}' is not a supported function.`);
  }
  if (fn.t === "mem") {
    const target = evalNode(fn.obj, ctx);
    const lower = fn.name.toLowerCase();
    if (target instanceof Ns) {
      const full = `${target.path}.${lower}`;
      const args = n.args.map((a) => evalNode(a, ctx));
      return staticCall(full, args, ctx, n.args);
    }
    if (target instanceof FieldRef || target instanceof ParamRef || target instanceof ItemRef || target instanceof VarRef) {
      // e.g. Fields!x.Value(0) is unusual; resolve the member first then index
      const v = evalMember(fn, ctx);
      return indexValue(v, n.args.map((a) => evalNode(a, ctx)));
    }
    const args = n.args.map((a) => evalNode(a, ctx));
    return instanceMember(target, lower, args, true);
  }
  // value(index) – arrays, multi-value parameters, strings (chars)
  const v = evalNode(fn, ctx);
  if (v instanceof Collection) return collectionItem(v.kind, toStr(evalNode(n.args[0], ctx)), ctx);
  return indexValue(v, n.args.map((a) => evalNode(a, ctx)));
}

function indexValue(v: Value, args: Value[]): Value {
  if (args.length === 0) return v;
  const i = toNum(args[0]);
  if (Array.isArray(v)) return v[i] ?? null;
  if (typeof v === "string") return v.charAt(i);
  throw new ExprError("Value is not an array.");
}

// ---------------------------------------------------------------- instance members (.ToString(), .Length, ...)

function instanceMember(v: Value, name: string, args: Value[], isCall: boolean): Value {
  if (v instanceof EvalErrorValue) throw new ExprError(v.message);
  switch (name) {
    case "value":
      return v;
    case "hasvalue":
      return !isNothing(v);
    case "tostring": {
      if (args.length && args[0] !== undefined) return formatAny(v, toStr(args[0]));
      return toStr(v);
    }
    case "gettype":
      return typeof v;
    case "equals":
      return compare(v, args[0]) === 0;
    case "compareto":
      return Math.sign(compare(v, args[0]));
  }
  if (isNothing(v)) throw new ExprError(`Object reference not set to an instance of an object (.${name}).`);
  if (Array.isArray(v)) {
    switch (name) {
      case "length":
      case "count":
        return v.length;
      case "getvalue":
        return v[toNum(args[0])];
      case "contains":
        return v.some((x) => compare(x, args[0]) === 0);
      case "getupperbound":
        return v.length - 1;
    }
  }
  if (v instanceof Date) {
    switch (name) {
      case "year":
        return v.getFullYear();
      case "month":
        return v.getMonth() + 1;
      case "day":
        return v.getDate();
      case "hour":
        return v.getHours();
      case "minute":
        return v.getMinutes();
      case "second":
        return v.getSeconds();
      case "millisecond":
        return v.getMilliseconds();
      case "dayofweek":
        return v.getDay();
      case "dayofyear":
        return Math.floor((v.getTime() - new Date(v.getFullYear(), 0, 0).getTime()) / 86400000);
      case "date":
        return new Date(v.getFullYear(), v.getMonth(), v.getDate());
      case "ticks":
        return v.getTime() * 10000 + 621355968000000000;
      case "adddays":
        return new Date(v.getTime() + toNum(args[0]) * 86400000);
      case "addhours":
        return new Date(v.getTime() + toNum(args[0]) * 3600000);
      case "addminutes":
        return new Date(v.getTime() + toNum(args[0]) * 60000);
      case "addseconds":
        return new Date(v.getTime() + toNum(args[0]) * 1000);
      case "addmonths":
        return dateAdd("m", toNum(args[0]), v);
      case "addyears":
        return dateAdd("yyyy", toNum(args[0]), v);
      case "toshortdatestring":
        return formatDate(v, "d", getCulture());
      case "tolongdatestring":
        return formatDate(v, "D", getCulture());
      case "toshorttimestring":
        return formatDate(v, "t", getCulture());
      case "tolongtimestring":
        return formatDate(v, "T", getCulture());
      case "tolocaltime":
      case "touniversaltime":
        return v;
    }
  }
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    const s = toStr(v);
    switch (name) {
      case "length":
        return s.length;
      case "toupper":
      case "toupperinvariant":
        return s.toUpperCase();
      case "tolower":
      case "tolowerinvariant":
        return s.toLowerCase();
      case "trim":
        return args.length ? trimChars(s, toStr(args[0]), true, true) : s.trim();
      case "trimstart":
        return args.length ? trimChars(s, toStr(args[0]), true, false) : s.trimStart();
      case "trimend":
        return args.length ? trimChars(s, toStr(args[0]), false, true) : s.trimEnd();
      case "substring":
        return args.length > 1 ? s.substr(toNum(args[0]), toNum(args[1])) : s.substring(toNum(args[0]));
      case "indexof":
        return s.indexOf(toStr(args[0]), args[1] !== undefined ? toNum(args[1]) : 0);
      case "lastindexof":
        return s.lastIndexOf(toStr(args[0]));
      case "contains":
        return s.includes(toStr(args[0]));
      case "startswith":
        return s.startsWith(toStr(args[0]));
      case "endswith":
        return s.endsWith(toStr(args[0]));
      case "replace":
        return s.split(toStr(args[0])).join(toStr(args[1]));
      case "split":
        return s.split(args.length ? toStr(args[0]) : " ");
      case "padleft":
        return s.padStart(toNum(args[0]), args[1] !== undefined ? toStr(args[1]) : " ");
      case "padright":
        return s.padEnd(toNum(args[0]), args[1] !== undefined ? toStr(args[1]) : " ");
      case "insert":
        return s.slice(0, toNum(args[0])) + toStr(args[1]) + s.slice(toNum(args[0]));
      case "remove":
        return args.length > 1 ? s.slice(0, toNum(args[0])) + s.slice(toNum(args[0]) + toNum(args[1])) : s.slice(0, toNum(args[0]));
      case "chars":
        return s.charAt(toNum(args[0]));
    }
  }
  if (!isCall) return null;
  throw new ExprError(`'.${name}' is not supported.`);
}

function trimChars(s: string, chars: string, start: boolean, end: boolean): string {
  let a = 0;
  let b = s.length;
  if (start) while (a < b && chars.includes(s[a])) a++;
  if (end) while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

// ---------------------------------------------------------------- static calls (DateTime.Parse, Math.Round, ...)

function staticCall(path: string, args: Value[], ctx: EvalCtx, raw: Node[]): Value {
  let p = path.replace(/^system\./, "").replace(/^microsoft\.visualbasic\.(strings|dateandtime|conversion|information|interaction|financial)\./, "").replace(/^microsoft\.visualbasic\./, "");
  switch (p) {
    case "datetime.parse":
    case "convert.todatetime":
    case "datetime.parseexact":
      return toDate(args[0]);
    case "datetime.daysinmonth":
      return new Date(toNum(args[0]), toNum(args[1]), 0).getDate();
    case "datetime.isleapyear": {
      const y = toNum(args[0]);
      return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    }
    case "datetime.compare":
      return Math.sign(compare(args[0], args[1]));
    case "datetime":
    case "date":
      return new Date(toNum(args[0]), toNum(args[1]) - 1, toNum(args[2]), toNum(args[3] ?? 0), toNum(args[4] ?? 0), toNum(args[5] ?? 0));
    case "string.format":
      return stringFormat(toStr(args[0]), args.slice(1));
    case "string.isnullorempty":
      return isNothing(args[0]) || toStr(args[0]) === "";
    case "string.isnullorwhitespace":
      return isNothing(args[0]) || toStr(args[0]).trim() === "";
    case "string.concat":
      return args.map(toStr).join("");
    case "string.join": {
      const list = Array.isArray(args[1]) ? args[1] : args.slice(1);
      return list.map(toStr).join(toStr(args[0]));
    }
    case "string.compare":
      return Math.sign(compare(args[0], args[1]));
    case "math.round": {
      const digits = args[1] !== undefined ? toNum(args[1]) : 0;
      return bankersRound(toNum(args[0]), digits);
    }
    case "math.abs":
      return Math.abs(toNum(args[0]));
    case "math.floor":
      return Math.floor(toNum(args[0]));
    case "math.ceiling":
      return Math.ceil(toNum(args[0]));
    case "math.truncate":
      return Math.trunc(toNum(args[0]));
    case "math.max":
      return Math.max(toNum(args[0]), toNum(args[1]));
    case "math.min":
      return Math.min(toNum(args[0]), toNum(args[1]));
    case "math.pow":
      return Math.pow(toNum(args[0]), toNum(args[1]));
    case "math.sqrt":
      return Math.sqrt(toNum(args[0]));
    case "math.sign":
      return Math.sign(toNum(args[0]));
    case "math.log":
      return Math.log(toNum(args[0]));
    case "math.log10":
      return Math.log10(toNum(args[0]));
    case "math.exp":
      return Math.exp(toNum(args[0]));
    case "convert.toint32":
    case "convert.toint16":
    case "convert.toint64":
    case "int32.parse":
    case "integer.parse":
    case "int64.parse":
      return bankersRound(toNum(args[0]), 0);
    case "convert.todecimal":
    case "convert.todouble":
    case "convert.tosingle":
    case "decimal.parse":
    case "double.parse":
      return toNum(args[0]);
    case "convert.tostring":
      return args[1] !== undefined ? formatAny(args[0], toStr(args[1])) : toStr(args[0]);
    case "convert.toboolean":
    case "boolean.parse":
      return toBool(args[0]);
    case "convert.isdbnull":
      return isNothing(args[0]);
    case "decimal.round":
      return bankersRound(toNum(args[0]), args[1] !== undefined ? toNum(args[1]) : 0);
    case "decimal.truncate":
      return Math.trunc(toNum(args[0]));
    case "timespan.fromdays":
      return toNum(args[0]) * 86400000;
    case "guid.newguid":
      return crypto.randomUUID();
    case "uri.escapedatastring":
      return encodeURIComponent(toStr(args[0]));
    case "text.regularexpressions.regex.replace":
    case "regex.replace":
      return toStr(args[0]).replace(new RegExp(toStr(args[1]), "g"), toStr(args[2]));
    case "text.regularexpressions.regex.ismatch":
    case "regex.ismatch":
      return new RegExp(toStr(args[1])).test(toStr(args[0]));
  }
  // Dynamics CRM report helpers
  if (p.startsWith("microsoft.crm.reporting.rdlhelper.")) {
    const m = p.slice("microsoft.crm.reporting.rdlhelper.".length);
    if (m.endsWith("convertutctolocaltime") || m.endsWith("converttouserlocaltime")) return toDate(args[0]);
    if (m.endsWith("convertlocaltoutctime")) return toDate(args[0]);
    if (m.endsWith("getformatstring")) return "";
    return args[0] ?? null;
  }
  // VB module-qualified functions (Strings.Left, DateAndTime.DateAdd, ...)
  const last = p.split(".").pop()!;
  if (FUNCS[last] && /^(strings|dateandtime|conversion|information|interaction|financial|vbmath)\./.test(p)) return FUNCS[last](args, ctx, raw);
  if (p.startsWith("code.")) throw new ExprError(`Custom code (${path}) is not supported.`);
  throw new ExprError(`'${path}' is not supported.`);
}

export function bankersRound(n: number, digits = 0): number {
  const f = Math.pow(10, digits);
  const x = n * f;
  const r = Math.round(x);
  const diff = Math.abs(x - Math.trunc(x));
  if (Math.abs(diff - 0.5) < 1e-9) {
    const t = Math.trunc(x);
    return (t % 2 === 0 ? t : t + Math.sign(x)) / f;
  }
  return r / f;
}

function stringFormat(fmt: string, args: Value[]): string {
  return fmt.replace(/\{\{|\}\}|\{(\d+)(,(-?\d+))?(:([^}]*))?\}/g, (m, idx, _a, align, _b, f) => {
    if (m === "{{") return "{";
    if (m === "}}") return "}";
    const v = args[Number(idx)];
    let s = f ? formatAny(v, f) : toStr(v);
    if (align) {
      const w = Number(align);
      s = w < 0 ? s.padEnd(-w) : s.padStart(w);
    }
    return s;
  });
}

/** Formats a value with a .NET format string. */
export function formatAny(v: Value, fmt: string, culture?: Culture): string {
  if (isNothing(v)) return "";
  const c = culture ?? getCulture();
  if (v instanceof Date) return formatDate(v, fmt, c);
  if (typeof v === "number") return formatNumber(v, fmt, c);
  if (typeof v === "boolean") return toStr(v);
  if (typeof v === "string") {
    // .NET leaves strings untouched by format strings
    return v;
  }
  return toStr(v);
}

// ---------------------------------------------------------------- VB functions

type Fn = (args: Value[], ctx: EvalCtx, raw: Node[]) => Value;

function dateAdd(interval: string, n: number, d: Date): Date {
  const r = new Date(d.getTime());
  switch (interval.toLowerCase()) {
    case "yyyy":
    case "year":
      r.setFullYear(r.getFullYear() + n);
      break;
    case "q":
    case "quarter":
      r.setMonth(r.getMonth() + 3 * n);
      break;
    case "m":
    case "month":
      r.setMonth(r.getMonth() + n);
      break;
    case "y":
    case "d":
    case "w":
    case "day":
    case "dayofyear":
    case "weekday":
      r.setDate(r.getDate() + n);
      break;
    case "ww":
    case "weekofyear":
      r.setDate(r.getDate() + 7 * n);
      break;
    case "h":
    case "hour":
      r.setHours(r.getHours() + n);
      break;
    case "n":
    case "minute":
      r.setMinutes(r.getMinutes() + n);
      break;
    case "s":
    case "second":
      r.setSeconds(r.getSeconds() + n);
      break;
  }
  return r;
}

function dateDiff(interval: string, a: Date, b: Date): number {
  const ms = b.getTime() - a.getTime();
  switch (interval.toLowerCase()) {
    case "yyyy":
    case "year":
      return b.getFullYear() - a.getFullYear();
    case "q":
    case "quarter":
      return (b.getFullYear() - a.getFullYear()) * 4 + Math.floor(b.getMonth() / 3) - Math.floor(a.getMonth() / 3);
    case "m":
    case "month":
      return (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
    case "d":
    case "y":
    case "day":
    case "dayofyear": {
      const da = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
      const db = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
      return Math.round((db - da) / 86400000);
    }
    case "w":
    case "weekday":
      return Math.trunc(ms / (7 * 86400000));
    case "ww":
    case "weekofyear":
      return Math.trunc(ms / (7 * 86400000));
    case "h":
    case "hour":
      return Math.trunc(ms / 3600000);
    case "n":
    case "minute":
      return Math.trunc(ms / 60000);
    case "s":
    case "second":
      return Math.trunc(ms / 1000);
  }
  return 0;
}

function vbFormat(v: Value, fmt: string | undefined): string {
  if (isNothing(v)) return "";
  if (!fmt) return toStr(v);
  const named: Record<string, string> = {
    "general number": "G",
    currency: "C",
    fixed: "F",
    standard: "N",
    percent: "P",
    scientific: "E2",
    "general date": "G",
    "long date": "D",
    "medium date": "dd-MMM-yy",
    "short date": "d",
    "long time": "T",
    "medium time": "hh:mm tt",
    "short time": "HH:mm",
    "yes/no": "yesno",
    "true/false": "truefalse",
    "on/off": "onoff",
  };
  const f = named[fmt.toLowerCase()] ?? fmt;
  if (f === "yesno") return toBool(v) ? "Yes" : "No";
  if (f === "truefalse") return toBool(v) ? "True" : "False";
  if (f === "onoff") return toBool(v) ? "On" : "Off";
  if (typeof v === "string") {
    const n = tryNum(v);
    if (n !== null && !/[dMyHhms]/.test(f)) return formatNumber(n, f);
    try {
      const d = toDate(v);
      if (d && /[dMyHhmst]/.test(f)) return formatDate(d, f);
    } catch {
      /* not a date */
    }
    return v;
  }
  return formatAny(v, f);
}

function choose(index: number, items: Value[]): Value {
  return items[index - 1] ?? null;
}

const FUNCS: Record<string, Fn> = {
  __array: (a) => a,
  __typeof: (a) => {
    const v = a[0];
    const ty = toStr(a[1]).toLowerCase();
    if (ty === "string") return typeof v === "string";
    if (ty === "date" || ty === "datetime") return v instanceof Date;
    if (ty === "boolean") return typeof v === "boolean";
    return typeof v === "number";
  },
  __ctype: (a) => {
    const ty = toStr(a[1]).toLowerCase();
    if (ty.includes("string")) return toStr(a[0]);
    if (ty.includes("date")) return toDate(a[0]);
    if (ty.includes("bool")) return toBool(a[0]);
    if (ty.includes("int") || ty.includes("long") || ty.includes("short")) return bankersRound(toNum(a[0]));
    if (ty.includes("decimal") || ty.includes("double") || ty.includes("single")) return toNum(a[0]);
    return a[0];
  },
  // conversions
  cstr: (a) => toStr(a[0]),
  cint: (a) => bankersRound(toNum(a[0])),
  clng: (a) => bankersRound(toNum(a[0])),
  cshort: (a) => bankersRound(toNum(a[0])),
  cbyte: (a) => bankersRound(toNum(a[0])),
  cdec: (a) => toNum(a[0]),
  cdbl: (a) => toNum(a[0]),
  csng: (a) => toNum(a[0]),
  ccur: (a) => toNum(a[0]),
  cbool: (a) => toBool(a[0]),
  cdate: (a) => toDate(a[0]),
  cobj: (a) => a[0],
  val: (a) => {
    const m = /^\s*[-+]?\d*\.?\d*(e[-+]?\d+)?/i.exec(toStr(a[0]).replace(/\s/g, ""));
    return m && m[0] ? parseFloat(m[0]) || 0 : 0;
  },
  int: (a) => Math.floor(toNum(a[0])),
  fix: (a) => Math.trunc(toNum(a[0])),
  abs: (a) => Math.abs(toNum(a[0])),
  round: (a) => bankersRound(toNum(a[0]), a[1] !== undefined ? toNum(a[1]) : 0),
  sgn: (a) => Math.sign(toNum(a[0])),
  sqr: (a) => Math.sqrt(toNum(a[0])),
  rnd: () => Math.random(),
  hex: (a) => Math.trunc(toNum(a[0])).toString(16).toUpperCase(),
  oct: (a) => Math.trunc(toNum(a[0])).toString(8),
  // inspection
  isnothing: (a) => isNothing(a[0]),
  isnumeric: (a) => typeof a[0] === "number" || (typeof a[0] === "string" && a[0].trim() !== "" && tryNum(a[0]) !== null),
  isdate: (a) => {
    if (a[0] instanceof Date) return true;
    if (typeof a[0] !== "string" || !a[0].trim()) return false;
    return !isNaN(new Date(a[0]).getTime());
  },
  isarray: (a) => Array.isArray(a[0]),
  isdbnull: (a) => isNothing(a[0]),
  iserror: (a) => a[0] instanceof EvalErrorValue,
  typename: (a) => (isNothing(a[0]) ? "Nothing" : a[0] instanceof Date ? "Date" : typeof a[0] === "number" ? "Decimal" : typeof a[0] === "boolean" ? "Boolean" : "String"),
  // strings
  len: (a) => (isNothing(a[0]) ? 0 : toStr(a[0]).length),
  left: (a) => toStr(a[0]).slice(0, Math.max(0, toNum(a[1]))),
  right: (a) => {
    const s = toStr(a[0]);
    const n = Math.max(0, toNum(a[1]));
    return n === 0 ? "" : s.slice(-n);
  },
  mid: (a) => {
    const s = toStr(a[0]);
    const start = toNum(a[1]) - 1;
    return a[2] !== undefined ? s.substr(Math.max(0, start), Math.max(0, toNum(a[2]))) : s.substring(Math.max(0, start));
  },
  instr: (a) => {
    // InStr([start,] string1, string2[, compare])
    let start = 1;
    let s1: Value;
    let s2: Value;
    if (typeof a[0] === "number" && a.length >= 3) {
      start = a[0];
      s1 = a[1];
      s2 = a[2];
    } else {
      s1 = a[0];
      s2 = a[1];
    }
    const hay = toStr(s1);
    const needle = toStr(s2);
    if (isNothing(s1) || hay === "") return 0;
    if (needle === "") return start;
    return hay.indexOf(needle, start - 1) + 1;
  },
  instrrev: (a) => toStr(a[0]).lastIndexOf(toStr(a[1])) + 1,
  ucase: (a) => toStr(a[0]).toUpperCase(),
  lcase: (a) => toStr(a[0]).toLowerCase(),
  trim: (a) => toStr(a[0]).trim(),
  ltrim: (a) => toStr(a[0]).trimStart(),
  rtrim: (a) => toStr(a[0]).trimEnd(),
  space: (a) => " ".repeat(Math.max(0, toNum(a[0]))),
  strdup: (a) => toStr(a[1]).charAt(0).repeat(Math.max(0, toNum(a[0]))),
  strreverse: (a) => toStr(a[0]).split("").reverse().join(""),
  strconv: (a) => {
    const s = toStr(a[0]);
    const mode = toNum(a[1]);
    if (mode === 1) return s.toUpperCase();
    if (mode === 2) return s.toLowerCase();
    if (mode === 3) return s.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
    return s;
  },
  strcomp: (a) => Math.sign(compare(toStr(a[0]), toStr(a[1]))),
  replace: (a) => {
    if (isNothing(a[0])) return null;
    return toStr(a[0]).split(toStr(a[1])).join(toStr(a[2]));
  },
  split: (a) => toStr(a[0]).split(a[1] !== undefined ? toStr(a[1]) : " "),
  join: (a) => {
    const list = Array.isArray(a[0]) ? a[0] : isNothing(a[0]) ? [] : [a[0]];
    return list.map(toStr).join(a[1] !== undefined ? toStr(a[1]) : " ");
  },
  chr: (a) => String.fromCharCode(toNum(a[0])),
  chrw: (a) => String.fromCharCode(toNum(a[0])),
  asc: (a) => toStr(a[0]).charCodeAt(0),
  ascw: (a) => toStr(a[0]).charCodeAt(0),
  filter: (a) => (Array.isArray(a[0]) ? a[0].filter((x) => toStr(x).includes(toStr(a[1]))) : []),
  ubound: (a) => (Array.isArray(a[0]) ? a[0].length - 1 : -1),
  lbound: () => 0,
  // formatting
  format: (a) => vbFormat(a[0], a[1] === undefined ? undefined : toStr(a[1])),
  formatcurrency: (a) => (isNothing(a[0]) ? "" : formatNumber(toNum(a[0]), `C${a[1] !== undefined && toNum(a[1]) >= 0 ? toNum(a[1]) : 2}`)),
  formatnumber: (a) => (isNothing(a[0]) ? "" : formatNumber(toNum(a[0]), `N${a[1] !== undefined && toNum(a[1]) >= 0 ? toNum(a[1]) : 2}`)),
  formatpercent: (a) => (isNothing(a[0]) ? "" : formatNumber(toNum(a[0]), `P${a[1] !== undefined && toNum(a[1]) >= 0 ? toNum(a[1]) : 2}`)),
  formatdatetime: (a) => {
    const d = toDate(a[0]);
    if (!d) return "";
    const f = ["G", "D", "d", "T", "HH:mm"][a[1] !== undefined ? toNum(a[1]) : 0] ?? "G";
    return formatDate(d, f);
  },
  // dates
  now: () => new Date(),
  today: () => today(),
  timeofday: () => new Date(),
  datestring: () => formatDate(new Date(), "MM-dd-yyyy"),
  timer: () => (Date.now() - today().getTime()) / 1000,
  dateadd: (a) => dateAdd(toStr(a[0]), toNum(a[1]), toDate(a[2]) ?? new Date()),
  datediff: (a) => dateDiff(toStr(a[0]), toDate(a[1]) ?? new Date(), toDate(a[2]) ?? new Date()),
  datepart: (a) => {
    const d = toDate(a[1]) ?? new Date();
    switch (toStr(a[0]).toLowerCase()) {
      case "yyyy":
      case "year":
        return d.getFullYear();
      case "q":
      case "quarter":
        return Math.floor(d.getMonth() / 3) + 1;
      case "m":
      case "month":
        return d.getMonth() + 1;
      case "d":
      case "day":
        return d.getDate();
      case "w":
      case "weekday":
        return d.getDay() + 1;
      case "y":
      case "dayofyear":
        return Math.floor((d.getTime() - new Date(d.getFullYear(), 0, 0).getTime()) / 86400000);
      case "ww":
      case "weekofyear": {
        const jan1 = new Date(d.getFullYear(), 0, 1);
        return Math.ceil(((d.getTime() - jan1.getTime()) / 86400000 + jan1.getDay() + 1) / 7);
      }
      case "h":
      case "hour":
        return d.getHours();
      case "n":
      case "minute":
        return d.getMinutes();
      case "s":
      case "second":
        return d.getSeconds();
    }
    return 0;
  },
  dateserial: (a) => new Date(toNum(a[0]), toNum(a[1]) - 1, toNum(a[2])),
  timeserial: (a) => new Date(1, 0, 1, toNum(a[0]), toNum(a[1]), toNum(a[2])),
  datevalue: (a) => {
    const d = toDate(a[0]);
    return d ? new Date(d.getFullYear(), d.getMonth(), d.getDate()) : null;
  },
  timevalue: (a) => toDate(a[0]),
  year: (a) => toDate(a[0])?.getFullYear() ?? 1,
  month: (a) => (toDate(a[0])?.getMonth() ?? 0) + 1,
  day: (a) => toDate(a[0])?.getDate() ?? 1,
  hour: (a) => toDate(a[0])?.getHours() ?? 0,
  minute: (a) => toDate(a[0])?.getMinutes() ?? 0,
  second: (a) => toDate(a[0])?.getSeconds() ?? 0,
  weekday: (a) => (toDate(a[0])?.getDay() ?? 0) + 1,
  monthname: (a) => getCulture().months[toNum(a[0]) - 1] ?? "",
  weekdayname: (a) => (toBool(a[1]) ? getCulture().daysShort : getCulture().days)[toNum(a[0]) - 1] ?? "",
  // misc
  choose: (a) => choose(toNum(a[0]), a.slice(1)),
  rgb: (a) => `#${[a[0], a[1], a[2]].map((x) => Math.max(0, Math.min(255, toNum(x))).toString(16).padStart(2, "0")).join("")}`,
  inscope: (_a, ctx, raw) => {
    const name = raw[0] && raw[0].t === "lit" ? toStr(raw[0].v) : "";
    let s = ctx.scope;
    while (s) {
      if (s.name === name) return true;
      s = s.parent;
    }
    return false;
  },
  level: () => 0,
  pmt: (a) => {
    const rate = toNum(a[0]);
    const nper = toNum(a[1]);
    const pv = toNum(a[2]);
    const fv = toNum(a[3] ?? 0);
    if (rate === 0) return -(pv + fv) / nper;
    const pow = Math.pow(1 + rate, nper);
    return -(rate * (pv * pow + fv)) / (pow - 1);
  },
};

// Functions that need lazy argument evaluation.
const SPECIAL: Record<string, (raw: Node[], ctx: EvalCtx) => Value> = {
  iif: (raw, ctx) => (toBool(evalNode(raw[0], ctx)) ? evalNode(raw[1], ctx) : evalNode(raw[2], ctx)),
  if: (raw, ctx) => {
    if (raw.length === 2) {
      const v = evalNode(raw[0], ctx);
      return isNothing(v) ? evalNode(raw[1], ctx) : v;
    }
    return toBool(evalNode(raw[0], ctx)) ? evalNode(raw[1], ctx) : evalNode(raw[2], ctx);
  },
  switch: (raw, ctx) => {
    for (let i = 0; i + 1 < raw.length; i += 2) if (toBool(evalNode(raw[i], ctx))) return evalNode(raw[i + 1], ctx);
    return null;
  },
  lookup: (raw, ctx) => {
    const rows = scopeRows(ctx, raw[3]);
    const key = evalNode(raw[0], ctx);
    for (const r of rows) {
      const c = { ...ctx, row: r, scope: { kind: "dataset" as const, name: "", rows } };
      if (compare(evalNode(raw[1], c), key) === 0) return evalNode(raw[2], c);
    }
    return null;
  },
  lookupset: (raw, ctx) => {
    const rows = scopeRows(ctx, raw[3]);
    const key = evalNode(raw[0], ctx);
    const out: Value[] = [];
    for (const r of rows) {
      const c = { ...ctx, row: r, scope: { kind: "dataset" as const, name: "", rows } };
      if (compare(evalNode(raw[1], c), key) === 0) out.push(evalNode(raw[2], c));
    }
    return out;
  },
  multilookup: (raw, ctx) => {
    const rows = scopeRows(ctx, raw[3]);
    const keys = evalNode(raw[0], ctx);
    const list = Array.isArray(keys) ? keys : [keys];
    return list.map((k) => {
      for (const r of rows) {
        const c = { ...ctx, row: r, scope: { kind: "dataset" as const, name: "", rows } };
        if (compare(evalNode(raw[1], c), k) === 0) return evalNode(raw[2], c);
      }
      return null;
    });
  },
  previous: (raw, ctx) => {
    const rows = scopeRows(ctx, raw[1]);
    const i = ctx.row ? rows.indexOf(ctx.row) : -1;
    if (i <= 0) return null;
    return evalNode(raw[0], { ...ctx, row: rows[i - 1] });
  },
  rownumber: (raw, ctx) => {
    const rows = scopeRows(ctx, raw[0], true);
    return ctx.row ? rows.indexOf(ctx.row) + 1 : rows.length;
  },
  runningvalue: (raw, ctx) => {
    const rows = scopeRows(ctx, raw[2], true);
    const fn = raw[1].t === "id" ? raw[1].name.toLowerCase() : toStr(evalNode(raw[1], ctx)).toLowerCase();
    const i = ctx.row ? rows.indexOf(ctx.row) : rows.length - 1;
    const upto = rows.slice(0, i + 1);
    return aggregateRows(fn, raw[0], upto, ctx);
  },
};

function scopeRows(ctx: EvalCtx, scopeArg: Node | undefined, outermostWhenNothing = false): Row[] {
  if (!scopeArg || (scopeArg.t === "lit" && scopeArg.v === undefined)) {
    return ctx.scope?.rows ?? [];
  }
  if (scopeArg.t === "lit" && scopeArg.v === null) {
    if (outermostWhenNothing) {
      let s = ctx.scope;
      while (s?.parent && s.parent.kind !== "page") s = s.parent;
      return s?.rows ?? [];
    }
    return ctx.scope?.rows ?? [];
  }
  const name = toStr(evalNode(scopeArg, ctx));
  let s = ctx.scope;
  while (s) {
    if (s.name === name) return s.rows;
    s = s.parent;
  }
  const ds = ctx.rt.dataSets[name] ?? ctx.rt.dataSets[Object.keys(ctx.rt.dataSets).find((k) => k.toLowerCase() === name.toLowerCase()) ?? ""];
  if (ds) return ds;
  throw new ExprError(`The scope '${name}' does not exist.`);
}

function aggregateRows(fn: string, expr: Node | undefined, rows: Row[], ctx: EvalCtx): Value {
  const values = (): Value[] => (expr ? rows.map((r) => evalNode(expr, { ...ctx, row: r })) : []);
  switch (fn) {
    case "sum": {
      const vals = values().filter((v) => !isNothing(v));
      if (!vals.length) return null;
      return vals.reduce<number>((s, v) => s + toNum(v), 0);
    }
    case "count":
      return values().filter((v) => !isNothing(v)).length;
    case "countdistinct": {
      const set = new Set(values().filter((v) => !isNothing(v)).map((v) => (v instanceof Date ? v.getTime() : typeof v === "string" ? `s:${v}` : `n:${String(v)}`)));
      return set.size;
    }
    case "countrows":
      return rows.length;
    case "avg": {
      const vals = values().filter((v) => !isNothing(v));
      if (!vals.length) return null;
      return vals.reduce<number>((s, v) => s + toNum(v), 0) / vals.length;
    }
    case "max":
    case "min": {
      const vals = values().filter((v) => !isNothing(v));
      if (!vals.length) return null;
      return vals.reduce((m, v) => ((fn === "max" ? compare(v, m) > 0 : compare(v, m) < 0) ? v : m));
    }
    case "first":
      return rows.length && expr ? evalNode(expr, { ...ctx, row: rows[0] }) : null;
    case "last":
      return rows.length && expr ? evalNode(expr, { ...ctx, row: rows[rows.length - 1] }) : null;
    case "stdev":
    case "stdevp":
    case "var":
    case "varp": {
      const vals = values()
        .filter((v) => !isNothing(v))
        .map(toNum);
      const n = vals.length;
      if (n < (fn.endsWith("p") ? 1 : 2)) return null;
      const mean = vals.reduce((s, v) => s + v, 0) / n;
      const ss = vals.reduce((s, v) => s + (v - mean) ** 2, 0);
      const variance = ss / (fn.endsWith("p") ? n : n - 1);
      return fn.startsWith("stdev") ? Math.sqrt(variance) : variance;
    }
    case "aggregate":
      return rows.length && expr ? evalNode(expr, { ...ctx, row: rows[0] }) : null;
  }
  throw new ExprError(`Unknown aggregate ${fn}`);
}

const AGGREGATES: Record<string, (raw: Node[], ctx: EvalCtx) => Value> = Object.fromEntries(
  ["sum", "count", "countdistinct", "countrows", "avg", "max", "min", "first", "last", "stdev", "stdevp", "var", "varp", "aggregate"].map((fn) => [
    fn,
    (raw: Node[], ctx: EvalCtx) => {
      if (fn === "countrows") return scopeRows(ctx, raw[0]).length;
      const rows = scopeRows(ctx, raw[1]);
      return aggregateRows(fn, raw[0], rows, ctx);
    },
  ]),
);

export { sortCompare, toStr, toNum, toBool, toDate, isNothing };

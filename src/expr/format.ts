// .NET-style formatting of numbers and dates (standard and custom format
// strings), as used by RDL Style/Format, Format(), FormatNumber(), etc.
// Culture data comes from Intl for the requested language.

export interface Culture {
  name: string;
  decimal: string;
  group: string;
  currencySymbol: string;
  currencyPattern: string; // e.g. "$n" / "n €"
  negCurrencyPattern: string; // e.g. "-$n" / "($n)"
  percentPattern: string; // "n%" / "n %"
  months: string[];
  monthsShort: string[];
  days: string[];
  daysShort: string[];
  am: string;
  pm: string;
  shortDate: string;
  longDate: string;
  shortTime: string;
  longTime: string;
  monthDay: string;
  yearMonth: string;
}

const cache = new Map<string, Culture>();

const CURRENCY_BY_LANG: Record<string, string> = {
  "en-us": "USD",
  "en-gb": "GBP",
  "en-ca": "CAD",
  "en-au": "AUD",
  "en-in": "INR",
  "fr-ca": "CAD",
  "es-mx": "MXN",
  "ja-jp": "JPY",
  "pt-br": "BRL",
  "de-ch": "CHF",
};

export function getCulture(lang?: string): Culture {
  const name = (lang || "en-US").trim() || "en-US";
  const hit = cache.get(name.toLowerCase());
  if (hit) return hit;
  let c: Culture;
  try {
    c = buildCulture(name);
  } catch {
    c = buildCulture("en-US");
  }
  cache.set(name.toLowerCase(), c);
  return c;
}

function buildCulture(name: string): Culture {
  const nf = new Intl.NumberFormat(name);
  const parts = nf.formatToParts(12345.6);
  const decimal = parts.find((p) => p.type === "decimal")?.value ?? ".";
  const group = parts.find((p) => p.type === "group")?.value ?? ",";
  const region = name.toLowerCase();
  const isoCurrency = CURRENCY_BY_LANG[region] ?? (/-(at|be|de|es|fi|fr|ie|it|lu|nl|pt|gr|sk|si|ee|lv|lt)$/.test(region) ? "EUR" : "USD");
  const cf = new Intl.NumberFormat(name, { style: "currency", currency: isoCurrency, currencySign: "accounting" });
  const cparts = cf.formatToParts(1);
  const currencySymbol = cparts.find((p) => p.type === "currency")?.value ?? "$";
  const pattern = (v: number) =>
    cf
      .formatToParts(v)
      .map((p) => (p.type === "currency" ? "$" : p.type === "integer" || p.type === "decimal" || p.type === "fraction" || p.type === "group" ? "n" : p.value))
      .join("")
      .replace(/n+/g, "n")
      .replace(/\u00a0/g, " ");
  const currencyPattern = pattern(1);
  let negCurrencyPattern = pattern(-1);
  if (region === "en-us") negCurrencyPattern = "($n)"; // .NET en-US default
  const pf = new Intl.NumberFormat(name, { style: "percent" });
  const percentPattern = pf
    .formatToParts(0.5)
    .map((p) => (p.type === "integer" ? "n" : p.value))
    .join("")
    .replace(/\u00a0/g, " ");

  const month = (m: number, style: "long" | "short") => new Intl.DateTimeFormat(name, { month: style }).format(new Date(2000, m, 15));
  const day = (d: number, style: "long" | "short") => new Intl.DateTimeFormat(name, { weekday: style }).format(new Date(2000, 0, 2 + d));
  const hourParts = new Intl.DateTimeFormat(name, { hour: "numeric" }).formatToParts(new Date(2000, 0, 1, 15));
  const h12 = hourParts.some((p) => p.type === "dayPeriod");
  const am = new Intl.DateTimeFormat(name, { hour: "numeric", hour12: true }).formatToParts(new Date(2000, 0, 1, 9)).find((p) => p.type === "dayPeriod")?.value ?? "AM";
  const pm = new Intl.DateTimeFormat(name, { hour: "numeric", hour12: true }).formatToParts(new Date(2000, 0, 1, 15)).find((p) => p.type === "dayPeriod")?.value ?? "PM";

  // Short date pattern derived from Intl (numeric day/month/year order and separator).
  const sdParts = new Intl.DateTimeFormat(name, { year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(2000, 10, 22));
  const shortDate = sdParts
    .map((p) => (p.type === "year" ? "yyyy" : p.type === "month" ? (p.value.length === 2 ? "M" : "M") : p.type === "day" ? "d" : p.value.replace(/[a-z]/gi, (ch) => `'${ch}'`)))
    .join("");
  const isUS = region === "en-us";
  return {
    name,
    decimal,
    group,
    currencySymbol,
    currencyPattern,
    negCurrencyPattern,
    percentPattern,
    months: Array.from({ length: 12 }, (_, i) => month(i, "long")),
    monthsShort: Array.from({ length: 12 }, (_, i) => month(i, "short")),
    days: Array.from({ length: 7 }, (_, i) => day(i, "long")),
    daysShort: Array.from({ length: 7 }, (_, i) => day(i, "short")),
    am,
    pm,
    shortDate: isUS ? "M/d/yyyy" : shortDate,
    longDate: isUS ? "dddd, MMMM d, yyyy" : "dddd, d MMMM yyyy",
    shortTime: h12 ? "h:mm tt" : "HH:mm",
    longTime: h12 ? "h:mm:ss tt" : "HH:mm:ss",
    monthDay: isUS ? "MMMM d" : "d MMMM",
    yearMonth: isUS ? "MMMM yyyy" : "MMMM yyyy",
  };
}

// ---------------------------------------------------------------- numbers

function groupDigits(int: string, sep: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/** Rounds half away from zero (like .NET decimal formatting). */
function toFixedAway(n: number, digits: number): string {
  const abs = Math.abs(n);
  const factor = Math.pow(10, digits);
  const r = Math.round((abs * factor + Number.EPSILON * abs * factor) ) / factor;
  return (n < 0 && r !== 0 ? "-" : "") + r.toFixed(digits);
}

function fixedParts(n: number, digits: number, c: Culture, grouping: boolean): string {
  const s = toFixedAway(Math.abs(n), digits);
  const [i, f] = s.split(".");
  return (grouping ? groupDigits(i, c.group) : i) + (f ? c.decimal + f : "");
}

function standardNumber(n: number, spec: string, c: Culture): string | null {
  const m = /^([CcDdEeFfGgNnPpXxRr])(\d{0,2})$/.exec(spec);
  if (!m) return null;
  const code = m[1];
  const prec = m[2] === "" ? undefined : parseInt(m[2], 10);
  const neg = n < 0;
  switch (code.toUpperCase()) {
    case "C": {
      const body = fixedParts(n, prec ?? 2, c, true);
      return (neg ? c.negCurrencyPattern : c.currencyPattern).replace("$", c.currencySymbol).replace("n", body);
    }
    case "N":
      return (neg ? "-" : "") + fixedParts(n, prec ?? 2, c, true);
    case "F":
      return (neg ? "-" : "") + fixedParts(n, prec ?? 2, c, false);
    case "P":
      return (neg ? "-" : "") + c.percentPattern.replace("n", fixedParts(n * 100, prec ?? 2, c, true)).replace(/^-/, "");
    case "D": {
      const s = Math.abs(Math.trunc(n)).toString().padStart(prec ?? 0, "0");
      return (neg ? "-" : "") + s;
    }
    case "E": {
      const s = Math.abs(n).toExponential(prec ?? 6);
      const [mant, exp] = s.split("e");
      const e = parseInt(exp, 10);
      return (neg ? "-" : "") + mant.replace(".", c.decimal) + (code === "E" ? "E" : "e") + (e < 0 ? "-" : "+") + Math.abs(e).toString().padStart(3, "0");
    }
    case "X": {
      const s = Math.trunc(n).toString(16).padStart(prec ?? 0, "0");
      return code === "X" ? s.toUpperCase() : s;
    }
    case "G":
    case "R":
      return defaultNumber(n, c);
  }
  return null;
}

export function defaultNumber(n: number, c: Culture = getCulture()): string {
  if (!isFinite(n)) return isNaN(n) ? "NaN" : n > 0 ? "∞" : "-∞";
  let s = String(Number.isInteger(n) ? n : parseFloat(n.toPrecision(15)));
  if (/e/i.test(s)) {
    s = n.toExponential().replace("e", "E").replace(/E\+?(-?)(\d)$/, "E$1+0$2");
  }
  return s.replace(".", c.decimal);
}

function splitSections(fmt: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q: string | null = null;
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (q) {
      cur += ch;
      if (ch === q) q = null;
    } else if (ch === "\\") {
      cur += ch + (fmt[i + 1] ?? "");
      i++;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ";") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function customNumber(n: number, fmt: string, c: Culture): string {
  const sections = splitSections(fmt);
  let sec = sections[0];
  let value = n;
  let forceNoSign = false;
  if (sections.length >= 2 && n < 0) {
    sec = sections[1] || sections[0];
    value = Math.abs(n);
    forceNoSign = !!sections[1];
  } else if (sections.length >= 3 && n === 0) {
    sec = sections[2] || sections[0];
  }

  // Tokenize the section into literals and the numeric pattern.
  let pct = 0;
  let permille = 0;
  let hasDigits = false;
  const tokens: { lit?: string; pat?: string }[] = [];
  let pat = "";
  const flushPat = () => {
    if (pat) tokens.push({ pat });
    pat = "";
  };
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i];
    if (ch === '"' || ch === "'") {
      const end = sec.indexOf(ch, i + 1);
      const lit = sec.slice(i + 1, end < 0 ? undefined : end);
      if (pat && /[0#]/.test(sec.slice(end + 1))) {
        // literal inside the numeric pattern; keep as a marker
        pat += "\u0001" + lit + "\u0002";
      } else {
        flushPat();
        tokens.push({ lit });
      }
      i = end < 0 ? sec.length : end;
    } else if (ch === "\\") {
      flushPat();
      tokens.push({ lit: sec[i + 1] ?? "" });
      i++;
    } else if (ch === "0" || ch === "#" || ch === "." || ch === ",") {
      if (ch === "0" || ch === "#") hasDigits = true;
      pat += ch;
    } else if ((ch === "E" || ch === "e") && /^[+-]?0/.test(sec.slice(i + 1)) && pat) {
      const m = /^[Ee]([+-]?)(0+)/.exec(sec.slice(i))!;
      pat += m[0];
      i += m[0].length - 1;
    } else {
      if (ch === "%") pct++;
      if (ch === "\u2030") permille++;
      if (pat && /[0#]/.test(sec.slice(i + 1)) && !/[%\u2030]/.test(ch)) {
        pat += "\u0001" + ch + "\u0002";
      } else {
        flushPat();
        tokens.push({ lit: ch });
      }
    }
  }
  flushPat();
  if (!hasDigits) {
    return tokens.map((t) => t.lit ?? t.pat ?? "").join("").replace(/[\u0001\u0002]/g, "");
  }
  value = value * Math.pow(100, pct) * Math.pow(1000, permille);

  // Only the first numeric pattern is used for digits.
  const patIdx = tokens.findIndex((t) => t.pat && /[0#]/.test(t.pat));
  let p = tokens[patIdx].pat!;
  const inlineLits: { pos: number; text: string }[] = [];
  // Strip inline literals, remembering their position among digit placeholders (integer part only, simplified).
  p = p.replace(/\u0001([^\u0002]*)\u0002/g, (_m, lit: string, off: number) => {
    inlineLits.push({ pos: off, text: lit });
    return "";
  });

  // Scaling commas: commas immediately before the decimal point (or end) divide by 1000.
  let intPat = p;
  let fracPat = "";
  let expPat = "";
  const em = /[Ee][+-]?0+$/.exec(p);
  if (em) {
    expPat = em[0];
    p = p.slice(0, em.index);
    intPat = p;
  }
  const dot = p.indexOf(".");
  if (dot >= 0) {
    intPat = p.slice(0, dot);
    fracPat = p.slice(dot + 1).replace(/[.,]/g, "");
  }
  while (intPat.endsWith(",")) {
    value /= 1000;
    intPat = intPat.slice(0, -1);
  }
  const grouping = intPat.includes(",");
  intPat = intPat.replace(/,/g, "");
  const minInt = (intPat.match(/0/g) ?? []).length;
  const minFrac = (fracPat.match(/0/g) ?? []).length;
  const maxFrac = fracPat.length;

  let expStr = "";
  if (expPat) {
    const e = value === 0 ? 0 : Math.floor(Math.log10(Math.abs(value)));
    const shift = e - (Math.max(minInt, 1) - 1);
    value = value / Math.pow(10, shift);
    const m = /^([Ee])([+-]?)(0+)$/.exec(expPat)!;
    const sign = shift < 0 ? "-" : m[2] === "+" ? "+" : "";
    expStr = m[1] + sign + Math.abs(shift).toString().padStart(m[3].length, "0");
  }

  const neg = value < 0;
  let s = toFixedAway(Math.abs(value), maxFrac);
  let [ip, fp = ""] = s.split(".");
  // trim optional fraction digits
  while (fp.length > minFrac && fp.endsWith("0")) fp = fp.slice(0, -1);
  if (ip === "0" && minInt === 0) ip = "";
  ip = ip.padStart(minInt, "0");
  if (grouping) ip = groupDigits(ip, c.group);
  let num = ip + (fp ? c.decimal + fp : "") + expStr;
  if (inlineLits.length && !grouping) {
    // Place inline literals (e.g. phone/SSN patterns "###-##-####") by digit position from the right.
    const digitsPat = p.replace(/[.,]/g, "");
    const totalSlots = digitsPat.length;
    const digits = ip.padStart(totalSlots, " ");
    let out = "";
    let di = 0;
    const litAt = new Map<number, string>();
    let slot = 0;
    let raw = tokens[patIdx].pat!;
    raw = raw.replace(/\u0001([^\u0002]*)\u0002/g, (_m, lit: string) => `\u0003${lit}\u0003`);
    for (const part of raw.split("\u0003")) {
      if (/^[0#.,]*$/.test(part)) slot += part.replace(/[.,]/g, "").length;
      else litAt.set(slot, (litAt.get(slot) ?? "") + part);
    }
    for (let i = 0; i < digits.length; i++) {
      if (litAt.has(i)) out += litAt.get(i);
      out += digits[i];
      di++;
    }
    if (litAt.has(digits.length)) out += litAt.get(digits.length);
    num = out.trimStart() + (fp ? c.decimal + fp : "");
    void di;
  }
  const isZero = !/[1-9]/.test(num);
  const sign = neg && !forceNoSign && !isZero ? "-" : "";
  return tokens
    .map((t, i) => (i === patIdx ? sign + num : t.lit !== undefined ? t.lit : ""))
    .join("");
}

export function formatNumber(n: number, fmt: string | undefined, culture?: Culture): string {
  const c = culture ?? getCulture();
  if (!fmt) return defaultNumber(n, c);
  const std = standardNumber(n, fmt.trim(), c);
  if (std !== null) return std;
  return customNumber(n, fmt, c);
}

// ---------------------------------------------------------------- dates

const DATE_STANDARD: Record<string, (c: Culture) => string> = {
  d: (c) => c.shortDate,
  D: (c) => c.longDate,
  f: (c) => `${c.longDate} ${c.shortTime}`,
  F: (c) => `${c.longDate} ${c.longTime}`,
  g: (c) => `${c.shortDate} ${c.shortTime}`,
  G: (c) => `${c.shortDate} ${c.longTime}`,
  M: (c) => c.monthDay,
  m: (c) => c.monthDay,
  t: (c) => c.shortTime,
  T: (c) => c.longTime,
  Y: (c) => c.yearMonth,
  y: (c) => c.yearMonth,
  s: () => "yyyy'-'MM'-'dd'T'HH':'mm':'ss",
  u: () => "yyyy'-'MM'-'dd HH':'mm':'ss'Z'",
  o: () => "yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fffffffK",
  O: () => "yyyy'-'MM'-'dd'T'HH':'mm':'ss'.'fffffffK",
  R: () => "ddd, dd MMM yyyy HH':'mm':'ss 'GMT'",
  r: () => "ddd, dd MMM yyyy HH':'mm':'ss 'GMT'",
};

export function formatDate(d: Date, fmt: string | undefined, culture?: Culture): string {
  const c = culture ?? getCulture();
  if (isNaN(d.getTime())) return "";
  let f = fmt?.trim() || "G";
  if (f.length === 1 && DATE_STANDARD[f]) {
    if (f === "u" || f === "R" || f === "r") d = new Date(d.getTime() + d.getTimezoneOffset() * 60000);
    f = DATE_STANDARD[f](c);
  }
  let out = "";
  for (let i = 0; i < f.length; ) {
    const ch = f[i];
    if (ch === "'" || ch === '"') {
      const end = f.indexOf(ch, i + 1);
      out += f.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? f.length : end + 1;
      continue;
    }
    if (ch === "\\") {
      out += f[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === "%" ) {
      i++;
      continue;
    }
    let n = 1;
    while (f[i + n] === ch) n++;
    i += n;
    const h = d.getHours();
    switch (ch) {
      case "y": {
        const y = d.getFullYear();
        out += n === 1 ? String(y % 100) : n === 2 ? String(y % 100).padStart(2, "0") : String(y).padStart(n, "0");
        break;
      }
      case "M":
        out += n === 1 ? String(d.getMonth() + 1) : n === 2 ? String(d.getMonth() + 1).padStart(2, "0") : n === 3 ? c.monthsShort[d.getMonth()] : c.months[d.getMonth()];
        break;
      case "d":
        out += n === 1 ? String(d.getDate()) : n === 2 ? String(d.getDate()).padStart(2, "0") : n === 3 ? c.daysShort[d.getDay()] : c.days[d.getDay()];
        break;
      case "h": {
        const hh = h % 12 || 12;
        out += n === 1 ? String(hh) : String(hh).padStart(2, "0");
        break;
      }
      case "H":
        out += n === 1 ? String(h) : String(h).padStart(2, "0");
        break;
      case "m":
        out += n === 1 ? String(d.getMinutes()) : String(d.getMinutes()).padStart(2, "0");
        break;
      case "s":
        out += n === 1 ? String(d.getSeconds()) : String(d.getSeconds()).padStart(2, "0");
        break;
      case "f":
      case "F": {
        const ms = String(d.getMilliseconds()).padStart(3, "0").padEnd(7, "0").slice(0, n);
        out += ch === "F" ? ms.replace(/0+$/, "") : ms;
        break;
      }
      case "t":
        out += n === 1 ? (h < 12 ? c.am : c.pm).charAt(0) : h < 12 ? c.am : c.pm;
        break;
      case "z":
      case "K": {
        const off = -d.getTimezoneOffset();
        const sign = off >= 0 ? "+" : "-";
        const oh = Math.floor(Math.abs(off) / 60);
        const om = Math.abs(off) % 60;
        out += ch === "K" || n >= 3 ? `${sign}${String(oh).padStart(2, "0")}:${String(om).padStart(2, "0")}` : n === 2 ? `${sign}${String(oh).padStart(2, "0")}` : `${sign}${oh}`;
        break;
      }
      case "g":
        out += "A.D.";
        break;
      case ":":
      case "/":
        out += ch.repeat(n);
        break;
      default:
        out += ch.repeat(n);
    }
  }
  return out;
}

/** VB/.NET default ToString() of a date: "M/d/yyyy h:mm:ss tt" (date only when the time is midnight for CStr). */
export function defaultDate(d: Date, c: Culture = getCulture(), dropMidnight = false): string {
  if (dropMidnight && d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0) return formatDate(d, "d", c);
  return formatDate(d, "G", c);
}

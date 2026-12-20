// Resolves RDL styles (constant or expression) into concrete CSS values.

import type { BorderDef, RStyle } from "../rdl/model";
import { evalString, type EvalCtx } from "../expr/eval";
import { size } from "../rdl/xml";

export interface BorderSide {
  width: number;
  style: string;
  color: string;
}

export interface Box {
  backgroundColor?: string;
  backgroundImage?: string;
  backgroundRepeat?: string;
  color: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: string;
  textDecoration: string;
  textAlign: string; // General | Left | Center | Right | Justify
  verticalAlign: string; // Top | Middle | Bottom
  padding: [number, number, number, number]; // t r b l
  border: { top: BorderSide | null; right: BorderSide | null; bottom: BorderSide | null; left: BorderSide | null };
  lineHeight?: number;
  writingMode?: string;
  format?: string;
  language?: string;
  direction?: string;
}

export interface TextStyle {
  color?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  fontStyle?: string;
  textDecoration?: string;
  format?: string;
  language?: string;
}

const WEIGHTS: Record<string, number> = {
  thin: 100,
  extralight: 200,
  light: 300,
  normal: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  extrabold: 800,
  heavy: 900,
};

export function cssColor(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const s = v.trim();
  if (!s || /^no\s*color$/i.test(s)) return undefined;
  // #AARRGGBB → rgba
  const m = /^#([0-9a-f]{2})([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const a = parseInt(m[1], 16) / 255;
    const rgb = m[2];
    return `rgba(${parseInt(rgb.slice(0, 2), 16)},${parseInt(rgb.slice(2, 4), 16)},${parseInt(rgb.slice(4, 6), 16)},${a.toFixed(3)})`;
  }
  return s;
}

function prop(style: RStyle | undefined, name: string, ctx: EvalCtx): string | undefined {
  const raw = style?.props[name];
  if (raw === undefined) return undefined;
  const v = evalString(raw, ctx, "").trim();
  return v === "" ? undefined : v;
}

function borderProp(def: BorderDef | undefined, key: keyof BorderDef, ctx: EvalCtx): string | undefined {
  const raw = def?.[key];
  if (raw === undefined) return undefined;
  const v = evalString(raw, ctx, "").trim();
  return v === "" ? undefined : v;
}

function side(style: RStyle, which: "top" | "right" | "bottom" | "left", ctx: EvalCtx): BorderSide | null {
  const d = style.border.default;
  const s = style.border[which];
  const st = (borderProp(s, "style", ctx) ?? borderProp(d, "style", ctx) ?? "None").toLowerCase();
  if (st === "none") return null;
  const width = size(borderProp(s, "width", ctx) ?? borderProp(d, "width", ctx) ?? "1pt", 1.333);
  const color = cssColor(borderProp(s, "color", ctx) ?? borderProp(d, "color", ctx)) ?? "black";
  const cssStyle = st === "windowinset" ? "inset" : st;
  return { width: Math.max(width, 0.5), style: cssStyle, color };
}

export function fontFamily(v: string | undefined): string {
  const f = (v ?? "Arial").replace(/["']/g, "").trim() || "Arial";
  return f;
}

export function resolveBox(style: RStyle, ctx: EvalCtx, textFallback?: RStyle): Box {
  const p = (n: string) => prop(style, n, ctx) ?? (textFallback ? prop(textFallback, n, ctx) : undefined);
  const weight = (p("FontWeight") ?? "Normal").toLowerCase();
  const bgImg = style.backgroundImage;
  void bgImg;
  return {
    backgroundColor: cssColor(prop(style, "BackgroundColor", ctx)),
    color: cssColor(p("Color")) ?? "black",
    fontFamily: fontFamily(p("FontFamily")),
    fontSize: size(p("FontSize") ?? "10pt", 13.333),
    fontWeight: WEIGHTS[weight] ?? (parseInt(weight, 10) || 400),
    fontStyle: (p("FontStyle") ?? "Normal").toLowerCase() === "italic" ? "italic" : "normal",
    textDecoration: decoration(p("TextDecoration")),
    textAlign: p("TextAlign") ?? "General",
    verticalAlign: prop(style, "VerticalAlign", ctx) ?? "Top",
    padding: [
      size(prop(style, "PaddingTop", ctx), 0),
      size(prop(style, "PaddingRight", ctx), 0),
      size(prop(style, "PaddingBottom", ctx), 0),
      size(prop(style, "PaddingLeft", ctx), 0),
    ],
    border: { top: side(style, "top", ctx), right: side(style, "right", ctx), bottom: side(style, "bottom", ctx), left: side(style, "left", ctx) },
    lineHeight: prop(style, "LineHeight", ctx) ? size(prop(style, "LineHeight", ctx)) : undefined,
    writingMode: prop(style, "WritingMode", ctx),
    format: p("Format"),
    language: p("Language"),
    direction: prop(style, "Direction", ctx),
  };
}

export function resolveText(style: RStyle, ctx: EvalCtx): TextStyle {
  const p = (n: string) => prop(style, n, ctx);
  const weight = p("FontWeight")?.toLowerCase();
  const fs = p("FontSize");
  return {
    color: cssColor(p("Color")),
    fontFamily: p("FontFamily") ? fontFamily(p("FontFamily")) : undefined,
    fontSize: fs ? size(fs, 13.333) : undefined,
    fontWeight: weight ? (WEIGHTS[weight] ?? (parseInt(weight, 10) || 400)) : undefined,
    fontStyle: p("FontStyle") ? (p("FontStyle")!.toLowerCase() === "italic" ? "italic" : "normal") : undefined,
    textDecoration: p("TextDecoration") ? decoration(p("TextDecoration")) : undefined,
    format: p("Format"),
    language: p("Language"),
  };
}

function decoration(v: string | undefined): string {
  switch ((v ?? "").toLowerCase()) {
    case "underline":
      return "underline";
    case "overline":
      return "overline";
    case "linethrough":
      return "line-through";
    default:
      return "none";
  }
}

const GENERIC: Record<string, string> = {
  "times new roman": "serif",
  georgia: "serif",
  garamond: "serif",
  "courier new": "monospace",
  consolas: "monospace",
  "lucida console": "monospace",
};

export function cssFontStack(f: string): string {
  const generic = GENERIC[f.toLowerCase()] ?? "sans-serif";
  return `"${f}", ${generic}`;
}

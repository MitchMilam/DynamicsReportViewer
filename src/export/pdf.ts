// Save as PDF: walks the rendered pages and redraws them as vector PDF
// (backgrounds, borders, text, images, links). Every word is placed exactly
// where the browser laid it out, so the PDF matches the screen. Charts and
// lines (SVG) are embedded as high-resolution images.

import { jsPDF } from "jspdf";
import { download } from "./download";

const PT = 0.75; // CSS px → PDF pt

type RGB = [number, number, number];

function parseColor(c: string): { rgb: RGB; a: number } | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(c);
  if (!m) return null;
  let a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  if (isNaN(a)) a = 1;
  return { rgb: [+m[1], +m[2], +m[3]], a };
}

function blend(c: { rgb: RGB; a: number }): RGB {
  return c.rgb.map((v) => Math.round(v * c.a + 255 * (1 - c.a))) as RGB;
}

function pdfFont(family: string, weight: string, style: string): [string, string] {
  const f = family.toLowerCase();
  const name = /courier|consolas|mono|lucida console/.test(f) ? "courier" : /times|georgia|garamond|serif(?!-)|book antiqua|cambria/.test(f) && !/sans-serif/.test(f.split(",")[0]) ? "times" : "helvetica";
  const bold = parseInt(weight, 10) >= 600 || weight === "bold";
  const italic = style === "italic" || style === "oblique";
  return [name, bold && italic ? "bolditalic" : bold ? "bold" : italic ? "italic" : "normal"];
}

const REPLACE: Record<string, string> = { "\u2212": "-", "\u200b": "", "\u00a0": " ", "\u2011": "-", "\u25e6": "o", "\u25aa": "\u2022" };
const WINANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

function pdfSafe(s: string): string {
  let out = "";
  for (const ch of s) {
    if (REPLACE[ch] !== undefined) out += REPLACE[ch];
    else if (ch.charCodeAt(0) < 256 || WINANSI_EXTRA.has(ch)) out += ch;
    else out += "?";
  }
  return out;
}

function intersect(a: DOMRect | null, b: DOMRect): DOMRect {
  if (!a) return b;
  const x = Math.max(a.left, b.left);
  const y = Math.max(a.top, b.top);
  const r = Math.min(a.right, b.right);
  const bt = Math.min(a.bottom, b.bottom);
  return new DOMRect(x, y, Math.max(0, r - x), Math.max(0, bt - y));
}

async function svgToPng(svg: SVGSVGElement, w: number, h: number): Promise<string | null> {
  try {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(w));
    clone.setAttribute("height", String(h));
    const xml = new XMLSerializer().serializeToString(clone);
    const img = new Image();
    const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("svg"));
      img.src = url;
    });
    const scale = 3;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(w * scale));
    canvas.height = Math.max(1, Math.ceil(h * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

async function imageData(img: HTMLImageElement): Promise<{ data: string; format: string } | null> {
  const src = img.currentSrc || img.src;
  const m = /^data:image\/(png|jpe?g|gif|bmp|webp);base64,/i.exec(src);
  if (m) {
    const f = m[1].toLowerCase();
    if (f === "png" || f === "jpeg" || f === "jpg") return { data: src, format: f === "png" ? "PNG" : "JPEG" };
  }
  // Re-encode anything else (gif, bmp, external) through a canvas.
  try {
    if (!img.complete) await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    return { data: canvas.toDataURL("image/png"), format: "PNG" };
  } catch {
    return null;
  }
}

export async function exportPdf(root: HTMLElement, fileName: string, title?: string): Promise<void> {
  const pages = Array.from(root.querySelectorAll<HTMLElement>(".rv-page"));
  if (!pages.length) throw new Error("Nothing to export.");
  const first = pages[0].getBoundingClientRect();
  const doc = new jsPDF({ unit: "pt", format: [first.width * PT, first.height * PT], orientation: first.width > first.height ? "landscape" : "portrait", compress: true });
  if (title) doc.setProperties({ title, creator: "Dynamics Report Viewer" });

  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    const origin = page.getBoundingClientRect();
    if (pi > 0) doc.addPage([origin.width * PT, origin.height * PT], origin.width > origin.height ? "landscape" : "portrait");
    const X = (v: number) => (v - origin.left) * PT;
    const Y = (v: number) => (v - origin.top) * PT;

    const drawBox = (el: Element, cs: CSSStyleDeclaration, r: DOMRect) => {
      const bg = parseColor(cs.backgroundColor);
      if (bg && bg.a > 0.01 && r.width > 0 && r.height > 0) {
        doc.setFillColor(...blend(bg));
        doc.rect(X(r.left), Y(r.top), r.width * PT, r.height * PT, "F");
      }
      const sides: [string, number, number, number, number][] = [
        ["Top", r.left, r.top, r.right, r.top],
        ["Right", r.right, r.top, r.right, r.bottom],
        ["Bottom", r.left, r.bottom, r.right, r.bottom],
        ["Left", r.left, r.top, r.left, r.bottom],
      ];
      for (const [s, x1, y1, x2, y2] of sides) {
        const w = parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`));
        const st = cs.getPropertyValue(`border-${s.toLowerCase()}-style`);
        if (!w || st === "none" || st === "hidden") continue;
        const col = parseColor(cs.getPropertyValue(`border-${s.toLowerCase()}-color`));
        if (!col || col.a < 0.01) continue;
        doc.setDrawColor(...blend(col));
        doc.setLineWidth(w * PT);
        if (st === "dashed") doc.setLineDashPattern([w * PT * 4, w * PT * 2], 0);
        else if (st === "dotted") doc.setLineDashPattern([w * PT, w * PT * 2], 0);
        else doc.setLineDashPattern([], 0);
        // stroke along the middle of the border
        const off = (w / 2) * (s === "Top" || s === "Left" ? 1 : -1);
        if (s === "Top" || s === "Bottom") doc.line(X(x1), Y(y1 + off), X(x2), Y(y2 + off));
        else doc.line(X(x1 + off), Y(y1), X(x2 + off), Y(y2));
        doc.setLineDashPattern([], 0);
      }
      void el;
    };

    const range = document.createRange();
    const drawText = (node: Text, clip: DOMRect | null) => {
      const text = node.textContent ?? "";
      if (!text.trim()) return;
      const parent = node.parentElement!;
      const cs = getComputedStyle(parent);
      if (cs.visibility === "hidden") return;
      const col = parseColor(cs.color) ?? { rgb: [0, 0, 0] as RGB, a: 1 };
      const [font, style] = pdfFont(cs.fontFamily, cs.fontWeight, cs.fontStyle);
      const fontPx = parseFloat(cs.fontSize) || 13;
      doc.setFont(font, style);
      doc.setFontSize(fontPx * PT);
      doc.setTextColor(...blend(col));
      const deco = cs.textDecorationLine || "";
      const re = /\S+/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
        const pieces: { s: string; r: DOMRect }[] = [];
        if (rects.length === 1) pieces.push({ s: m[0], r: rects[0] });
        else if (rects.length > 1) {
          // word wrapped mid-word: place characters individually
          for (let i = 0; i < m[0].length; i++) {
            range.setStart(node, m.index + i);
            range.setEnd(node, m.index + i + 1);
            const cr = range.getClientRects()[0];
            if (cr) pieces.push({ s: m[0][i], r: cr });
          }
        }
        for (const { s, r } of pieces) {
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          if (clip && (cx < clip.left - 0.5 || cx > clip.right + 0.5 || cy < clip.top - 0.5 || cy > clip.bottom + 0.5)) continue;
          const str = pdfSafe(s);
          if (!str) continue;
          const baseline = r.top + r.height * 0.79;
          const natural = doc.getTextWidth(str);
          const target = r.width * PT;
          const charSpace = str.length > 1 ? Math.max(-1, Math.min(1.5, (target - natural) / (str.length - 1))) : 0;
          doc.text(str, X(r.left), Y(baseline), { charSpace, baseline: "alphabetic" });
          if (deco.includes("underline") || deco.includes("line-through")) {
            doc.setDrawColor(...blend(col));
            doc.setLineWidth(Math.max(0.5, fontPx * PT * 0.06));
            const yLine = deco.includes("underline") ? baseline + fontPx * 0.1 : r.top + r.height * 0.55;
            doc.line(X(r.left), Y(yLine), X(r.right), Y(yLine));
          }
        }
      }
    };

    const walk = async (el: Element, clip: DOMRect | null) => {
      if (el instanceof HTMLElement && (el.classList.contains("rv-toggle") || el.getAttribute("aria-hidden") === "true")) return;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return;
      const r = el.getBoundingClientRect();
      if (el !== page) drawBox(el, cs, r);
      let childClip = clip;
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") childClip = intersect(clip, r);

      if (el instanceof SVGSVGElement) {
        if (r.width > 0 && r.height > 0) {
          const png = await svgToPng(el, r.width, r.height);
          if (png) doc.addImage(png, "PNG", X(r.left), Y(r.top), r.width * PT, r.height * PT);
        }
        return;
      }
      if (el instanceof HTMLImageElement) {
        const d = await imageData(el);
        if (d && r.width > 0 && r.height > 0) {
          let x = r.left;
          let y = r.top;
          let w = r.width;
          let h = r.height;
          const fit = cs.objectFit;
          const nw = el.naturalWidth || w;
          const nh = el.naturalHeight || h;
          if (fit === "contain") {
            const s = Math.min(w / nw, h / nh);
            w = nw * s;
            h = nh * s;
          } else if (fit === "none") {
            w = nw;
            h = nh;
          }
          const vis = intersect(childClip, new DOMRect(x, y, w, h));
          if (vis.width > 0 && vis.height > 0) {
            if (fit === "none" && (w > vis.width + 1 || h > vis.height + 1)) {
              // clipped image: draw the visible part through a canvas
              try {
                const img = new Image();
                img.src = d.data;
                await img.decode();
                const canvas = document.createElement("canvas");
                const sc = 2;
                canvas.width = Math.ceil(vis.width * sc);
                canvas.height = Math.ceil(vis.height * sc);
                canvas.getContext("2d")!.drawImage(img, (vis.left - x) * (nw / w), (vis.top - y) * (nh / h), vis.width * (nw / w), vis.height * (nh / h), 0, 0, canvas.width, canvas.height);
                doc.addImage(canvas.toDataURL("image/png"), "PNG", X(vis.left), Y(vis.top), vis.width * PT, vis.height * PT);
              } catch {
                /* skip */
              }
            } else doc.addImage(d.data, d.format, X(x), Y(y), w * PT, h * PT);
          }
          x = y = 0;
        }
        return;
      }
      if (el instanceof HTMLAnchorElement && el.href && /^(https?:|mailto:)/i.test(el.href)) {
        doc.link(X(r.left), Y(r.top), r.width * PT, r.height * PT, { url: el.href });
      }
      for (const c of Array.from(el.childNodes)) {
        if (c.nodeType === 3) drawText(c as Text, childClip);
        else if (c.nodeType === 1) await walk(c as Element, childClip);
      }
    };

    const pr = page.getBoundingClientRect();
    await walk(page, pr);
  }
  download(doc.output("blob"), "application/pdf", fileName.toLowerCase().endsWith(".pdf") ? fileName : `${fileName}.pdf`);
}

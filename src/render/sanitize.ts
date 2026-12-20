// Textbox runs with MarkupType=HTML support a small set of tags (as SSRS
// does). Everything else is reduced to text; scripts, event handlers and
// javascript: URLs never survive.

const ALLOWED = new Set(["b", "strong", "i", "em", "u", "s", "strike", "br", "p", "div", "span", "font", "ul", "ol", "li", "a", "h1", "h2", "h3", "h4", "h5", "h6", "sub", "sup", "hr", "blockquote", "pre", "code"]);
const STYLE_PROPS = /^(color|background-color|font-family|font-size|font-weight|font-style|text-decoration|text-align|padding(-\w+)?|margin(-\w+)?|line-height)$/i;

export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const root = doc.body.firstElementChild;
  if (!root) return "";
  const clean = (node: Node): string => {
    if (node.nodeType === 3) return escapeText(node.textContent ?? "");
    if (node.nodeType !== 1) return "";
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    const inner = Array.from(el.childNodes).map(clean).join("");
    if (!ALLOWED.has(tag)) return inner;
    const attrs: string[] = [];
    if (tag === "a") {
      const href = el.getAttribute("href") ?? "";
      if (/^(https?:|mailto:|tel:)/i.test(href.trim())) attrs.push(`href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer"`);
    }
    if (tag === "font") {
      const color = el.getAttribute("color");
      const face = el.getAttribute("face");
      const sz = el.getAttribute("size");
      const st: string[] = [];
      if (color && /^[#\w]+$/.test(color)) st.push(`color:${color}`);
      if (face && /^[\w\s,-]+$/.test(face)) st.push(`font-family:${face}`);
      if (sz && /^[1-7]$/.test(sz)) st.push(`font-size:${[0, 8, 10, 12, 14, 18, 24, 36][Number(sz)]}pt`);
      return `<span style="${escapeAttr(st.join(";"))}">${inner}</span>`;
    }
    const style = el.getAttribute("style");
    if (style) {
      const safe = style
        .split(";")
        .map((d) => d.split(":"))
        .filter(([k, v]) => k && v && STYLE_PROPS.test(k.trim()) && !/url\(|expression/i.test(v))
        .map(([k, v]) => `${k.trim()}:${v.trim()}`)
        .join(";");
      if (safe) attrs.push(`style="${escapeAttr(safe)}"`);
    }
    if (tag === "br" || tag === "hr") return `<${tag}>`;
    return `<${tag}${attrs.length ? " " + attrs.join(" ") : ""}>${inner}</${tag}>`;
  };
  return Array.from(root.childNodes).map(clean).join("");
}

function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, "&quot;");
}

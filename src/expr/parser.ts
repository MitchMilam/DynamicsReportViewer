// Lexer and parser for the VB.NET expression subset used in RDL.

export type Node =
  | { t: "lit"; v: unknown }
  | { t: "id"; name: string }
  | { t: "mem"; obj: Node; name: string }
  | { t: "bang"; obj: Node; name: string }
  | { t: "call"; fn: Node; args: Node[] }
  | { t: "un"; op: string; a: Node }
  | { t: "bin"; op: string; a: Node; b: Node };

type Tok =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "date"; v: Date }
  | { k: "id"; v: string }
  | { k: "op"; v: string }
  | { k: "eof" };

const KEYWORD_OPS = new Set(["and", "or", "not", "andalso", "orelse", "xor", "mod", "is", "isnot", "like"]);

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    // whitespace, newlines, line continuations
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "_" && /^_\s*(\r?\n)/.test(src.slice(i))) {
      i++;
      continue;
    }
    // comment
    if (ch === "'") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === '"' || ch === "\u201c" || ch === "\u201d") {
      let s = "";
      i++;
      while (i < n) {
        if (src[i] === '"' || src[i] === "\u201c" || src[i] === "\u201d") {
          if (src[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      // VB char literal suffix "x"c
      if ((src[i] === "c" || src[i] === "C") && !/[A-Za-z0-9_]/.test(src[i + 1] ?? "")) i++;
      out.push({ k: "str", v: s });
      continue;
    }
    if (ch === "#") {
      const end = src.indexOf("#", i + 1);
      if (end > i) {
        const d = new Date(src.slice(i + 1, end));
        if (!isNaN(d.getTime())) {
          out.push({ k: "date", v: d });
          i = end + 1;
          continue;
        }
      }
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(\d*\.?\d+(?:[eE][+-]?\d+)?|\d+\.)/.exec(src.slice(i))!;
      i += m[0].length;
      // type suffixes
      if (/^[DdRrFfIiLlSs@!#%]/.test(src[i] ?? "") && !/[A-Za-z0-9_]/.test(src[i + 1] ?? "")) i++;
      else if (/^(UI|UL|US)/i.test(src.slice(i, i + 2))) i += 2;
      out.push({ k: "num", v: parseFloat(m[0]) });
      continue;
    }
    if (ch === "&" && /[hH]/.test(src[i + 1] ?? "")) {
      const m = /^&[hH]([0-9a-fA-F]+)/.exec(src.slice(i));
      if (m) {
        out.push({ k: "num", v: parseInt(m[1], 16) });
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      i += m[0].length;
      // type character on identifiers (e.g. Name$) – ignore
      if (src[i] === "$" ) i++;
      const lower = m[0].toLowerCase();
      if (KEYWORD_OPS.has(lower)) out.push({ k: "op", v: lower });
      else out.push({ k: "id", v: m[0] });
      continue;
    }
    if (ch === "[") {
      const end = src.indexOf("]", i);
      out.push({ k: "id", v: src.slice(i + 1, end < 0 ? n : end) });
      i = end < 0 ? n : end + 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["<>", "<=", ">=", "&=", "+=", "<<", ">>"].includes(two)) {
      out.push({ k: "op", v: two });
      i += 2;
      continue;
    }
    if ("&+-*/\\^=<>(),.!{}:".includes(ch)) {
      out.push({ k: "op", v: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character '${ch}' in expression`);
  }
  out.push({ k: "eof" });
  return out;
}

class Parser {
  private p = 0;
  constructor(private toks: Tok[]) {}

  private peek(): Tok {
    return this.toks[this.p];
  }
  private isOp(v: string): boolean {
    const t = this.toks[this.p];
    return t.k === "op" && t.v === v;
  }
  private isId(v: string): boolean {
    const t = this.toks[this.p];
    return t.k === "id" && t.v.toLowerCase() === v;
  }
  private eat(v: string): void {
    if (!this.isOp(v)) throw new Error(`Expected '${v}' in expression`);
    this.p++;
  }

  parse(): Node {
    const n = this.expr();
    if (this.peek().k !== "eof") throw new Error("Unexpected text after the end of the expression");
    return n;
  }

  private expr(): Node {
    return this.xor();
  }
  private xor(): Node {
    let a = this.or();
    while (this.isOp("xor")) {
      this.p++;
      a = { t: "bin", op: "xor", a, b: this.or() };
    }
    return a;
  }
  private or(): Node {
    let a = this.and();
    while (this.isOp("or") || this.isOp("orelse")) {
      const op = (this.toks[this.p++] as { v: string }).v;
      a = { t: "bin", op, a, b: this.and() };
    }
    return a;
  }
  private and(): Node {
    let a = this.not();
    while (this.isOp("and") || this.isOp("andalso")) {
      const op = (this.toks[this.p++] as { v: string }).v;
      a = { t: "bin", op, a, b: this.not() };
    }
    return a;
  }
  private not(): Node {
    if (this.isOp("not")) {
      this.p++;
      return { t: "un", op: "not", a: this.not() };
    }
    return this.cmp();
  }
  private cmp(): Node {
    let a = this.concat();
    for (;;) {
      const t = this.peek();
      if (t.k === "op" && ["=", "<>", "<", ">", "<=", ">=", "is", "isnot", "like"].includes(t.v)) {
        this.p++;
        a = { t: "bin", op: t.v, a, b: this.concat() };
      } else return a;
    }
  }
  private concat(): Node {
    let a = this.shift();
    while (this.isOp("&")) {
      this.p++;
      a = { t: "bin", op: "&", a, b: this.shift() };
    }
    return a;
  }
  private shift(): Node {
    let a = this.add();
    while (this.isOp("<<") || this.isOp(">>")) {
      const op = (this.toks[this.p++] as { v: string }).v;
      a = { t: "bin", op, a, b: this.add() };
    }
    return a;
  }
  private add(): Node {
    let a = this.mod();
    while (this.isOp("+") || this.isOp("-")) {
      const op = (this.toks[this.p++] as { v: string }).v;
      a = { t: "bin", op, a, b: this.mod() };
    }
    return a;
  }
  private mod(): Node {
    let a = this.idiv();
    while (this.isOp("mod")) {
      this.p++;
      a = { t: "bin", op: "mod", a, b: this.idiv() };
    }
    return a;
  }
  private idiv(): Node {
    let a = this.mul();
    while (this.isOp("\\")) {
      this.p++;
      a = { t: "bin", op: "\\", a, b: this.mul() };
    }
    return a;
  }
  private mul(): Node {
    let a = this.unary();
    while (this.isOp("*") || this.isOp("/")) {
      const op = (this.toks[this.p++] as { v: string }).v;
      a = { t: "bin", op, a, b: this.unary() };
    }
    return a;
  }
  private unary(): Node {
    if (this.isOp("-")) {
      this.p++;
      return { t: "un", op: "-", a: this.unary() };
    }
    if (this.isOp("+")) {
      this.p++;
      return this.unary();
    }
    return this.pow();
  }
  private pow(): Node {
    let a = this.postfix();
    while (this.isOp("^")) {
      this.p++;
      // ^ binds tighter than unary minus on its right operand in VB: 2^-1 is allowed
      let b: Node;
      if (this.isOp("-")) {
        this.p++;
        b = { t: "un", op: "-", a: this.postfix() };
      } else b = this.postfix();
      a = { t: "bin", op: "^", a, b };
    }
    return a;
  }
  private postfix(): Node {
    let n = this.primary();
    for (;;) {
      if (this.isOp(".")) {
        this.p++;
        const t = this.peek();
        if (t.k !== "id" && !(t.k === "op" && KEYWORD_OPS.has(t.v))) throw new Error("Expected a member name after '.'");
        this.p++;
        n = { t: "mem", obj: n, name: (t as { v: string }).v };
      } else if (this.isOp("!")) {
        this.p++;
        const t = this.peek();
        if (t.k !== "id" && !(t.k === "op")) throw new Error("Expected a name after '!'");
        this.p++;
        n = { t: "bang", obj: n, name: String((t as { v: string }).v) };
      } else if (this.isOp("(")) {
        this.p++;
        const args: Node[] = [];
        if (!this.isOp(")")) {
          for (;;) {
            // allow empty (omitted) arguments
            if (this.isOp(",")) args.push({ t: "lit", v: undefined });
            else args.push(this.expr());
            if (this.isOp(",")) {
              this.p++;
              continue;
            }
            break;
          }
        }
        this.eat(")");
        n = { t: "call", fn: n, args };
      } else return n;
    }
  }
  private primary(): Node {
    const t = this.peek();
    if (t.k === "num" || t.k === "str" || t.k === "date") {
      this.p++;
      return { t: "lit", v: t.v };
    }
    if (t.k === "op" && t.v === "(") {
      this.p++;
      const e = this.expr();
      this.eat(")");
      return e;
    }
    if (t.k === "op" && t.v === "{") {
      // array literal {a, b}
      this.p++;
      const items: Node[] = [];
      while (!this.isOp("}")) {
        items.push(this.expr());
        if (this.isOp(",")) this.p++;
        else break;
      }
      this.eat("}");
      return { t: "call", fn: { t: "id", name: "__array" }, args: items };
    }
    if (t.k === "id") {
      this.p++;
      const lower = t.v.toLowerCase();
      if (lower === "true") return { t: "lit", v: true };
      if (lower === "false") return { t: "lit", v: false };
      if (lower === "nothing") return { t: "lit", v: null };
      if (lower === "new") {
        // New String() {..} / New Date(...) – treat "New X(args)" as a call to X
        return this.postfix();
      }
      if (lower === "typeof") {
        const a = this.concat();
        if (this.isOp("is")) this.p++;
        const ty = this.peek();
        this.p++;
        return { t: "call", fn: { t: "id", name: "__typeof" }, args: [a, { t: "lit", v: (ty as { v: string }).v }] };
      }
      if (lower === "ctype" || lower === "directcast" || lower === "trycast") {
        this.eat("(");
        const a = this.expr();
        this.eat(",");
        let ty = "";
        while (!this.isOp(")")) ty += String((this.toks[this.p++] as { v?: unknown }).v ?? "");
        this.eat(")");
        return { t: "call", fn: { t: "id", name: "__ctype" }, args: [a, { t: "lit", v: ty }] };
      }
      return { t: "id", name: t.v };
    }
    if (this.isId("me")) this.p++;
    throw new Error("Unexpected end of expression");
  }
}

const astCache = new Map<string, Node>();

/** Parses an expression body (without the leading "="). Cached. */
export function parseExpr(src: string): Node {
  let n = astCache.get(src);
  if (!n) {
    n = new Parser(lex(src)).parse();
    astCache.set(src, n);
  }
  return n;
}

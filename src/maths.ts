// Reads typed maths well enough to mark it, and turns it into a proper formula to show.
// "2x+1", "1 + 2x" and "2·x + 1" are the same; "(x-1)(x+1)" and "x²-1" are not, so "factorise" questions stay fair.

type Node =
  | { t: "num"; v: number; raw: string }
  | { t: "id"; n: string }
  | { t: "fn"; n: string; a: Node }
  | { t: "pow"; a: Node; b: Node }
  | { t: "post"; n: "%" | "!"; a: Node }
  | { t: "prod"; num: Node[]; den: Node[] }
  | { t: "sum"; parts: { s: "+" | "-" | "±"; a: Node }[] };
type Rel = { op: string; l: Node; r: Node };

const sup = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ", supTo = "0123456789+-n", sub = "₀₁₂₃₄₅₆₇₈₉₊₋", subTo = "0123456789+-";
const greek: Record<string, string> = { alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", omega: "ω", infinity: "∞", inf: "∞", infty: "∞" };
const fns = ["sqrt", "cbrt", "arcsin", "arccos", "arctan", "sin", "cos", "tan", "log", "ln", "exp", "abs"];
const fractions: Record<string, string> = { "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅕": "1/5", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8" };

/** The {…} group that starts at `i`, or the single character there. */
function group(s: string, i: number): [string, number] {
  while (s[i] === " ") i++;
  if (s[i] !== "{") {
    const cmd = /^\\[a-zA-Z]+/.exec(s.slice(i));
    return cmd ? [cmd[0], i + cmd[0].length] : [s[i] ?? "", i + 1];
  }
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return [s.slice(i + 1, j), j + 1];
  }
  return [s.slice(i + 1), s.length];
}

const words: Record<string, string> = { times: "*", cdot: "*", div: "/", le: "<=", leq: "<=", leqslant: "<=", ge: ">=", geq: ">=", geqslant: ">=", ne: "!=", neq: "!=", pm: "±", to: "->", rightarrow: "->", longrightarrow: "->", approx: "≈", degree: "°", circ: "°", left: "", right: "", quad: " ", qquad: " ", displaystyle: "", limits: "", ldots: "...", dots: "...", int: "∫", sum: "∑", partial: "∂", in: "∈" };

/** LaTeX to the plain way a person would type it. */
export function fromTex(s: string): string {
  let out = "";
  for (let i = 0; i < s.length;) {
    const m = /^\\([a-zA-Z]+)/.exec(s.slice(i));
    if (m) {
      i += m[0].length;
      const n = m[1];
      if (/^[dt]?frac$/.test(n)) { const [a, x] = group(s, i), [b, y] = group(s, x); out += `(${fromTex(a)})/(${fromTex(b)})`; i = y; }
      else if (n === "sqrt") {
        const r = /^\s*\[([^\]]*)\]/.exec(s.slice(i)); if (r) i += r[0].length;
        const [a, x] = group(s, i); out += r ? (r[1].trim() === "3" ? `cbrt(${fromTex(a)})` : `(${fromTex(a)})^(1/${fromTex(r[1])})`) : `sqrt(${fromTex(a)})`; i = x;
      } else if (/^(text|mathrm|mathbf|mathit|operatorname|vec|bar|hat|overline|boxed)$/.test(n)) { const [a, x] = group(s, i); out += fromTex(a); i = x; }
      else { out += words[n] ?? greek[n.toLowerCase()] ?? n; if (!(n in words) && !greek[n.toLowerCase()]) out += " "; }
      continue;
    }
    if (s[i] === "\\") { out += /[,;:! ]/.test(s[i + 1] ?? "") ? " " : s[i + 1] ?? ""; i += 2; continue; }
    if (s[i] === "^" || s[i] === "_") { const [a, x] = group(s, i + 1), v = fromTex(a); out += s[i] === "_" ? v : v === "°" ? "°" : /^\w$/.test(v) ? `^${v}` : `^(${v})`; i = x; continue; }
    if (s[i] === "{" || s[i] === "}") { i++; continue; }
    out += s[i++];
  }
  return out;
}

const inner = (s: string) => /^\s*(?:\$\$([\s\S]+)\$\$|\$([\s\S]+)\$|\\\(([\s\S]+)\\\)|\\\[([\s\S]+)\\\])\s*$/.exec(s)?.slice(1).find(Boolean) ?? s;

/** One way of writing every symbol, before reading or comparing. */
export function tidy(s: string): string {
  let t = inner(s);
  if (/\\[a-zA-Z(\[]|[\^_]\{/.test(t)) t = fromTex(t);
  t = t.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ]+/g, (m) => { const v = [...m].map((c) => supTo[sup.indexOf(c)]).join(""); return v.length > 1 ? `^(${v})` : `^${v}`; })
    .replace(/[₀₁₂₃₄₅₆₇₈₉₊₋]/g, (c) => subTo[sub.indexOf(c)])
    .replace(/(\d?)([½⅓⅔¼¾⅕⅛⅜⅝⅞])/g, (_, d: string, f: string) => (d ? `(${d}+${fractions[f]})` : `(${fractions[f]})`))
    .replace(/[−–‐‑]/g, "-").replace(/[×·⋅∙]/g, "*").replace(/÷/g, "/").replace(/≤|=</g, "<=").replace(/≥/g, ">=").replace(/≠/g, "!=").replace(/→|⟶|⇒/g, "->").replace(/\+\/?-/g, "±")
    .replace(/∛/g, "cbrt").replace(/√/g, "sqrt").replace(/\*\*/g, "^").replace(/(\d),(?=\d{3}(?!\d))/g, "$1").replace(/[µ]/g, "μ").replace(/\bdegrees?\b/gi, "°");
  return t.trim();
}

// ---------- Reading

function read(text: string): Rel | Node | null {
  const s = text.toLowerCase(), toks: string[] = [];
  for (let i = 0; i < s.length;) {
    if (/\s/.test(s[i])) { i++; continue; }
    const m = /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?|^(?:<=|>=|!=|->)|^[+\-*/^()=<>%!±≈,[\]{}|]/.exec(s.slice(i));
    if (m) { toks.push(m[0]); i += m[0].length; continue; }
    const w = /^\p{L}+/u.exec(s.slice(i))?.[0];
    if (w) {
      // Inside a run of letters, pick out known names first; what's left is one variable per letter.
      for (let j = 0; j < w.length;) {
        const rest = w.slice(j), k = [...fns, ...Object.keys(greek)].filter((x) => rest.startsWith(x)).sort((a, b) => b.length - a.length)[0];
        if (k) { toks.push(greek[k] ?? k); j += k.length; } else { const c = String.fromCodePoint(rest.codePointAt(0)!); toks.push(c); j += c.length; }
      }
      i += w.length; continue;
    }
    if ("°∞∂'".includes(s[i])) { toks.push(s[i++]); continue; }
    return null;
  }
  let p = 0;
  const starts = (x?: string) => !!x && (/^[\d.]/.test(x) || /^[\p{L}°∞∂'(]/u.test(x));
  const fail = (): never => { throw new Error("not maths"); };
  const base = (): Node => {
    const x = toks[p++] ?? fail();
    if (x === "(") { const a = sum(); if (toks[p++] !== ")") fail(); return a; }
    if (/^[\d.]/.test(x)) return { t: "num", v: Number(x), raw: x };
    if (fns.includes(x)) return { t: "fn", n: x, a: toks[p] === "-" ? unary() : power() };
    if (/^[\p{L}°∞∂']$/u.test(x)) return { t: "id", n: x };
    return fail();
  };
  const power = (): Node => {
    let a = base();
    while (toks[p] === "%" || toks[p] === "!") a = { t: "post", n: toks[p++] as "%" | "!", a };
    if (toks[p] === "^") { p++; a = { t: "pow", a, b: unary() }; }
    return a;
  };
  const unary = (): Node => (toks[p] === "-" ? (p++, { t: "sum", parts: [{ s: "-", a: unary() }] }) : toks[p] === "+" ? (p++, unary()) : power());
  const product = (): Node => {
    const num = [unary()], den: Node[] = [];
    for (;;) {
      if (toks[p] === "*") { p++; num.push(unary()); }
      else if (toks[p] === "/") { p++; den.push(unary()); }
      else if (starts(toks[p])) num.push(power());
      else break;
    }
    return num.length === 1 && !den.length ? num[0] : { t: "prod", num, den };
  };
  const sum = (): Node => {
    const parts: { s: "+" | "-" | "±"; a: Node }[] = [];
    let s0: "+" | "-" | "±" = "+";
    if (["+", "-", "±"].includes(toks[p])) s0 = toks[p++] as "+";
    parts.push({ s: s0, a: product() });
    while (["+", "-", "±"].includes(toks[p])) { const o = toks[p++] as "+"; parts.push({ s: o, a: product() }); }
    return parts.length === 1 && parts[0].s === "+" ? parts[0].a : { t: "sum", parts };
  };
  try {
    if (!toks.length) return null;
    const l = sum();
    if (["=", "<", ">", "<=", ">=", "!=", "≈", "->"].includes(toks[p])) { const op = toks[p++], r = sum(); return p === toks.length ? { op, l, r } : null; }
    return p === toks.length ? l : null;
  } catch { return null; }
}
const isRel = (x: Rel | Node): x is Rel => "op" in x;

// ---------- Comparing

/** The same text for the same expression, whatever order its parts were typed in. */
function same(n: Node): string {
  switch (n.t) {
    case "num": return String(n.v);
    case "id": return n.n;
    case "fn": return `${n.n}(${same(n.a)})`;
    case "pow": return `(${same(n.a)})^(${same(n.b)})`;
    case "post": return `(${same(n.a)})${n.n}`;
    case "prod": {
      const num: string[] = [], den: string[] = [];
      let minus = false;
      const add = (x: Node, up: boolean) => {
        if (x.t === "sum" && x.parts.length === 1 && x.parts[0].s === "-") { minus = !minus; return add(x.parts[0].a, up); }
        if (x.t === "prod") { x.num.forEach((y) => add(y, up)); x.den.forEach((y) => add(y, !up)); } else (up ? num : den).push(same(x));
      };
      n.num.forEach((x) => add(x, true));
      n.den.forEach((x) => add(x, false));
      const ones = num.filter((x) => x !== "1");
      const body = `[${(ones.length ? ones : ["1"]).sort().join("*")}${den.length ? `/${den.sort().join("*")}` : ""}]`;
      return minus ? `{-${body}}` : body;
    }
    case "sum": {
      const parts: string[] = [];
      const add = (x: Node, sign: string) => {
        if (x.t === "sum") return x.parts.forEach((y) => add(y.a, y.s === "±" ? "±" : y.s === sign ? "+" : "-"));
        const c = same(x), neg = /^\{-(\[.*\])\}$/.exec(c);
        parts.push(neg ? (sign === "-" ? "+" : "-") + neg[1] : sign + c);
      };
      n.parts.forEach((x) => add(x.a, x.s));
      return parts.length === 1 && parts[0][0] === "+" ? parts[0].slice(1) : `{${parts.sort().join("")}}`;
    }
  }
}

function value(n: Node): number {
  switch (n.t) {
    case "num": return n.v;
    case "id": return n.n === "π" ? Math.PI : NaN;
    case "fn": { const a = value(n.a); return n.n === "sqrt" ? Math.sqrt(a) : n.n === "cbrt" ? Math.cbrt(a) : NaN; }
    case "pow": return value(n.a) ** value(n.b);
    case "post": return n.n === "%" ? value(n.a) / 100 : NaN;
    case "prod": return n.num.reduce((x, y) => x * value(y), 1) / n.den.reduce((x, y) => x * value(y), 1);
    case "sum": return n.parts.some((x) => x.s === "±") ? NaN : n.parts.reduce((x, y) => x + (y.s === "-" ? -1 : 1) * value(y.a), 0);
  }
}

/** A finished value like 0.5, 1/2, -3, 2π or 3×10⁸. "3*4" is a sum still to be done, so it doesn't count as 12. */
function finished(n: Node): boolean {
  if (n.t === "sum") return n.parts.length === 1 && finished(n.parts[0].a);
  if (n.t === "pow") return n.a.t === "num" && n.a.v === 10;
  if (n.t === "prod") {
    const nums = (l: Node[]) => l.filter((x) => x.t === "num" || x.t === "sum").length;
    return nums(n.num) <= 1 && nums(n.den) <= 1 && [...n.num, ...n.den].every(finished);
  }
  return n.t === "num" || n.t === "id" || n.t === "post" || (n.t === "fn" && n.a.t === "num");
}

function equal(typed: Node, want: Node): boolean {
  if (same(typed) === same(want)) return true;
  const a = value(typed), b = value(want);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !finished(typed)) return false;
  if (Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))) return true;
  // 0.333 is fine for 1/3, and 1.41 for √2, but a decimal answer has to be given in full.
  const raw = typed.t === "num" ? typed.raw : typed.t === "sum" && typed.parts[0].a.t === "num" ? typed.parts[0].a.raw : "", d = raw.split(".")[1]?.length ?? 0;
  const exact = want.t === "num" || (want.t === "sum" && want.parts[0].a.t === "num");
  return !exact && d >= 2 && raw.replace(/^0*\.?0*/, "").replace(".", "").length >= 3 && Math.abs(a - b) <= 0.5 * 10 ** -d + 1e-12;
}

const flip: Record<string, string> = { "<": ">", ">": "<", "<=": ">=", ">=": "<=", "=": "=", "!=": "!=", "≈": "≈" };
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/** Compares two pieces of maths, chemistry or code. */
export function mathsRight(typed: string, want: string): boolean {
  const a = tidy(typed), b = tidy(want);
  if (squash(a) === squash(b)) return true;
  // In a chemical formula the order matters: H2O isn't HO2.
  if (/[A-Z][a-z]?[₀-₉\d]/.test(inner(want)) && !/[=^²³]/.test(inner(want))) return false;
  const x = read(a), y = read(b);
  if (!x || !y) return false;
  if (isRel(x) && isRel(y)) return (x.op === y.op && equal(x.l, y.l) && equal(x.r, y.r)) || (flip[x.op] === y.op && equal(x.l, y.r) && equal(x.r, y.l));
  // "3" is enough for "x = 3", and the other way round.
  const one = (r: Rel) => (r.op !== "=" ? null : r.l.t === "id" ? r.r : r.r.t === "id" ? r.l : null);
  if (isRel(y)) { const v = one(y); return !!v && !isRel(x) && equal(x, v); }
  if (isRel(x)) { const v = one(x); return !!v && equal(v, y); }
  return equal(x, y);
}

/** Does an answer hold symbols that spelling rules would ignore? */
export const isMaths = (s: string) => /[\d+*/^=<>%#&|~@\\√∛]|[\p{S}\p{No}]/u.test(s) || /(^|[\s(])[-−]\s*[\p{L}\d]/u.test(s);

// ---------- Showing

const texName: Record<string, string> = { "°": "^{\\circ}", "∞": "\\infty", "∂": "\\partial", "'": "'", ...Object.fromEntries(Object.entries(greek).filter(([k]) => !k.startsWith("inf")).map(([k, v]) => [v, `\\${k} `])) };
function tex(n: Node, tight = false): string {
  const wrap = (x: Node) => (x.t === "sum" ? `\\left(${tex(x)}\\right)` : tex(x, true));
  switch (n.t) {
    case "num": { const [m, e] = n.raw.split("e"); return e ? `${m}\\times10^{${Number(e)}}` : m; }
    case "id": return texName[n.n] ?? n.n;
    case "fn": return n.n === "sqrt" ? `\\sqrt{${tex(n.a)}}` : n.n === "cbrt" ? `\\sqrt[3]{${tex(n.a)}}` : n.n === "abs" ? `\\left|${tex(n.a)}\\right|` : `\\${n.n}${n.a.t === "sum" || n.a.t === "prod" ? `\\left(${tex(n.a)}\\right)` : `{${tex(n.a)}}`}`;
    case "pow": return `${n.a.t === "num" || n.a.t === "id" ? tex(n.a) : `\\left(${tex(n.a)}\\right)`}^{${tex(n.b)}}`;
    case "post": return `${wrap(n.a)}${n.n === "%" ? "\\%" : "!"}`;
    case "prod": {
      const line = (l: Node[]) => l.map((x, i) => (i && /^[\d.]/.test(tex(x, true)) && /[\d}]$/.test(tex(l[i - 1], true)) ? "\\times " : "") + (l.length === 1 ? tex(x) : wrap(x))).join("");
      return n.den.length ? `\\frac{${line(n.num)}}{${line(n.den)}}` : tight ? line(n.num) : line(n.num);
    }
    case "sum": return n.parts.map((x, i) => (i || x.s !== "+" ? (x.s === "±" ? "\\pm " : x.s) : "") + (x.a.t === "sum" ? `\\left(${tex(x.a)}\\right)` : tex(x.a))).join("");
  }
}
const texOp: Record<string, string> = { "<=": "\\le ", ">=": "\\ge ", "!=": "\\ne ", "≈": "\\approx ", "->": "\\to " };

/** Typed maths as LaTeX, for the preview. Null when it isn't maths yet. */
export function toTex(typed: string): string | null {
  if (/[A-Z][a-z]?[₀-₉\d]/.test(typed)) return null;
  const t = tidy(typed), x = t && isMaths(t) ? read(t) : null;
  return !x ? null : isRel(x) ? `${tex(x.l)}${texOp[x.op] ?? x.op}${tex(x.r)}` : tex(x);
}

export type Piece = { text: string } | { tex: string; big: boolean };
/** Splits text into words and formulas. "$5 and $10" stays as money. */
export function pieces(s: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of s.matchAll(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\\w$])\$(?=[^\s$])((?:\\.|[^$\\\n])*?[^\s$\\]|[^\s$\\])\$(?![\w$])/g)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ tex: (m[1] ?? m[2] ?? m[3] ?? m[4]).trim(), big: m[1] !== undefined || m[2] !== undefined });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** For Word and text files, which can't show LaTeX. */
export const readable = (s: string) => pieces(s).map((p) => ("text" in p ? p.text : fromTex(p.tex).replace(/\((\w+|[^\s()+\-*/]+)\)(?=\/|$|[\s,.;)])/g, "$1").replace(/\^\((-?\d+)\)|\^(\d)/g, (_, a, b) => [...String(a ?? b)].map((c) => sup[supTo.indexOf(c)]).join("")).replace(/([α-ω]) (?=\w)/g, "$1").replace(/sqrt/g, "√").replace(/\*/g, "·"))).join("");

/** Pages whose text likely lost its formulas on the way out of a PDF. */
export const looksMaths = (t: string) => !t.includes("$") && ((t.match(/[∫∑∏√∂∇≤≥≠≈±∞∈∀∃⇒⊂∪∩]/g) ?? []).length >= 1 || (t.match(/[=]/g) ?? []).length >= 4 || /[\uE000-\uF8FF]/.test(t));

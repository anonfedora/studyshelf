import type Katex from "katex";
import { For, Show, createSignal } from "solid-js";
import { base } from "./api";
import { pieces, toTex } from "./maths";
import { Dialog } from "./ui";

const [katex, setKatex] = createSignal<typeof Katex | null>(null);
let asked = false;
/** The formula drawer loads the first time a formula is on screen, and works offline. */
function load() {
  if (asked) return;
  asked = true;
  void Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([k]) => setKatex(() => k.default), () => { asked = false; });
}

function Formula(p: { tex: string; big?: boolean }) {
  load();
  // KaTeX escapes everything it's given; links and raw HTML stay off.
  const html = () => { try { return katex()?.renderToString(p.tex, { displayMode: p.big, throwOnError: true, trust: false, strict: "ignore", maxExpand: 300, maxSize: 20 }); } catch { return undefined; } };
  return <Show when={html()} fallback={<span>{p.tex}</span>}>{(h) => <span class={p.big ? "bigmaths" : "maths"} innerHTML={h()} />}</Show>;
}

/** Text that may hold formulas between $ signs. */
export const Rich = (p: { text: string }) => {
  // A formula on its own line already has space around it.
  const parts = () => pieces(p.text).map((x, i, l) => { const a = l[i - 1], b = l[i + 1]; return "text" in x ? { text: x.text.replace(a && "tex" in a && a.big ? /^\n/ : /(?!)/, "").replace(b && "tex" in b && b.big ? /\n$/ : /(?!)/, "") } : x; });
  return <Show when={parts().some((x) => "tex" in x)} fallback={p.text}><For each={parts()}>{(x) => ("tex" in x ? <Formula tex={x.tex} big={x.big} /> : x.text)}</For></Show>;
};

/** An answer as a person would write it by hand: x^2 becomes x². */
export const Answer = (p: { text: string }) => {
  const t = () => (p.text.includes("$") ? null : toTex(p.text));
  return <Show when={t()} fallback={<Rich text={p.text} />}>{(x) => <Formula tex={x()} />}</Show>;
};

/** Shown under a box while someone writes a formula in it. */
export const Preview = (p: { text: string }) => <Show when={pieces(p.text).some((x) => "tex" in x)}><div class="preview" aria-label="Preview"><Rich text={p.text} /></div></Show>;

export function Picture(p: { name: string; alt?: string; small?: boolean }) {
  const [big, setBig] = createSignal(false);
  const src = () => `${base()}/photo/${p.name}`;
  return (
    <>
      <button type="button" class="picture" classList={{ small: p.small }} aria-label="See the picture larger" onClick={(e) => { e.stopPropagation(); setBig(true); }}><img src={src()} alt={p.alt ?? "Picture for this question"} /></button>
      <Show when={big()}><Dialog title="Picture" close={() => setBig(false)}><img src={src()} alt={p.alt ?? "Picture for this question"} style={{ width: "100%" }} /></Dialog></Show>
    </>
  );
}

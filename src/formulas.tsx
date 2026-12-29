import { Show, createSignal, onCleanup } from "solid-js";
import { type Doc, call, learner, many, say, settings } from "./api";
import { AiSettings } from "./ask";
import { looksMaths } from "./maths";
import { keepPhoto, pdfPages } from "./reader";
import { doubts, photoPrompt } from "./study";

/** PDF text scrambles formulas. This reads those pages as pictures instead, with the AI. */
export function FormulaPages(p: { doc: number; pages: string[]; from?: number; to?: number; here?: number; changed: (pages: string[]) => void }) {
  const [step, setStep] = createSignal("");
  const [setup, setSetup] = createSignal(false);
  const [hide, setHide] = createSignal(false);
  let stop: AbortController | undefined;
  onCleanup(() => stop?.abort());
  const found = () => p.pages.map((t, i) => ({ t, n: i + 1 })).filter((x) => x.n >= (p.from ?? 1) && x.n <= (p.to ?? p.pages.length) && looksMaths(x.t)).map((x) => x.n).slice(0, 30);
  const read = async (list: number[]) => {
    stop = new AbortController();
    const pages = [...p.pages], unsure: string[] = [];
    let done = 0;
    try {
      await pdfPages(p.doc, list, async (c, n) => {
        setStep(`Reading page ${n} (${done + 1} of ${list.length})`);
        const r = doubts(await call<string>("ai_ask", { prompt: photoPrompt, photos: [await keepPhoto(c)] }));
        if (stop!.signal.aborted) throw new DOMException("Stopped", "AbortError");
        c.width = c.height = 0;
        if (r.text) pages[n - 1] = r.text;
        unsure.push(...r.words);
        // Saved after every page, so stopping halfway keeps what's been read and paid for.
        const d = await call<Doc>("doc_open", { learner: learner(), id: p.doc });
        await call("doc_save", { learner: learner(), doc: { ...d, text: pages.join("\f") } });
        done++;
        p.changed([...pages]);
      }, stop.signal);
      say(`${many(done, "page")} read. Check the formulas against the PDF.${unsure.length ? ` Hard to read: ${unsure.slice(0, 6).join(", ")}.` : ""}`);
    } catch (err) {
      if ((err as Error).name !== "AbortError") say(err instanceof Error ? err.message : String(err), true);
    }
    setStep("");
  };
  const names = () => { const f = found(); return f.length > 6 ? `${f.length} pages` : f.length === 1 ? `Page ${f[0]}` : `Pages ${f.slice(0, -1).join(", ")} and ${f[f.length - 1]}`; };
  return (
    <>
    <Show when={step()} fallback={
      <Show when={found().length && !hide()} fallback={<Show when={p.here && settings().aiReady}><div class="noprint"><button class="link" style={{ padding: 0, height: "30px" }} onClick={() => void read([p.here!])}>Read this page again with AI</button></div></Show>}>
        <div class="offer noprint"><p class="grow">{names()} may hold formulas. PDF text often scrambles them.</p>
          <Show when={settings().aiReady} fallback={<button onClick={() => setSetup(true)}>Set up AI to read them</button>}><button onClick={() => void read(found())}>Read {found().length === 1 ? "it" : `${found().length} pages`} with AI</button></Show><button class="ghost" onClick={() => setHide(true)}>Not now</button></div>
      </Show>}>
      <div class="offer noprint" role="status"><p class="grow">{step()}</p><button onClick={() => stop?.abort()}>Stop</button></div>
    </Show>
    <Show when={setup()}><AiSettings close={() => setSetup(false)} /></Show>
    </>
  );
}

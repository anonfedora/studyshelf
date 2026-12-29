import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { type Doc, type DocRow, attempt, call, go, learner, many, say } from "./api";
import { AiButton, Ask } from "./ask";
import { closeReader, readFile } from "./reader";
import { FormulaPages } from "./formulas";
import { PictureField } from "./picture";
import { Picture, Preview, Rich } from "./rich";
import { type Item, type Kind, type Wanted, LIMIT, kindName, makePrompt, readItems } from "./study";
import { Chips, Dialog, arts } from "./ui";

type Source = { title: string; doc: number | null; pages: string[]; file?: string | null };
// Kept while the app is open, so questions you haven't saved survive a look at another screen.
const [src, setSrc] = createSignal<Source | null>(null);
const [items, setItems] = createSignal<Item[]>([]);
const [want, setWant] = createSignal<Wanted>({ mcq: 6, tf: 4, gap: 4, card: 10 });
const [level, setLevel] = createSignal<"Easy" | "Medium" | "Hard">("Medium");
const [range, setRange] = createSignal<[number, number]>([1, 1]);
const [name, setName] = createSignal("");
const hints: Record<Kind, string> = { mcq: "Four answers, one right", tf: "With the reason", gap: "Type the missing word", card: "Question on one side, answer on the other" };

const load = (s: Source) => { setSrc(s); setRange([1, Math.min(s.pages.length, 10)]); setItems([]); setName(s.title); };

export function Make(p: { doc?: number; text?: string; title?: string; want?: "cards" | "quiz" }) {
  const [docs, { refetch }] = createResource(() => call<{ docs: DocRow[] }>("notebook", { learner: learner() }));
  const [step, setStep] = createSignal("");
  const [show, setShow] = createSignal<"All" | Kind>("All");
  const [edit, setEdit] = createSignal<number | null>(null);
  let file!: HTMLInputElement, stop: AbortController | undefined;
  onCleanup(() => { stop?.abort(); closeReader(); });
  const openDoc = async (id: number) => { const d = await attempt<Doc>("doc_open", { learner: learner(), id }); if (d) load({ title: d.title, doc: id, pages: d.text.split("\f"), file: d.file }); };
  if (p.want) setWant(p.want === "cards" ? { mcq: 0, tf: 0, gap: 0, card: 12 } : { mcq: 6, tf: 4, gap: 4, card: 0 });
  if (p.doc && src()?.doc !== p.doc) void openDoc(p.doc);
  else if (p.text !== undefined) load({ title: p.title ?? "Notes", doc: null, pages: [p.text] });
  const upload = async (f: File) => {
    stop = new AbortController();
    setStep("Opening…");
    try {
      const r = await readFile(f, setStep, stop.signal);
      const id = await call<number>("doc_save", { learner: learner(), doc: { id: null, kind: "file", title: r.title, source: r.source, text: r.pages.join("\f"), summary: "", photos: [], lessonId: null, file: r.file } satisfies Doc });
      load({ title: r.title, doc: id, pages: r.pages, file: r.file });
      void refetch();
    } catch (err) { if ((err as Error).name !== "AbortError") say(err instanceof Error ? err.message : String(err), true); }
    setStep("");
    closeReader();
  };
  const total = () => Object.values(want()).reduce((a, b) => a + b, 0);
  const chosen = () => src()!.pages.map((text, i) => ({ n: i + 1, text })).slice(range()[0] - 1, range()[1]).filter((x) => x.text.trim());
  const prompt = () => {
    const c = chosen(), n = c.reduce((a, x) => a + x.text.length, 0);
    if (n < 40) throw new Error("There's too little text on those pages to make questions from.");
    if (n > LIMIT) throw new Error("That's too many pages at once. Choose about 30 or fewer.");
    return makePrompt(c, want(), level());
  };
  const done = (reply: string) => {
    const r = readItems(reply, chosen().map((x) => x.n));
    setItems([...items(), ...r.items.filter((x) => !items().some((y) => word(y) === word(x) && y.kind === x.kind))]);
    say(`${many(r.items.length, "item")} made.${r.dropped ? ` ${r.dropped} left out because they weren't usable.` : ""} Check them before you save.`);
  };
  const word = (i: Item) => (i.kind === "card" ? i.front : i.prompt);
  const answer = (i: Item) => (i.kind === "card" ? i.back : i.kind === "mcq" ? `${i.options[i.answer]}. Others: ${i.options.filter((_, x) => x !== i.answer).join(", ")}` : i.kind === "tf" ? `${i.options[i.answer]}. ${i.why}` : i.options.join(" or "));
  const save = async () => {
    const id = await attempt<number>("deck_save", {
      id: null, title: name(), cover: `art:${arts[(src()?.doc ?? name().length) % arts.length]}`, doc: src()?.doc ?? null,
      questions: items().filter((i) => i.kind !== "card"), cards: items().filter((i) => i.kind === "card"),
    });
    if (id === undefined) return;
    setItems([]);
    say(`${name()} is ready to practise.`);
    go({ at: "practice" });
  };
  const bound = (v: string, i: 0 | 1) => { const r = [...range()] as [number, number]; r[i] = Math.max(1, Math.min(src()!.pages.length, Number(v) || 1)); if (r[0] > r[1]) r[1 - i] = r[i]; setRange(r); };
  return (
    <main class="screen" onDrop={(e) => { const f = e.dataTransfer?.files[0]; if (f && !step()) void upload(f); }}>
      <header class="row"><h1 class="grow">Make flashcards and quizzes</h1><AiButton /></header>
      <input ref={file} type="file" hidden accept=".pdf,.docx,.txt,.md,.markdown" onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void upload(f); }} />
      <div class="two" style={{ gap: "24px" }}>
        <section class="card col" style={{ flex: "1 1 380px", gap: "14px" }} aria-label="What to make">
          <Show when={!step()} fallback={<div class="row" role="status"><strong class="grow">{step()}</strong><button onClick={() => stop?.abort()}>Stop</button></div>}>
            <div class="row"><select class="grow" aria-label="Make from" value={src()?.doc ?? ""} onChange={(e) => { const id = Number(e.currentTarget.value); if (id) void openDoc(id); }}><option value="">{src() && !src()!.doc ? src()!.title : "Choose a note"}</option><For each={docs()?.docs}>{(d) => <option value={d.id} selected={d.id === src()?.doc}>{d.title}</option>}</For></select><button onClick={() => file.click()}>Upload PDF</button></div>
          </Show>
          <Show when={(src()?.pages.length ?? 0) > 1}><div class="row"><span class="grow">Use pages <span class="soft">(of {src()!.pages.length})</span></span><input aria-label="First page" style={{ width: "68px" }} inputmode="numeric" value={range()[0]} onChange={(e) => bound(e.currentTarget.value, 0)} />to<input aria-label="Last page" style={{ width: "68px" }} inputmode="numeric" value={range()[1]} onChange={(e) => bound(e.currentTarget.value, 1)} /></div></Show>
          <Show when={src()?.file && src()?.doc}><FormulaPages doc={src()!.doc!} pages={src()!.pages} from={range()[0]} to={range()[1]} changed={(pages) => setSrc({ ...src()!, pages })} /></Show>
          <div><For each={Object.keys(kindName) as Kind[]}>{(k) => (
            <div class="line" style={{ "min-height": "62px", gap: "8px" }}><span class="grow"><strong>{kindName[k]}</strong><br /><span class="soft small">{hints[k]}</span></span>
              <button class="square" aria-label={`Fewer: ${kindName[k]}`} onClick={() => setWant({ ...want(), [k]: Math.max(0, want()[k] - 1) })}>−</button><output style={{ width: "28px", "text-align": "center", "font-weight": 600 }}>{want()[k]}</output><button class="square" aria-label={`More: ${kindName[k]}`} onClick={() => setWant({ ...want(), [k]: Math.min(30, want()[k] + 1) })}>+</button></div>)}
          </For></div>
          <div class="row wrap" style={{ gap: "6px" }}><span class="grow">Level</span><Chips items={["Easy", "Medium", "Hard"] as const} value={level()} pick={setLevel} /></div>
          <Ask label={`Make ${many(total(), "item")}`} disabled={!src() || !total() || !!step()} prompt={prompt} done={done} />
        </section>
        <section class="col" style={{ flex: "1.7 1 560px", gap: "12px" }} aria-label="Check the questions">
          <Show when={items().length} fallback={<div class="empty"><h2>Your questions show up here</h2><p>Choose a note or PDF, then how many of each kind. You check every one before it's saved, because AI can get facts wrong.</p><div class="row"><button onClick={() => go({ at: "practice", write: true })}>Write my own instead</button></div></div>}>
            <h2>Check before you save</h2>
            <div class="row wrap" style={{ gap: "6px" }}><Chips items={["All", "mcq", "tf", "gap", "card"] as const} value={show()} pick={setShow} label={(k) => (k === "All" ? "All" : kindName[k])} /></div>
            <div class="col" style={{ gap: "10px" }}><For each={items()}>{(q, i) => (
              <Show when={show() === "All" || show() === q.kind}><div class="qitem"><div class="grow"><small>{kindName[q.kind]}</small><strong class="text"><Rich text={word(q) || "Picture"} /></strong><Show when={q.kind !== "card" && q.code}><pre class="text" style={{ "font-size": "14px" }}>{(q as { code: string }).code}</pre></Show><p class="text"><Rich text={answer(q)} /></p></div><Show when={q.picture}>{(n) => <Picture name={n()} small />}</Show>
                <div class="col" style={{ "align-items": "flex-end" }}><span class="soft small">{q.page ? `Page ${q.page}` : ""}</span><div class="row" style={{ gap: 0 }}><button class="ghost" aria-label={`Edit: ${word(q)}`} onClick={() => setEdit(i())}>Edit</button><button class="link" aria-label={`Remove: ${word(q)}`} onClick={() => setItems(items().filter((_, x) => x !== i()))}>Remove</button></div></div></div></Show>)}
            </For></div>
            <div class="row savebar"><input aria-label="Name" value={name()} onInput={(e) => setName(e.currentTarget.value)} /><button class="main" disabled={!name().trim()} onClick={save}>Save {many(items().length, "item")}</button></div>
          </Show>
        </section>
      </div>
      <Show when={edit() !== null}><EditItem item={items()[edit()!]} doc={src()?.file ? src()!.doc : null} close={() => setEdit(null)} save={(x) => { setItems(items().map((y, i) => (i === edit() ? x : y))); setEdit(null); }} /></Show>
    </main>
  );
}

function EditItem(p: { item: Item; doc: number | null; close: () => void; save: (i: Item) => void }) {
  const [x, setX] = createSignal<Item>(structuredClone(p.item));
  const q = () => x() as Exclude<Item, { kind: "card" }>;
  const ok = () => { const i = x(); return i.kind === "card" ? !!i.front.trim() && !!i.back.trim() : !!i.prompt.trim() && i.options.every((o) => o.trim()) && i.options.length > 0 && (i.kind !== "gap" || i.prompt.includes("___")); };
  return (
    <Dialog title={`Edit: ${kindName[p.item.kind].toLowerCase()}`} close={p.close}>
      <form class="col" style={{ gap: "14px" }} onSubmit={(e) => { e.preventDefault(); if (ok()) p.save(x()); }}>
        <Show when={x().kind !== "card"} fallback={<><label class="f">Front<textarea rows={2} value={(x() as { front: string }).front} onInput={(e) => setX({ ...x(), front: e.currentTarget.value } as Item)} /></label><label class="f">Back<textarea rows={3} value={(x() as { back: string }).back} onInput={(e) => setX({ ...x(), back: e.currentTarget.value } as Item)} /></label></>}>
          <label class="f">{x().kind === "gap" ? "Sentence, with ___ for the gap" : "Question"}<textarea rows={2} value={q().prompt} onInput={(e) => setX({ ...q(), prompt: e.currentTarget.value })} /></label>
          <Show when={x().kind === "gap"} fallback={<For each={q().options.map((_, i) => i)}>{(i) => <div class="row"><input type="radio" name="edit-right" aria-label={`Answer ${i + 1} is right`} checked={q().answer === i} onChange={() => setX({ ...q(), answer: i })} /><input aria-label={`Answer ${i + 1}`} readOnly={x().kind === "tf"} value={q().options[i]} onInput={(e) => { q().options[i] = e.currentTarget.value; setX({ ...q() }); }} /></div>}</For>}>
            <label class="f">Missing word (split other accepted words with /)<input value={q().options.join(" / ")} onChange={(e) => setX({ ...q(), options: e.currentTarget.value.split("/").map((o) => o.trim()).filter(Boolean) })} /></label>
          </Show>
          <label class="f">Why<input value={q().why} onInput={(e) => setX({ ...q(), why: e.currentTarget.value })} /></label>
        </Show>
        <Preview text={x().kind === "card" ? `${(x() as { front: string }).front}\n${(x() as { back: string }).back}` : `${q().prompt}\n${x().kind === "gap" ? "" : q().options.join("   ")}\n${q().why}`} />
        <PictureField value={{ picture: x().picture ?? null, pictureAfter: x().pictureAfter ?? null }} set={(v) => setX({ ...x(), ...v } as Item)} from={p.doc && x().page ? { doc: p.doc, page: x().page! } : null} />
        <button class="main" disabled={!ok()}>Save</button>
      </form>
    </Dialog>
  );
}

import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { type Doc, type DocRow, attempt, call, go, learner, many, say } from "./api";
import { AiButton, Ask } from "./ask";
import { closeReader, readFile } from "./reader";
import { FormulaPages } from "./formulas";
import { PictureField } from "./picture";
import { Picture, Preview, Rich } from "./rich";
import { type Item, type Kind, type Unit, type Wanted, LIMIT, kindName, makePrompt, readItems, readTopic, topicPrompt } from "./study";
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
  const [topicMaker, setTopicMaker] = createSignal(false);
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
    } catch (err) { if ((err as Error).name !== "AbortError") { console.error(err); say(err instanceof Error ? err.message : String(err), true); } }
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
      <header class="row"><h1 class="grow">Make flashcards and quizzes</h1><button onClick={() => setTopicMaker(true)}>Make a topic of skills</button><AiButton /><button class="ghost" onClick={() => go({ at: "practice" })}>Close</button></header>
      <Show when={topicMaker()}><TopicMaker close={() => setTopicMaker(false)} /></Show>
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

function TopicMaker(p: { close: () => void }) {
  const [docs] = createResource(() => call<{ docs: DocRow[] }>("notebook", { learner: learner() }));
  const [mode, setMode] = createSignal<"Type a topic" | "From a note">("Type a topic");
  const [doc, setDoc] = createSignal<number | null>(null);
  const [docPages, setDocPages] = createSignal<{ n: number; text: string }[]>([]);
  const [topic, setTopic] = createSignal("");
  const [level, setLevel] = createSignal<"Easy" | "Medium" | "Hard">("Medium");
  const [result, setResult] = createSignal<{ topic: string; units: Unit[]; grounded: boolean } | null>(null);
  const grounded = () => mode() === "From a note";
  const ready = () => (grounded() ? docPages().length > 0 : !!topic().trim());
  const pickDoc = async (id: number) => {
    setDoc(id); setDocPages([]);
    const d = await attempt<Doc>("doc_open", { learner: learner(), id });
    if (!d) return;
    // Whole pages, kept in order up to the limit, so nothing is cut off mid-page and the
    // AI still sees pages from later on, not only the very start of a long document.
    const pages = d.text.split("\f").map((text, i) => ({ n: i + 1, text })).filter((pg) => pg.text.trim());
    const kept: { n: number; text: string }[] = [];
    let used = 0;
    for (const pg of pages) {
      if (used + pg.text.length > LIMIT && kept.length) break;
      kept.push(pg); used += pg.text.length;
    }
    setDocPages(kept);
  };
  // Ask calls this synchronously, so the note's pages have to already be loaded by the time it's pressed.
  const prompt = () => (grounded() ? topicPrompt(docPages(), true, level()) : topicPrompt(topic(), false, level()));
  const done = (reply: string) => {
    const t = readTopic(reply);
    setResult({ topic: t.title, units: t.units, grounded: grounded() });
  };
  return (
    <Dialog title="Make a topic of skills" close={p.close} wide>
      <Show when={!result()} fallback={<TopicReview {...result()!} close={p.close} />}>
        <div class="col" style={{ gap: "14px" }}>
          <p class="soft small">Breaks what you give it into units and skills, with its own practice for each one that keeps going until you've got it.</p>
          <div class="row" style={{ gap: "8px" }}><Chips items={["Type a topic", "From a note"] as const} value={mode()} pick={setMode} /></div>
          <Show when={mode() === "Type a topic"} fallback={
            <label class="f">Note or PDF<select value={doc() ?? ""} onChange={(e) => { const id = Number(e.currentTarget.value); if (id) void pickDoc(id); else { setDoc(null); setDocPages([]); } }}><option value="">Choose one</option><For each={docs()?.docs}>{(d) => <option value={d.id}>{d.title}</option>}</For></select></label>
          }>
            <label class="f">What do you want to learn?<input value={topic()} placeholder="Quadratic equations" onInput={(e) => setTopic(e.currentTarget.value)} /></label>
            <p class="soft small">Written from the AI's own knowledge, since there's no material of yours to check it against. Look it over carefully before saving.</p>
          </Show>
          <div class="row wrap" style={{ gap: "6px" }}><span class="grow">Level</span><Chips items={["Easy", "Medium", "Hard"] as const} value={level()} pick={setLevel} /></div>
          <Ask label="Break it into skills" disabled={!ready()} prompt={prompt} done={done} />
        </div>
      </Show>
    </Dialog>
  );
}

function TopicReview(p: { topic: string; units: Unit[]; grounded: boolean; close: () => void }) {
  const [title, setTitle] = createSignal(p.topic);
  const [units, setUnits] = createSignal(p.units);
  const removeSkill = (ui: number, si: number) => setUnits(units().map((u, i) => (i === ui ? { ...u, skills: u.skills.filter((_, j) => j !== si) } : u)).filter((u) => u.skills.length));
  const removeUnit = (ui: number) => setUnits(units().filter((_, i) => i !== ui));
  const totalSkills = () => units().reduce((a, u) => a + u.skills.length, 0);
  const create = async () => {
    const id = await attempt<number>("topic_save", { title: title(), cover: `art:${arts[title().length % arts.length]}`, doc: null, units: units() });
    if (id === undefined) return;
    say(`${title()} is ready to practise.`);
    p.close();
    go({ at: "practice" });
  };
  return (
    <div class="col" style={{ gap: "14px" }}>
      <label class="f">Name<input value={title()} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
      <Show when={!p.grounded}><p class="soft small">Not checked against your own material — made from the AI's general knowledge.</p></Show>
      <p class="soft">{many(units().length, "unit")}, {many(totalSkills(), "skill")}. Here's the outline — remove anything that doesn't belong before saving.</p>
      <div class="col" style={{ gap: "10px", "max-height": "360px", "overflow-y": "auto" }}>
        <For each={units()}>{(u, ui) => (
          <div class="card">
            <div class="row"><strong class="grow">{u.title}</strong><button class="link" onClick={() => removeUnit(ui())}>Remove unit</button></div>
            <For each={u.skills}>{(sk, si) => (
              <div class="row" style={{ padding: "4px 0" }}><span class="grow">{sk.title} <span class="soft small">({many(sk.items.length, "exercise")})</span></span><button class="link" aria-label={`Remove ${sk.title}`} onClick={() => removeSkill(ui(), si())}>Remove</button></div>
            )}</For>
          </div>
        )}</For>
      </div>
      <div class="row"><span class="grow" /><button onClick={p.close}>Discard</button><button class="main" disabled={!title().trim() || !totalSkills()} onClick={create}>Create</button></div>
    </div>
  );
}

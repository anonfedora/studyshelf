import { For, Show, createMemo, createResource, createSignal, onCleanup } from "solid-js";
import { type Doc, type DocRow, type LessonNotes, type Note, attempt, base, call, clock, go, learner, many, say } from "./api";
import { AiButton, Ask } from "./ask";
import { FormulaPages } from "./formulas";
import { readable } from "./maths";
import { Rich } from "./rich";
import { closeReader, readFile, readWeb, type Read } from "./reader";
import { type Size, LIMIT, summaryPrompt, writeDocx } from "./study";
import { Chips, Dialog, Empty } from "./ui";

const kinds = { All: "", Lesson: "lesson", Photo: "photo", File: "file", Web: "web", Typed: "typed" } as const;
type Pick = { doc: number } | { lesson: LessonNotes };

export function Notes(p: { doc?: number; page?: number }) {
  const [book, { refetch }] = createResource(learner, (id) => call<{ docs: DocRow[]; lessons: LessonNotes[] }>("notebook", { learner: id }));
  const [kind, setKind] = createSignal<keyof typeof kinds>("All");
  const [pick, setPick] = createSignal<Pick | null>(p.doc ? { doc: p.doc } : null);
  const [adding, setAdding] = createSignal(false);
  const [web, setWeb] = createSignal(false);
  const [step, setStep] = createSignal("");
  let stop: AbortController | undefined, file!: HTMLInputElement;
  onCleanup(() => { stop?.abort(); closeReader(); });
  const rows = createMemo(() => {
    const b = book.latest, k = kinds[kind()];
    if (!b) return [];
    return [
      ...b.docs.filter((d) => !k || d.kind === k).map((d) => ({ key: `d${d.id}`, title: d.title, meta: [{ photo: "Photo", file: d.source, web: "Web page", typed: "Typed" }[d.kind], d.lesson].filter(Boolean).join(", "), pick: { doc: d.id } as Pick })),
      ...(!k || k === "lesson" ? b.lessons : []).map((l) => ({ key: `l${l.lessonId}`, title: l.title, meta: `${many(l.count, "note")}, ${l.course}`, pick: { lesson: l } as Pick })),
    ];
  });
  const keyOf = (x: Pick | null) => (!x ? "" : "doc" in x ? `d${x.doc}` : `l${x.lesson.lessonId}`);
  const cur = () => pick() ?? rows()[0]?.pick ?? null;
  const store = async (r: Read, k: "file" | "web") => {
    const id = await attempt<number>("doc_save", { learner: learner(), doc: { id: null, kind: k, title: r.title, source: r.source, text: r.pages.join("\f"), summary: "", photos: [], lessonId: null, file: r.file } satisfies Doc });
    if (id === undefined) return;
    await refetch();
    setKind("All");
    setPick({ doc: id });
    setAdding(false);
    say(`${r.title} is in your notes.`);
  };
  const run = async (work: (s: AbortSignal) => Promise<Read>, k: "file" | "web") => {
    stop = new AbortController();
    setStep("Opening…");
    try { await store(await work(stop.signal), k); } catch (err) { if ((err as Error).name !== "AbortError") say(err instanceof Error ? err.message : String(err), true); }
    setStep("");
    closeReader();
  };
  const blank = async () => {
    const id = await attempt<number>("doc_save", { learner: learner(), doc: { id: null, kind: "typed", title: "New note", source: "", text: "", summary: "", photos: [], lessonId: null } satisfies Doc });
    if (id !== undefined) { await refetch(); setPick({ doc: id }); }
  };
  return (
    <main class="screen" onDrop={(e) => { const f = e.dataTransfer?.files[0]; if (f && !step()) void run((s) => readFile(f, setStep, s), "file"); }}>
      <header class="row wrap" style={{ gap: "10px" }}>
        <h1 class="grow">Notes</h1><AiButton />
        <button onClick={blank}>New note</button><button onClick={() => go({ at: "snap" })}>Snap a page</button>
        <button class="main" aria-expanded={adding()} onClick={() => setAdding(!adding())}>Bring in notes</button>
      </header>
      <input ref={file} type="file" hidden accept=".pdf,.docx,.txt,.md,.markdown" onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void run((s) => readFile(f, setStep, s), "file"); }} />
      <Show when={adding() || step()}>
        <section class="ways" aria-label="Bring in notes">
          <Show when={!step()} fallback={<div class="row grow" role="status"><strong class="grow" style={{ padding: "0 8px" }}>{step()}</strong><button onClick={() => stop?.abort()}>Stop</button></div>}>
            <button onClick={() => file.click()}><strong>File</strong><small>PDF, Word, text or Markdown</small></button>
            <button onClick={() => setWeb(true)}><strong>Web page</strong><small>Paste a link, save the text</small></button>
            <button onClick={() => go({ at: "snap" })}><strong>Photo of a page</strong><small>Printed or handwritten</small></button>
          </Show>
        </section>
      </Show>
      <Show when={book.latest}>
        <Show when={rows().length || kind() !== "All"} fallback={<Empty title="No notes yet" text="Snap a page, bring in a PDF, or write notes while you watch a lesson. They all come together here."><button class="main" onClick={() => setAdding(true)}>Bring in notes</button></Empty>}>
          <div class="two" style={{ gap: "24px" }}>
            <section class="col" style={{ flex: "1 1 320px", gap: "10px" }} aria-label="All notes">
              <div class="row wrap tight" style={{ gap: "4px" }}><Chips items={Object.keys(kinds) as (keyof typeof kinds)[]} value={kind()} pick={(k) => { setKind(k); setPick(null); }} /></div>
              <For each={rows()} fallback={<p class="soft">Nothing of this kind yet.</p>}>{(r) => <button class="pickrow" aria-pressed={keyOf(cur()) === r.key} onClick={() => setPick(r.pick)}><strong class="cut">{r.title}</strong><small class="cut">{r.meta}</small></button>}</For>
            </section>
            <Show when={keyOf(cur())} keyed fallback={<div style={{ flex: "2.4 1 560px" }} />}>{(_) => {
              const c = cur()!;
              return "doc" in c ? <DocView id={c.doc} page={c.doc === p.doc ? p.page : undefined} changed={refetch} gone={() => { setPick(null); void refetch(); }} /> : <LessonView l={c.lesson} />;
            }}</Show>
          </div>
        </Show>
      </Show>
      <Show when={web()}><WebDialog close={() => setWeb(false)} read={(u) => { setWeb(false); void run(() => { setStep("Fetching the page…"); return readWeb(u); }, "web"); }} /></Show>
    </main>
  );
}

function WebDialog(p: { close: () => void; read: (url: string) => void }) {
  const [u, setU] = createSignal("");
  return (
    <Dialog title="Bring in a web page" close={p.close}>
      <form class="col" style={{ gap: "16px" }} onSubmit={(e) => { e.preventDefault(); if (u().trim()) p.read(u()); }}>
        <label class="f">Link<input value={u()} placeholder="https://…" onInput={(e) => setU(e.currentTarget.value)} /></label>
        <p class="soft small">Only the text is kept, for your own study. Pages that need you to sign in won't work.</p>
        <button class="main">Get the text</button>
      </form>
    </Dialog>
  );
}

function DocView(p: { id: number; page?: number; changed: () => void; gone: () => void }) {
  const [d, { mutate }] = createResource(() => call<Doc>("doc_open", { learner: learner(), id: p.id }));
  const [edit, setEdit] = createSignal<Doc | null>(null);
  const [n, setN] = createSignal((p.page ?? 1) - 1);
  const [size, setSize] = createSignal<Size>("Key points");
  const [sure, setSure] = createSignal(false);
  const [as, setAs] = createSignal("PDF");
  const [big, setBig] = createSignal("");
  const pages = () => d.latest!.text.split("\f");
  const at = () => Math.min(n(), pages().length - 1);
  const save = async (x: Doc) => {
    if ((await attempt("doc_save", { learner: learner(), doc: x })) === undefined) return false;
    mutate(x);
    p.changed();
    return true;
  };
  const down = async () => {
    const x = d.latest!, text = pages().join("\n\n");
    if (as() === "PDF") return void attempt("print_page");
    const data = as() === "Word" ? writeDocx(readable(x.title), readable(x.summary), readable(x.text)) : new TextEncoder().encode(readable([x.title, x.summary, text].filter(Boolean).join("\n\n")));
    if (await attempt<boolean>("note_export", { name: x.title, ext: as() === "Word" ? "docx" : "txt", data: [...data] })) say("Saved.");
  };
  return (
    <article class="card col sheet" style={{ flex: "2.4 1 560px", gap: "14px" }}>
      <Show when={d.error === undefined} fallback={<p>{String(d.error)}</p>}>
        <Show when={d.latest}>
          <Show when={!edit()} fallback={
            <form class="col grow" style={{ gap: "14px" }} onSubmit={async (e) => { e.preventDefault(); if (await save(edit()!)) setEdit(null); }}>
              <label class="f">Title<input value={edit()!.title} onInput={(e) => setEdit({ ...edit()!, title: e.currentTarget.value })} /></label>
              <label class="f">Summary<textarea rows={4} value={edit()!.summary} onInput={(e) => setEdit({ ...edit()!, summary: e.currentTarget.value })} /></label>
              <label class="f grow">{pages().length > 1 ? `Page ${at() + 1}` : "Notes"}<textarea rows={11} value={edit()!.text.split("\f")[at()]} onInput={(e) => { const t = edit()!.text.split("\f"); t[at()] = e.currentTarget.value.replace(/\f/g, ""); setEdit({ ...edit()!, text: t.join("\f") }); }} /></label>
              <div class="row"><button type="button" onClick={() => setEdit(null)}>Cancel</button><button class="main">Save changes</button></div>
            </form>}>
            <div class="row noprint"><p class="soft grow cut">{d.latest!.source || "Your own note"}</p><button class="ghost" onClick={() => setEdit({ ...d.latest! })}>Edit</button>
              <Show when={sure()} fallback={<button class="ghost" onClick={() => setSure(true)}>Delete</button>}><button class="link" onClick={async () => { if ((await attempt("doc_delete", { learner: learner(), id: p.id })) !== undefined) p.gone(); }}>Yes, delete this note</button></Show></div>
            <h2 class="text" style={{ "font-size": "30px", "line-height": 1.12, "letter-spacing": "-.015em" }}>{d.latest!.title}</h2>
            <Show when={d.latest!.summary}><div class="text read sum"><For each={d.latest!.summary.split("\n").filter(Boolean)}>{(t) => <p><Rich text={t} /></p>}</For></div></Show>
            <Show when={d.latest!.photos.length}><div class="row wrap noprint"><For each={d.latest!.photos}>{(x) => <button class="thumb" style={{ width: "96px", height: "120px", padding: 0 }} aria-label="See the photo" onClick={() => setBig(x)}><img src={`${base()}/photo/${x}`} alt="" loading="lazy" style={{ width: "100%", height: "100%", "object-fit": "cover" }} /></button>}</For></div></Show>
            <Show when={pages().length > 1}><div class="row noprint" style={{ gap: "8px" }}><button disabled={at() === 0} onClick={() => setN(at() - 1)}>Back</button><label class="row" style={{ gap: "8px" }}>Page<input style={{ width: "72px" }} inputmode="numeric" value={at() + 1} onChange={(e) => { const v = Number(e.currentTarget.value); if (v >= 1 && v <= pages().length) setN(v - 1); else e.currentTarget.value = String(at() + 1); }} />of {pages().length}</label><button disabled={at() + 1 >= pages().length} onClick={() => setN(at() + 1)}>Next</button></div></Show>
            <Show when={d.latest!.file}><FormulaPages doc={p.id} pages={pages()} here={at() + 1} changed={(t) => mutate({ ...d.latest!, text: t.join("\f") })} /></Show>
            <div class="text read grow screenonly">{pages()[at()] ? <Rich text={pages()[at()]} /> : <span class="soft">{pages().length > 1 ? "No text on this page." : "Nothing written yet. Choose Edit to start."}</span>}</div>
            {/* The printed copy has every page, not just the one on screen. */}
            <Show when={as() === "PDF"}><div class="read printonly"><Rich text={pages().join("\n\n")} /></div></Show>
            <div class="row wrap noprint" style={{ gap: "10px", "align-items": "flex-start" }}>
              <button onClick={() => go({ at: "make", doc: p.id, want: "cards" })}>Make flashcards</button><button onClick={() => go({ at: "make", doc: p.id, want: "quiz" })}>Make a quiz</button>
              <Ask plain label={d.latest!.summary ? "Summarise again" : "Summarise"} disabled={d.latest!.text.trim().length < 40}
                prompt={() => { if (d.latest!.text.length > LIMIT) throw new Error("This note is too long to summarise at once. Bring in the chapter you need as its own file."); return summaryPrompt(d.latest!.text.replace(/\f/g, "\n"), size()); }} done={(r) => void save({ ...d.latest!, summary: r.trim() })} />
              <select aria-label="Summary length" style={{ width: "144px" }} value={size()} onChange={(e) => setSize(e.currentTarget.value as Size)}><option>Key points</option><option>One line</option><option>Full</option></select>
              <div class="row" style={{ gap: "8px", flex: "none" }}><select aria-label="Download as" style={{ width: "108px" }} value={as()} onChange={(e) => setAs(e.currentTarget.value)}><option>PDF</option><option>Word</option><option>Text</option></select><button onClick={down}>Download</button></div>
            </div>
          </Show>
        </Show>
      </Show>
      <Show when={big()}><Dialog title="Photo" close={() => setBig("")}><img src={`${base()}/photo/${big()}`} alt="Page of notes" style={{ width: "100%" }} /></Dialog></Show>
    </article>
  );
}

function LessonView(p: { l: LessonNotes }) {
  const [list] = createResource(() => call<Note[]>("notes", { learner: learner(), lesson: p.l.lessonId }));
  const text = () => (list.latest ?? []).map((n) => n.text).join("\n");
  return (
    <article class="card col sheet" style={{ flex: "2.4 1 560px", gap: "14px" }}>
      <p class="soft">{p.l.course}</p><h2 style={{ "font-size": "30px", "line-height": 1.12 }}>{p.l.title}</h2>
      <div class="col grow" style={{ gap: "10px" }}><For each={list.latest}>{(n) => <div class="row" style={{ "align-items": "baseline" }}><button class="link" style={{ padding: 0, height: "30px" }} onClick={() => go({ at: "lesson", course: p.l.courseId, lesson: p.l.lessonId, time: n.at })}>{clock(n.at)}</button><p class="text read grow"><Rich text={n.text} /></p></div>}</For></div>
      <div class="row wrap"><button onClick={() => go({ at: "make", text: text(), title: p.l.title, want: "cards" })}>Make flashcards</button><button onClick={() => go({ at: "make", text: text(), title: p.l.title, want: "quiz" })}>Make a quiz</button></div>
    </article>
  );
}

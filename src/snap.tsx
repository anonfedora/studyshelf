import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { type Course, type Doc, type Lesson, attempt, base, call, go, learner, say, settings } from "./api";
import { AiButton, Ask } from "./ask";
import { closeReader, keepPhoto, readPhoto, shrink } from "./reader";
import { type Size, doubts, photoPrompt, summaryPrompt } from "./study";
import { Preview } from "./rich";
import { Chips, Empty } from "./ui";

export function Snap(p: { lesson?: number; course?: number }) {
  const [photos, setPhotos] = createSignal<string[]>([]);
  const [at, setAt] = createSignal(0);
  const [text, setText] = createSignal("");
  const [check, setCheck] = createSignal<string[]>([]);
  const [title, setTitle] = createSignal("");
  const [sum, setSum] = createSignal("");
  const [size, setSize] = createSignal<Size>("Key points");
  const [busy, setBusy] = createSignal("");
  const [course, setCourse] = createSignal(p.course);
  const [lesson, setLesson] = createSignal(p.lesson);
  const [shelf] = createResource(() => call<{ courses: Course[] }>("shelf", { learner: learner() }));
  const [lessons] = createResource(course, (id) => call<{ lessons: Lesson[] }>("course_open", { learner: learner(), id }));
  let file!: HTMLInputElement;
  onCleanup(closeReader);
  const add = async (files: File[]) => {
    for (const [i, f] of files.slice(0, 10).entries()) {
      setBusy(`Reading photo ${i + 1} of ${Math.min(files.length, 10)}…`);
      try {
        const c = await shrink(f);
        setPhotos([...photos(), await keepPhoto(c)]);
        setAt(photos().length - 1);
        const r = await readPhoto(c);
        setText([text(), r.text].filter(Boolean).join("\n\n"));
        setCheck([...new Set([...check(), ...r.words])]);
        if (!title()) setTitle(r.text.split("\n").map((l) => l.trim()).find((l) => l.length > 3)?.slice(0, 80) ?? "");
        if (!r.text) say("No printed text was found. For handwriting, read it with AI or type it in.");
      } catch (err) { say(err instanceof Error ? err.message : String(err), true); }
    }
    setBusy("");
  };
  const save = async () => {
    const id = await attempt<number>("doc_save", { learner: learner(), doc: { id: null, kind: "photo", title: title() || "Photo note", source: "From a photo", text: text(), summary: sum(), photos: photos(), lessonId: lesson() ?? null } satisfies Doc });
    if (id !== undefined) say("Note saved.");
    return id;
  };
  const then = async (f: (id: number) => void) => { const id = await save(); if (id !== undefined) f(id); };
  return (
    <main class="screen" onDrop={(e) => void add([...(e.dataTransfer?.files ?? [])])}>
      <header class="row wrap"><h1 class="grow">Note from a photo</h1><AiButton /><Show when={photos().length}><button disabled={!!busy()} onClick={() => file.click()}>Add more pages</button></Show><button class="ghost" onClick={() => go({ at: "notes" })}>Close</button></header>
      <input ref={file} type="file" hidden multiple accept="image/*" onChange={(e) => { const f = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void add(f); }} />
      <Show when={photos().length || busy()} fallback={<Empty title="Add a photo of your notes" text="Choose one or more photos, or drop them here. Printed text is read on this laptop, with no internet."><button class="main" onClick={() => file.click()}>Choose photos</button></Empty>}>
        <div class="two" style={{ gap: "24px" }}>
          <section class="col" style={{ flex: "1 1 340px", gap: "10px" }} aria-label="Photo">
            <div class="snapshot"><Show when={photos()[at()]}>{(x) => <img src={`${base()}/photo/${x()}`} alt="Your page of notes" />}</Show></div>
            <Show when={photos().length > 1}><div class="row wrap" style={{ gap: "6px" }}><For each={photos()}>{(_, i) => <button class="chip" aria-pressed={i() === at()} onClick={() => setAt(i())}>{i() + 1}</button>}</For></div></Show>
          </section>
          <section class="col" style={{ flex: "1 1 340px", gap: "12px" }}>
            <h2>Text found</h2>
            <textarea class="grow" aria-label="Text found in the photo" style={{ "min-height": "300px", "font-size": "16px", "line-height": 1.6 }} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
            <Preview text={text()} />
            <p role="status" style={{ color: "#ffc3a8" }}>{busy() || (check().length ? `Check these words, they were hard to read: ${check().join(", ")}` : "")}</p>
            <Show when={settings().aiReady}><Ask plain label="Read again with AI, better for handwriting" photos={photos()} prompt={() => photoPrompt} disabled={!!busy()} done={(r) => { const d = doubts(r); if (!d.text) throw new Error("The AI found no text in the photo."); setText(d.text); setCheck(d.words); if (!title()) setTitle(d.text.split("\n")[0].slice(0, 80)); }} /></Show>
          </section>
          <section class="card col" style={{ flex: "1 1 360px", gap: "14px" }} aria-label="Summary">
            <h2>Summary</h2>
            <div class="row wrap" style={{ gap: "6px" }}><Chips items={["Key points", "One line", "Full"] as const} value={size()} pick={setSize} /></div>
            <textarea class="grow" aria-label="Summary" placeholder="Write your own, or let the AI draft one" style={{ "min-height": "150px", "line-height": 1.5 }} value={sum()} onInput={(e) => setSum(e.currentTarget.value)} />
            <Ask plain label={sum() ? "Summarise again" : "Summarise"} prompt={() => summaryPrompt(text(), size())} disabled={!!busy() || text().trim().length < 40} done={(r) => setSum(r.trim())} />
            <label class="f">Title<input value={title()} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
            <div class="row" style={{ gap: "8px" }}>
              <select aria-label="Course" value={course() ?? ""} onChange={(e) => { setCourse(Number(e.currentTarget.value) || undefined); setLesson(undefined); }}><option value="">No course</option><For each={shelf()?.courses}>{(k) => <option value={k.id} selected={k.id === course()}>{k.title}</option>}</For></select>
              <Show when={course()}><select aria-label="Lesson" value={lesson() ?? ""} onChange={(e) => setLesson(Number(e.currentTarget.value) || undefined)}><option value="">Choose lesson</option><For each={lessons()?.lessons}>{(l) => <option value={l.id} selected={l.id === lesson()}>{l.pos + 1}. {l.title}</option>}</For></select></Show>
            </div>
            <button class="main" disabled={!!busy()} onClick={() => then((id) => go({ at: "notes", doc: id }))}>Save note</button>
            <div class="row" style={{ gap: "10px" }}><button class="grow" disabled={!!busy() || !text().trim()} onClick={() => then((id) => go({ at: "make", doc: id, want: "cards" }))}>Make flashcards</button><button class="grow" disabled={!!busy() || !text().trim()} onClick={() => then((id) => go({ at: "make", doc: id, want: "quiz" }))}>Make a quiz</button></div>
          </section>
        </div>
      </Show>
    </main>
  );
}

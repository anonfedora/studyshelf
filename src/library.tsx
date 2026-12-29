import { For, Show, createMemo, createResource, createSignal } from "solid-js";
import { type Course, type FolderMatch, type Learner, type Lesson, attempt, call, clock, go, learner, learners, many, pct, pickLearner, say, setLearners, settings, size, sourceName, span } from "./api";
import { Bar, Chips, Cover, Dialog, Empty, Icon } from "./ui";

export function Library() {
  const [data, { refetch }] = createResource(learner, (id) => call<{ courses: Course[]; resume: Lesson | null }>("shelf", { learner: id }));
  const [tab, setTab] = createSignal("All");
  const [edit, setEdit] = createSignal<Course | null>(null);
  const courses = () => data.latest?.courses ?? [];
  const finished = (k: Course) => k.lessons > 0 && k.done === k.lessons;
  const tabs = createMemo(() => ["All", ...new Set(courses().filter((k) => !finished(k)).map((k) => k.collection).filter(Boolean)), ...(courses().some(finished) ? ["Finished"] : [])]);
  const now = () => (tabs().includes(tab()) ? tab() : "All");
  const shown = () => courses().filter((k) => now() === "All" || (now() === "Finished" ? finished(k) : k.collection === now() && !finished(k)));
  const first = () => courses()[0];
  return (
    <main class="screen">
      <header class="row wrap">
        <h1 class="grow">Library</h1>
        <button class="soft" style={{ width: "300px", "text-align": "left", "font-weight": 400, background: "#1e1e21" }} onClick={() => go({ at: "search" })}>Search courses, notes and the web</button>
        <button class="light" onClick={() => go({ at: "add" })}>Add course</button>
        <LearnerMenu />
      </header>
      <Show when={data.latest}>
        <Show when={first()} fallback={
          <Empty title="Your shelf is empty" text="Add a YouTube course, an open course from the Internet Archive, or a folder of videos you already have.">
            <button class="main" onClick={() => go({ at: "add" })}>Add your first course</button>
          </Empty>}>
          <Show when={data.latest?.resume}>{(l) => (
            <section class="hero" aria-label="Continue learning">
              <div class="pic"><Cover cover={first().cover} /></div>
              <div class="col">
                <p class="soft cut">{first().title}, lesson {l().pos + 1} of {first().lessons}</p>
                <h2>{l().title}</h2>
                <p class="soft">{status(l())}</p>
                <div class="row" style={{ margin: "8px 0 10px" }}><Bar value={l().duration ? (l().position / l().duration) * 100 : 0} label="Watched in this lesson" /></div>
                <div class="row wrap">
                  <button class="main" onClick={() => go({ at: "lesson", course: l().courseId, lesson: l().id })}>
                    <svg aria-hidden="true" width="14" height="16"><path d="M0 0l14 8-14 8z" fill="currentColor" /></svg>{l().position > 0 && !l().done ? "Resume" : l().done ? "Watch again" : "Start"}
                  </button>
                  <Show when={l().questions}><button onClick={() => go({ at: "practice", lesson: l().id, title: l().title, course: l().courseId })}>{many(l().questions, "exercise")}</button></Show>
                </div>
              </div>
            </section>)}
          </Show>
          <div class="row wrap" style={{ gap: "8px" }}><Chips items={tabs()} value={now()} pick={setTab} /><span class="soft" style={{ "margin-left": "auto" }}>{many(shown().length, "course")}</span></div>
          <section class="grid" aria-label="Courses">
            <For each={shown()}>{(k) => (
              <div class="tile">
                <button class="open" onClick={() => go({ at: "lesson", course: k.id })}>
                  <div class="pic"><Cover cover={k.cover} /></div>
                  <strong class="cut">{k.title}</strong>
                  <span class="soft cut" style={{ "font-size": "13px" }}>{k.needsFolder ? "Can't find its folder" : `${sourceName[k.source]}${k.saved && k.source !== "folder" ? `, ${k.saved} saved` : ""}`}</span>
                  <span class="pct"><Bar value={pct(k)} label={`${k.title} progress`} />{pct(k)}%</span>
                </button>
                <button class="dots square" aria-label={`Options for ${k.title}`} onClick={() => setEdit(k)}><Icon name="more" /></button>
              </div>)}
            </For>
          </section>
        </Show>
      </Show>
      <Show when={edit()} keyed>{(k) => <Edit course={k} close={() => { setEdit(null); void refetch(); }} />}</Show>
    </main>
  );
}

const status = (l: Lesson) => {
  const where = l.saved ? `Saved on this laptop at ${l.savedLabel}.` : l.kind === "file" ? "On this laptop." : "Plays online.";
  if (l.position > 0 && !l.done) return `${clock(l.position)} watched${l.duration ? `, ${span(l.duration - l.position)} left` : ""}. ${where}`;
  return `${l.duration ? `${span(l.duration)}. ` : ""}${where}`;
};

function Edit(p: { course: Course; close: () => void }) {
  const k = p.course;
  const [title, setTitle] = createSignal(k.title);
  const [group, setGroup] = createSignal(k.collection);
  const [sure, setSure] = createSignal(false);
  const [match, setMatch] = createSignal<FolderMatch | null>(null);
  const [busy, setBusy] = createSignal(false);
  const canSave = k.source === "archive" || k.source === "link";
  const findFolder = async () => {
    setBusy(true);
    const m = await attempt<FolderMatch | null>("folder_find", { course: k.id });
    setBusy(false);
    if (m) setMatch(m);
  };
  const cancelFolder = () => { setMatch(null); void attempt("folder_find_cancel"); };
  const confirmFolder = async () => {
    setBusy(true);
    const ok = await attempt("folder_find_confirm");
    setBusy(false);
    if (ok !== undefined) { say("Folder found."); p.close(); }
  };
  return (
    <Dialog title="Course options" close={p.close}>
      <Show when={k.needsFolder}>
        <div class="offer"><p>This course can't find its folder any more.</p><button disabled={busy()} onClick={findFolder}>Find folder</button></div>
      </Show>
      <Show when={match()}>{(m) => (
        <div class="card col" style={{ gap: "10px" }}>
          <p>{many(m().matched, "lesson")} of {m().total} matched.</p>
          <div class="row"><span class="grow" /><button onClick={cancelFolder}>Cancel</button><button class="main" disabled={busy()} onClick={confirmFolder}>Use this folder</button></div>
        </div>
      )}</Show>
      <label class="f">Name<input value={title()} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
      <label class="f">Collection<input value={group()} onInput={(e) => setGroup(e.currentTarget.value)} placeholder="Programming, Music, Media…" /></label>
      <Show when={k.licence}><p class="soft small text">Licence: {k.licence}</p></Show>
      <Show when={k.coverCredit}><p class="soft small text">Cover picture: {k.coverCredit}</p></Show>
      <Show when={canSave && k.saved < k.lessons}>
        <button onClick={async () => {
          const c = await attempt<{ lessons: Lesson[] }>("course_open", { learner: learner(), id: k.id });
          const n = c && (await attempt<number>("download", { lessons: c.lessons.filter((l) => !l.saved).map((l) => l.id), quality: settings().quality }));
          if (n !== undefined) { say(`Saving ${many(n, "lesson")} at up to ${settings().quality}.`); p.close(); }
        }}>Save all lessons for offline</button>
      </Show>
      <div class="row">
        <Show when={sure()} fallback={<button class="link" onClick={() => setSure(true)}>Remove course</button>}>
          <button class="link" onClick={async () => { if ((await attempt("course_delete", { id: k.id })) !== undefined) p.close(); }}>
            Yes, remove it with its progress and notes{k.savedBytes ? ` (${size(k.savedBytes)})` : ""}
          </button>
        </Show>
        <span class="grow" />
        <button class="main" onClick={async () => { if ((await attempt("course_update", { id: k.id, title: title(), collection: group() })) !== undefined) p.close(); }}>Save</button>
      </div>
    </Dialog>
  );
}

function LearnerMenu() {
  const [open, setOpen] = createSignal(false);
  const [form, setForm] = createSignal<{ id: number | null; name: string } | null>(null);
  const me = () => learners().find((l) => l.id === learner());
  const save = async () => {
    const f = form()!;
    const list = await attempt<Learner[]>("learner_save", f);
    if (!list) return;
    setLearners(list);
    if (f.id === null) pickLearner(list[list.length - 1].id);
    setForm(null);
  };
  return (
    <div style={{ position: "relative" }}>
      <button class="row" style={{ background: "#1e1e21", padding: "0 14px 0 8px", gap: "8px" }} aria-expanded={open()} onClick={() => setOpen(!open())}>
        <span class="face">{(me()?.name ?? "?").slice(0, 1).toUpperCase()}</span>{me()?.name}
      </button>
      <Show when={open()}>
        <div class="menu" style={{ right: 0, top: "50px" }}>
          <For each={learners()}>{(l) => <button aria-pressed={l.id === learner()} onClick={() => { pickLearner(l.id); setOpen(false); }}>{l.name}</button>}</For>
          <button class="soft" onClick={() => { setForm({ id: learner(), name: me()?.name ?? "" }); setOpen(false); }}>Change my name</button>
          <button class="soft" onClick={() => { setForm({ id: null, name: "" }); setOpen(false); }}>Add a learner</button>
        </div>
      </Show>
      <Show when={form()}>
        <Dialog title={form()!.id === null ? "Add a learner" : "Change name"} close={() => setForm(null)}>
          <form class="col" style={{ gap: "16px" }} onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label class="f">Name<input maxLength={40} value={form()!.name} onInput={(e) => setForm({ ...form()!, name: e.currentTarget.value })} /></label>
            <p class="soft small">Each learner has their own progress, notes and scores.</p>
            <button class="main">Save</button>
          </form>
        </Dialog>
      </Show>
    </div>
  );
}

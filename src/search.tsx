import { For, Show, createEffect, createResource, createSignal, on, onCleanup } from "solid-js";
import { type Found, type Hit, type Tip, attempt, call, clock, go, learner, settings } from "./api";
import { Key } from "./add";
import { Chips, Cover, Icon } from "./ui";

// Kept while the app is open, so coming back to Search shows what you had.
const [q, setQ] = createSignal("");
const [web, setWeb] = createSignal<{ q: string; list: Found[] } | null>(null);
const [site, setSite] = createSignal<"archive" | "youtube">("archive");

export function Search() {
  const [mine, setMine] = createSignal<Hit[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [tips] = createResource(learner, (id) => call<Tip[]>("recommend", { learner: id }));
  let timer = 0, turn = 0, box!: HTMLInputElement;
  createEffect(on([q, learner], () => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => { const t = ++turn; const r = await attempt<Hit[]>("search_mine", { learner: learner(), q: q() }); if (r && t === turn) setMine(r); }, 120);
  }));
  onCleanup(() => clearTimeout(timer));
  queueMicrotask(() => box?.focus());
  const find = async () => {
    if (!q().trim() || (site() === "youtube" && !settings().hasKey)) return;
    setBusy(true);
    const want = q(), r = await attempt<Found[]>("search_web", { site: site(), q: want });
    setBusy(false);
    if (r) setWeb({ q: want, list: r });
  };
  const when = (h: Hit) => (h.kind === "note" ? clock(h.at ?? 0) : h.kind === "doc" ? "Note" : h.kind === "course" ? "Course" : `Lesson ${(h.pos ?? 0) + 1}`);
  return (
    <main class="screen">
      <form class="row" style={{ gap: "16px" }} onSubmit={(e) => { e.preventDefault(); void find(); }}>
        <h1>Search</h1>
        <input ref={box} type="search" class="grow" style={{ height: "52px", "font-size": "18px", background: "var(--card)" }} aria-label="Search courses, notes and the web" value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </form>
      <div class="two">
        <div class="col" style={{ flex: "2 1 540px", gap: "22px" }}>
          <section>
            <h2>In your library</h2>
            <For each={mine()} fallback={<p class="soft" style={{ padding: "10px 0" }}>{q().trim() ? "Nothing in your courses or notes matches." : "Type to search your courses, lessons and notes."}</p>}>{(h) => (
              <button class="hit" onClick={() => h.docId ? go({ at: "notes", doc: h.docId }) : go({ at: "lesson", course: h.courseId!, lesson: h.lessonId ?? undefined, time: h.kind === "note" ? h.at ?? 0 : undefined })}>
                <span class="when">{when(h)}</span><span class="grow"><strong class="cut">{h.text}</strong><span class="soft small cut">{h.kind === "doc" ? "In your notes" : h.kind === "note" ? `Your note in ${h.course}` : h.kind === "course" ? "On your shelf" : h.course}</span></span>
              </button>)}
            </For>
          </section>
          <section class="col" style={{ gap: "12px" }}>
            <div class="row wrap" style={{ gap: "8px" }}>
              <h2 class="grow">On learning sites</h2>
              <Chips items={["archive", "youtube"] as const} value={site()} pick={(s) => { setSite(s); setWeb(null); }} label={(s) => (s === "archive" ? "Internet Archive" : "YouTube")} />
              <button disabled={busy() || !q().trim() || (site() === "youtube" && !settings().hasKey)} onClick={find}>{busy() ? "Searching…" : "Search"}</button>
            </div>
            <Show when={site() === "youtube" && !settings().hasKey}><Key again={find} /></Show>
            <Show when={web()} fallback={<Show when={site() === "archive" || settings().hasKey}><p class="soft">Press Enter to search the web too.{site() === "youtube" ? " YouTube allows about 100 searches a day." : ""}</p></Show>}>{(w) => (
              <For each={w().list} fallback={<p class="soft">Nothing found for "{w().q}". Try fewer words.</p>}>{(x) => (
                <div class="row" style={{ gap: "16px" }}>
                  <div class="thumb" style={{ width: "124px", height: "70px", background: "#222226" }}><Show when={x.image}><img src={x.image!} alt="" loading="lazy" style={{ width: "100%", height: "100%", "object-fit": "cover" }} /></Show></div>
                  <div class="grow"><strong class="cut">{x.title}</strong><span class="soft small cut">{x.meta}</span></div>
                  <button aria-label={`Add ${x.title}`} onClick={() => go({ at: "add", source: x.source, url: x.url })}>Add</button>
                </div>)}
              </For>)}
            </Show>
          </section>
        </div>
        <aside class="card col" style={{ flex: "1 1 280px", "align-self": "flex-start", gap: "14px" }} aria-label="Recommended">
          <h2>Recommended next</h2>
          <For each={tips.latest} fallback={<p class="soft">Suggestions appear here once you have courses on your shelf.</p>}>{(t, i) => (
            <div class="col" style={{ gap: "10px", "border-top": i() ? "1px solid #333338" : "0", "padding-top": i() ? "14px" : "0" }}>
              <Show when={i() === 0}><div class="thumb" style={{ height: "168px" }}><Cover cover={t.cover} /></div></Show>
              <button class="hit" style={{ border: 0, "min-height": "0" }} onClick={() => go({ at: "lesson", course: t.courseId, lesson: t.lessonId ?? undefined })}><span class="grow"><strong style={{ "font-size": i() ? "15px" : "18px" }}>{t.title}</strong><p class="soft">{t.why}</p></span><Icon name="play" /></button>
            </div>)}
          </For>
        </aside>
      </div>
    </main>
  );
}

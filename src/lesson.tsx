import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import type Hls from "hls.js";
import { For, Match, Show, Switch, createEffect, createResource, createSignal, on, onCleanup, onMount } from "solid-js";
import { type Course, type Lesson, type Note, attempt, base, call, clock, go, learner, many, perHour, recall, remember, say, settings, size, sourceName, span } from "./api";
import { Rich } from "./rich";
import { Empty, Icon } from "./ui";

type Opened = { course: Course; lessons: Lesson[]; resume: number | null };

export function LessonScreen(p: { course: number; lesson?: number; time?: number }) {
  const [data, { refetch, mutate }] = createResource(() => [learner(), p.course] as const, ([l, id]) => call<Opened>("course_open", { learner: l, id }));
  const [cur, setCur] = createSignal<number | undefined>(p.lesson);
  const [at, setAt] = createSignal(0);
  const [tab, setTab] = createSignal<"Lessons" | "Notes">("Lessons");
  const [side, setSide] = createSignal(true);
  const [full, setFull] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [seek, setSeek] = createSignal<{ to: number } | null>(null);
  const id = () => cur() ?? data.latest?.resume ?? data.latest?.lessons[0]?.id;
  const lesson = () => data.latest?.lessons.find((l) => l.id === id());
  const next = () => { const l = lesson(); return l && data.latest?.lessons.find((x) => x.pos > l.pos); };
  const [notes, { mutate: setNotes }] = createResource(() => (id() ? { l: learner(), x: id()! } : undefined), ({ l, x }) => call<Note[]>("notes", { learner: l, lesson: x }));
  let startAt = p.time;

  onMount(() => { call<boolean>("course_refresh", { id: p.course }).then((r) => r && refetch(), () => { /* offline: keep what we have */ }); });
  createEffect(() => { document.documentElement.classList.toggle("full", full()); void getCurrentWindow().setFullscreen(full()).catch(() => {}); });
  onCleanup(() => { document.documentElement.classList.remove("full"); if (full()) void getCurrentWindow().setFullscreen(false).catch(() => {}); });

  const patch = (x: number, change: Partial<Lesson>) => { const d = data.latest; if (d) mutate({ ...d, lessons: d.lessons.map((l) => (l.id === x ? { ...l, ...change } : l)) }); };
  const mark = async (l: Lesson, done: boolean) => { if ((await attempt("lesson_done", { learner: learner(), lesson: l.id, done })) !== undefined) patch(l.id, { done }); };
  const open = (x: number) => { startAt = undefined; setAt(0); setCur(x); };
  const addNote = async () => {
    const list = await attempt<Note[]>("note_add", { learner: learner(), lesson: id(), at: at(), text: draft() });
    if (list) { setNotes(list); setDraft(""); setTab("Notes"); setSide(true); }
  };
  const keys = (e: KeyboardEvent) => { if (e.key === "Escape" && full()) setFull(false); };
  window.addEventListener("keydown", keys);
  onCleanup(() => window.removeEventListener("keydown", keys));

  return (
    <Show when={data.error === undefined} fallback={<Empty title="This course couldn't be opened" text={String(data.error)}><button class="main" onClick={() => go({ at: "library" })}>Back to library</button></Empty>}>
      <main class="lesson">
        <div class="stage">
          <header>
            <button class="ghost square" aria-label="Back to library" onClick={() => go({ at: "library" })}><Icon name="back" /></button>
            <h1 class="cut">{lesson() ? `${lesson()!.pos + 1}. ${lesson()!.title}` : ""}</h1>
            <Show when={lesson()?.done}><span class="soft">Done</span></Show>
            <button class="ghost" onClick={() => setSide(!side())}>{side() ? "Hide lessons" : "Show lessons"}</button>
          </header>
          {/* A new lesson gets a new player, and the old one is fully let go of. */}
          <Show when={lesson()?.id} keyed>{(x) => {
            const l = data.latest!.lessons.find((y) => y.id === x)!;
            return <Player lesson={l} course={data.latest!.course} start={startAt ?? (l.done ? 0 : l.position)} seek={seek()} tell={setAt} next={next()} open={open}
              full={full()} setFull={setFull} finished={() => patch(x, { done: true })} moved={(position) => patch(x, { position })} mark={(d) => mark(lesson()!, d)}
              quality={(q) => { const d = data.latest!; mutate({ ...d, course: { ...d.course, quality: q } }); void attempt("course_quality", { id: d.course.id, quality: q }); }} />;
          }}</Show>
          <div class="write">
            <textarea aria-label="Note" placeholder={`Write a note at ${clock(at())}`} value={draft()} onInput={(e) => setDraft(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void addNote(); }} />
            <button onClick={() => go({ at: "snap", course: p.course, lesson: id() })}>Snap a page</button>
            <button disabled={!draft().trim()} onClick={addNote}>Save note</button>
          </div>
        </div>
        <Show when={side() && data.latest}>
          <aside class="side" aria-label="Course contents">
            <div class="tabs">
              <button aria-pressed={tab() === "Lessons"} onClick={() => setTab("Lessons")}>Lessons</button>
              <button aria-pressed={tab() === "Notes"} onClick={() => setTab("Notes")}>Notes ({notes.latest?.length ?? 0})</button>
            </div>
            <Show when={tab() === "Lessons"} fallback={
              <div class="list" style={{ gap: "12px", padding: "4px 6px" }}>
                <For each={notes.latest} fallback={<p class="soft">Notes you write while watching appear here, with the time you wrote them.</p>}>{(n) => (
                  <div><div class="row"><button class="link" style={{ padding: 0, height: "32px" }} onClick={() => setSeek({ to: n.at })}>{clock(n.at)}</button><span class="grow" />
                    <button class="ghost" style={{ height: "32px", padding: "0 8px", "font-size": "13px" }} onClick={async () => { const r = await attempt<Note[]>("note_delete", { learner: learner(), lesson: id(), id: n.id }); if (r) setNotes(r); }}>Delete</button></div>
                    <p class="text" style={{ "overflow-wrap": "anywhere", "white-space": "pre-wrap" }}><Rich text={n.text} /></p></div>)}
                </For>
              </div>}>
              <div class="list">
                <For each={data.latest!.lessons}>{(l) => (
                  <div class="l" classList={{ on: l.id === id() }}>
                    <button class="tick" aria-pressed={l.done} aria-label={`${l.title}: ${l.done ? "done" : "not done"}`} onClick={() => mark(l, !l.done)}>
                      <svg aria-hidden="true" width="22" height="22"><circle cx="11" cy="11" r="9.5" fill={l.done ? "#ff7d5c" : "none"} stroke={l.done || l.id === id() ? "#ff7d5c" : "#6b6b73"} stroke-width="2" /><Show when={l.done}><path d="M6.5 11.5l3 3 6-7" fill="none" stroke="#111113" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" /></Show></svg>
                    </button>
                    <button class="name" aria-current={l.id === id() ? "true" : undefined} onClick={() => l.id !== id() && open(l.id)}><span class="cut">{l.pos + 1}. {l.title}</span>
                      <small>{[l.duration ? span(l.duration) : "", l.saved ? "saved" : l.kind === "file" ? "on this laptop" : l.kind === "site" ? "website" : l.kind === "youtube" ? "YouTube" : "online"].filter(Boolean).join(", ")}</small></button>
                  </div>)}
                </For>
              </div>
              <Show when={data.latest!.course.source === "site"}><AddLessons course={p.course} done={refetch} /></Show>
              <button class="main" onClick={() => lesson() && go({ at: "practice", lesson: lesson()!.id, title: lesson()!.title, course: p.course })}>
                {lesson()?.questions ? `Practise this lesson (${lesson()!.questions})` : "Write exercises"}
              </button>
            </Show>
          </aside>
        </Show>
      </main>
    </Show>
  );
}

function AddLessons(p: { course: number; done: () => void }) {
  const [t, setT] = createSignal("");
  return (
    <form class="row" style={{ "margin-bottom": "10px" }} onSubmit={async (e) => { e.preventDefault(); if (t().trim() && (await attempt("lessons_add", { course: p.course, titles: [t()] })) !== undefined) { setT(""); p.done(); } }}>
      <input aria-label="New lesson name" placeholder="New lesson name" value={t()} onInput={(e) => setT(e.currentTarget.value)} /><button>Add</button>
    </form>
  );
}

const speeds = [1, 1.25, 1.5, 1.75, 2, 0.75];

type PlayerProps = {
  lesson: Lesson; course: Course; start: number; seek: { to: number } | null; next?: Lesson; full: boolean; tell: (t: number) => void; open: (id: number) => void;
  setFull: (f: boolean) => void; finished: () => void; moved: (t: number) => void; mark: (done: boolean) => void; quality: (q: string) => void;
};

function Player(p: PlayerProps) {
  const l = p.lesson, who = learner();
  const own = l.kind === "video" || l.kind === "file" || l.kind === "hls";
  const web = l.kind === "youtube" || l.kind === "vimeo";
  const [playing, setPlaying] = createSignal(false);
  const [time, setTime] = createSignal(p.start);
  const [length, setLength] = createSignal(l.duration);
  const [rate, setRate] = createSignal(Number(recall("rate")) || 1);
  const [vol, setVol] = createSignal(Number(recall("volume") ?? 1));
  const [muted, setMuted] = createSignal(false);
  const [menu, setMenu] = createSignal(false);
  const [ended, setEnded] = createSignal(false);
  const [error, setError] = createSignal("");
  const [levels, setLevels] = createSignal<{ label: string; i: number }[]>([]);
  let video: HTMLVideoElement | undefined, frame: HTMLIFrameElement | undefined, hls: Hls | undefined, gone = false;

  // Which size to play: the saved copy, else what was chosen for this course, else the usual setting.
  const pickFirst = () => {
    if (l.saved) return "Saved";
    const want = p.course.quality ?? settings().quality;
    if (l.variants.some((v) => v.label === want)) return want;
    const h = parseInt(want) || 480, sized = l.variants.filter((v) => v.height > 0).sort((a, b) => b.height - a.height);
    return (sized.find((v) => v.height <= h) ?? sized[sized.length - 1] ?? l.variants[0])?.label ?? "";
  };
  const [q, setQ] = createSignal(l.kind === "hls" ? "Auto" : pickFirst());
  const source = () => (l.kind === "file" || q() === "Saved" ? `${base()}/video/${l.id}` : l.variants.find((v) => v.label === q())?.url ?? l.url);
  const uses = (label: string) => {
    if (label === "Saved") return `${l.savedLabel}, no data used`;
    const v = l.variants.find((x) => x.label === label);
    const b = v?.bytes && length() ? (v.bytes / length()) * 3600 : perHour[label];
    return label === "Auto" ? "Fits your connection" : b ? `About ${size(b)} an hour` : "";
  };
  const choices = () => (l.kind === "hls" ? (levels().length > 1 ? ["Auto", ...levels().map((x) => x.label)] : []) : [...(l.saved ? ["Saved"] : []), ...l.variants.map((v) => v.label)]);

  // Progress: saved every 10 seconds, on pause, and whenever the lesson is left.
  let watched = 0, last = p.start, saved = Date.now(), done = l.done, touched = false;
  const save = () => {
    saved = Date.now();
    if (!touched) return;
    const w = watched;
    watched = 0;
    p.moved(time());
    void call<boolean>("progress_save", { learner: who, lesson: l.id, position: time(), duration: length() || 0, watched: w })
      .then((f) => { if (f && !done) { done = true; p.finished(); } }, () => say("Your place couldn't be saved just now.", true));
  };
  const moved = (t: number, on: boolean) => {
    const d = t - last;
    if (on && d > 0 && d < 4) { watched += d; touched = true; }
    last = t;
    setTime(t);
    p.tell(t);
    if (on && Date.now() - saved > 10_000) save();
  };
  const jump = (t: number) => {
    setEnded(false);
    touched = true;
    if (video) { video.currentTime = Math.max(0, Math.min(t, length() || t)); void video.play().catch(() => {}); }
    frame?.contentWindow?.postMessage({ seek: t }, new URL(base()).origin);
  };
  const toggle = () => { if (video) { if (video.paused) void video.play().catch(() => {}); else video.pause(); } };
  createEffect(on(() => p.seek, (s) => s && jump(s.to), { defer: true }));

  const load = async (from: number, play: boolean) => {
    if (!video) return;
    setError("");
    if (l.kind === "hls") {
      const { default: Lib } = await import("hls.js/light");
      if (gone) return;
      if (Lib.isSupported()) {
        hls = new Lib({ maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30, startPosition: from }) as Hls;
        hls.on(Lib.Events.MANIFEST_PARSED, () => setLevels(hls!.levels.map((x, i) => ({ label: x.height ? `${x.height}p` : `Version ${i + 1}`, i })).reverse()));
        hls.on(Lib.Events.ERROR, (_, d) => { if (d.fatal) setError("This stream stopped or can't be reached. Check your connection and try again."); });
        hls.loadSource(l.url);
        hls.attachMedia(video);
      } else video.src = l.url;
    } else video.src = source();
    const ready = () => { if (from > 0 && l.kind !== "hls") video!.currentTime = from; video!.playbackRate = rate(); if (play) void video!.play().catch(() => {}); };
    video.addEventListener("loadedmetadata", ready, { once: true });
  };
  const choose = (label: string) => {
    setMenu(false);
    if (label === q()) return;
    const was = !!video && !video.paused, t = time();
    setQ(label);
    if (hls) { hls.nextLevel = levels().find((x) => x.label === label)?.i ?? -1; return; }
    if (label !== "Saved") p.quality(label);
    void load(t, was);
  };

  const heard = (e: MessageEvent) => {
    if (!frame || e.source !== frame.contentWindow || e.origin !== new URL(base()).origin || !e.data?.studyshelf) return;
    const m = e.data as { at?: number; length?: number; playing?: boolean; ended?: boolean; error?: number | string };
    if (m.error !== undefined) {
      setError(m.error === "offline" ? "The player couldn't be reached. This lesson needs the internet."
        : m.error === 100 ? "This video was removed or made private." : m.error === 101 || m.error === 150 ? "The owner doesn't allow this video to play outside its own site." : `The player stopped with error ${m.error}.`);
      return;
    }
    if (m.length) setLength(m.length);
    if (m.at !== undefined) { moved(m.at, !!m.playing); if (playing() && !m.playing) save(); setPlaying(!!m.playing); }
    if (m.ended) { setTime(length()); touched = true; save(); setEnded(true); } else if (m.playing) setEnded(false);
  };
  const keys = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input,textarea,select,dialog") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "f") p.setFull(!p.full);
    if (!own) return;
    if (e.key === " " && (e.target as HTMLElement).closest("button")) return;
    if (e.key === " " || e.key === "k") { e.preventDefault(); toggle(); }
    if (e.key === "ArrowLeft") jump(time() - 10);
    if (e.key === "ArrowRight") jump(time() + 10);
  };
  const hidden = () => { if (document.hidden) save(); };
  onMount(() => {
    p.tell(p.start);
    window.addEventListener("message", heard);
    window.addEventListener("keydown", keys);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", save);
    if (own) void load(p.start, false);
  });
  onCleanup(() => {
    gone = true;
    save();
    window.removeEventListener("message", heard);
    window.removeEventListener("keydown", keys);
    document.removeEventListener("visibilitychange", hidden);
    window.removeEventListener("pagehide", save);
    hls?.destroy();
    // Hands the video's memory back straight away. This matters on a 4 GB laptop.
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    void call("lesson_left", { lesson: l.id }).catch(() => {});
  });

  const outside = () => (l.kind === "youtube" ? `https://www.youtube.com/watch?v=${l.url}` : l.kind === "vimeo" ? `https://vimeo.com/${l.url}` : l.url);
  return (
    <>
      <div class="view">
        <Switch>
          <Match when={own}>
            <video ref={video} preload="metadata" playsinline onClick={toggle} onPlay={() => { touched = true; setEnded(false); setPlaying(true); }} onPause={() => { setPlaying(false); save(); }}
              onTimeUpdate={(e) => moved(e.currentTarget.currentTime, !e.currentTarget.paused)} onDurationChange={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d)) setLength(d); }}
              onEnded={() => { save(); setEnded(true); }} onVolumeChange={(e) => { setVol(e.currentTarget.volume); setMuted(e.currentTarget.muted); }}
              onError={() => { if (gone || !video?.getAttribute("src")) return; setError(l.kind === "file" ? "This file can't be played. It may have been moved, its drive unplugged, or its format may not be supported. MP4 works everywhere." : q() === "Saved" ? "The saved copy can't be played. Pick another quality to stream it." : "This video can't be reached. Check your connection, or save lessons for offline."); }} />
          </Match>
          <Match when={web}><iframe ref={frame} title={l.title} src={`${base()}/${l.kind}/${l.url}?t=${Math.floor(p.start)}`} allow="autoplay; fullscreen; encrypted-media; picture-in-picture" /></Match>
          <Match when={l.kind === "site"}><div class="over"><p>This lesson is on the course's own website. Watch it there, then mark it as done here.</p><button class="main" onClick={() => void openUrl(l.url)}>Open website</button></div></Match>
        </Switch>
        <Show when={error()}><div class="over"><p>{error()}</p><div class="row"><Show when={own}><button class="main" onClick={() => { hls?.destroy(); hls = undefined; void load(time(), true); }}>Try again</button></Show><Show when={web}><button class="main" onClick={() => void openUrl(outside())}>Open on {sourceName[l.kind]}</button></Show></div></div></Show>
        <Show when={ended() && !error() && p.next}>{(n) => <div class="over" style={{ background: "#111113f0" }}><p class="soft">Lesson finished. Up next:</p><h2 style={{ "font-size": "26px" }}>{n().title}</h2><div class="row"><button onClick={() => jump(0)}>Watch again</button><button class="main" onClick={() => p.open(n().id)}>Next lesson</button></div></div>}</Show>
        <Show when={menu()}>
          <div class="menu" style={{ right: "12px", bottom: "12px", width: "320px", "max-height": "94%", overflow: "auto" }}>
            <h2>Video quality</h2>
            <For each={choices()}>{(c) => <button aria-pressed={q() === c} onClick={() => choose(c)}>{c}<span class="soft small" style={{ "font-weight": 400 }}>{uses(c)}</span></button>}</For>
          </div>
        </Show>
      </div>
      <Show when={own} fallback={
        <div class="ctl" style={{ gap: "10px" }}>
          <span class="grow soft">{web ? `Streams from ${sourceName[l.kind]}. Change quality with the gear in the player.` : ""}</span>
          <Show when={p.next}>{(n) => <button class="ghost" onClick={() => p.open(n().id)}>Next lesson</button>}</Show>
          <button onClick={() => { done = !done; p.mark(done); }}>{l.done || done ? "Mark as not done" : "Mark as done"}</button>
          <Show when={web}><button class="ghost square" aria-label={p.full ? "Leave full screen" : "Full screen"} onClick={() => p.setFull(!p.full)}><Icon name="full" /></button></Show>
        </div>}>
        <div class="ctl">
          <button class="round" aria-label={playing() ? "Pause" : "Play"} onClick={toggle}><svg aria-hidden="true" width="18" height="18" fill="currentColor"><path d={playing() ? "M3 2h4v14H3z M11 2h4v14h-4z" : "M4 2l12 7-12 7z"} /></svg></button>
          <button class="ghost" style={{ padding: "0 8px" }} aria-label="Back 10 seconds" onClick={() => jump(time() - 10)}>−10 s</button>
          <span class="time">{clock(time())} / {clock(length())}</span>
          <input class="grow" type="range" aria-label="Position in video" min="0" max={length() || 1} step="1" value={time()} onInput={(e) => jump(+e.currentTarget.value)} />
          <button class="ghost square" aria-label={muted() ? "Turn sound on" : "Mute"} onClick={() => { if (video) video.muted = !video.muted; }}><Icon name={muted() || vol() === 0 ? "mute" : "sound"} /></button>
          <input class="vol" style={{ width: "76px" }} type="range" aria-label="Volume" min="0" max="1" step="0.05" value={vol()} onInput={(e) => { if (video) { video.volume = +e.currentTarget.value; video.muted = false; remember("volume", e.currentTarget.value); } }} />
          <button class="ghost" style={{ padding: "0 8px", "min-width": "58px" }} aria-label={`Speed ${rate()}`} onClick={() => { const r = speeds[(speeds.indexOf(rate()) + 1) % speeds.length]; setRate(r); remember("rate", String(r)); if (video) video.playbackRate = r; }}>{rate()}×</button>
          <Show when={choices().length > 1}><button aria-expanded={menu()} onClick={() => setMenu(!menu())}>Quality: {q()}</button></Show>
          <Show when={l.kind === "video" && !l.saved}><button class="ghost square" aria-label="Save this lesson for offline" title="Save for offline" onClick={async () => { const n = await attempt<number>("download", { lessons: [l.id], quality: q() }); if (n) say(`Saving ${many(n, "lesson")}. See Offline for progress.`); }}><Icon name="offline" /></button></Show>
          <button class="ghost square" aria-label={p.full ? "Leave full screen" : "Full screen"} onClick={() => p.setFull(!p.full)}><Icon name="full" /></button>
        </div>
      </Show>
    </>
  );
}

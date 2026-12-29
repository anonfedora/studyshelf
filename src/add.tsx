import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { For, Show, createResource, createSignal, onMount } from "solid-js";
import { type Course, type Picture, type Preview, attempt, call, go, learner, many, saveSetting, say, setSettings, settings, span } from "./api";
import { Cover, Dialog, Icon, arts, type paths } from "./ui";

type Src = { id: string; name: string; hint: string; icon: keyof typeof paths; field: string; example: string; quality: string; offline: string };
const sources: Src[] = [
  { id: "youtube", name: "YouTube", hint: "Playlist, or video links", icon: "play", field: "Playlist link, or video links one per line", example: "https://www.youtube.com/playlist?list=…", quality: "Set with the gear in YouTube's player", offline: "Streams only" },
  { id: "vimeo", name: "Vimeo", hint: "Video links", icon: "play", field: "Video links, one per line", example: "https://vimeo.com/…", quality: "Set in Vimeo's player", offline: "Streams only" },
  { id: "archive", name: "Internet Archive", hint: "Free lectures and films", icon: "book", field: "Link to the page", example: "https://archive.org/details/…", quality: "Choose from the sizes on offer", offline: "Yes, where the licence allows it" },
  { id: "link", name: "Direct video links", hint: "MP4, WebM or M3U8 stream", icon: "link", field: "Video links, one per line", example: "https://example.org/lesson-1.mp4", quality: "As the site offers it", offline: "Files you may keep, not streams" },
  { id: "folder", name: "Folder or USB drive", hint: "Videos you already have", icon: "folder", field: "Folder", example: "", quality: "Plays as saved", offline: "Already on this laptop" },
  { id: "site", name: "Any other course website", hint: "Opens the site, you tick off lessons", icon: "globe", field: "Course page", example: "https://…", quality: "Set on the course's own site", offline: "Depends on the site" },
];

export function Add(p: { source?: string; url?: string }) {
  const [src, setSrc] = createSignal(sources.find((s) => s.id === p.source) ?? sources[0]);
  const [input, setInput] = createSignal(p.url ?? "");
  const [found, setFound] = createSignal<Preview | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [title, setTitle] = createSignal("");
  const [names, setNames] = createSignal("");
  const [group, setGroup] = createSignal("");
  const [cover, setCover] = createSignal(`art:${arts[Math.floor(Date.now() / 1000) % arts.length]}`);
  const [credit, setCredit] = createSignal<string | null>(null);
  const [save, setSave] = createSignal("0");
  const [quality, setQuality] = createSignal(settings().quality);
  const [allowed, setAllowed] = createSignal(false);
  const [pics, setPics] = createSignal(false);
  const [shelf] = createResource(() => call<{ courses: Course[] }>("shelf", { learner: learner() }));
  const groups = () => [...new Set((shelf()?.courses ?? []).map((k) => k.collection).filter(Boolean))];
  let turn = 0;

  const pick = (s: Src) => { turn++; setSrc(s); setFound(null); setError(""); setInput(""); setBusy(false); };
  const check = async (text = input()) => {
    const mine = ++turn;
    setBusy(true);
    setError("");
    setFound(null);
    try {
      const r = await call<Preview>("course_preview", { source: src().id, input: text });
      if (mine !== turn) return;
      setFound(r);
      setTitle(r.title);
      setSave("0");
      setAllowed(false);
    } catch (err) {
      if (mine === turn) setError(String(err));
    }
    if (mine === turn) setBusy(false);
  };
  const browse = async () => {
    const f = await open({ directory: true, title: "Choose the folder with your videos" });
    if (typeof f === "string") { setInput(f); await check(f); }
  };
  onMount(() => { if (p.url) void check(); });
  const needsWord = () => save() !== "0" && !found()?.licence;
  const create = async () => {
    const f = found()!;
    let lessons = f.lessons;
    if (f.source === "site") {
      const list = names().split("\n").map((x) => x.trim()).filter(Boolean);
      if (list.length) lessons = list.map((t) => ({ ...f.lessons[0], title: t }));
    }
    setBusy(true);
    const id = await attempt<number>("course_create", { course: { title: title(), source: f.source, url: f.url, licence: f.licence, collection: group(), cover: cover(), coverCredit: credit(), lessons, save: Number(save()), quality: quality() } });
    setBusy(false);
    if (id !== undefined) { say(`${title()} is on your shelf.`); go({ at: "library" }); }
  };
  const total = () => found()!.lessons.reduce((a, l) => a + l.duration, 0);

  return (
    <main class="screen">
      <h1>Add a course</h1>
      <div class="two">
        <section class="col" style={{ flex: "1 1 340px", gap: "4px" }} aria-label="Where the course comes from">
          <h2 style={{ "margin-bottom": "6px" }}>Where is it?</h2>
          <For each={sources}>{(s) => <button class="src" aria-pressed={src().id === s.id} onClick={() => pick(s)}><Icon name={s.icon} size={24} /><span>{s.name}<small>{s.hint}</small></span></button>}</For>
        </section>
        <section class="card col" style={{ flex: "2 1 560px", gap: "18px" }} aria-label="Course details">
          <form onSubmit={(e) => { e.preventDefault(); void check(); }}>
            <label for="src" style={{ display: "block", "font-weight": 600, "margin-bottom": "8px" }}>{src().field}</label>
            <div class="row" style={{ "align-items": "flex-start" }}>
              <Show when={src().id === "folder"} fallback={
                <textarea id="src" class="grow" rows={src().id === "archive" || src().id === "site" ? 1 : 2} value={input()} placeholder={src().example} onInput={(e) => setInput(e.currentTarget.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void check(); } }} />}>
                <input id="src" readOnly value={input()} placeholder="No folder chosen" />
              </Show>
              <Show when={src().id === "folder"} fallback={<button style={{ height: "46px" }} disabled={busy() || !input().trim()}>{busy() ? "Checking…" : "Check link"}</button>}>
                <button type="button" style={{ height: "46px" }} disabled={busy()} onClick={browse}>{busy() ? "Looking…" : "Choose folder"}</button>
              </Show>
            </div>
            <Show when={error()}><p role="alert" style={{ color: "#ffb09a", "margin-top": "10px" }}>{error()}</p></Show>
          </form>
          <Show when={src().id === "youtube" && !found()}><Key again={() => input().trim() && check()} /></Show>
          <Show when={found()} fallback={<dl class="soft" style={{ margin: 0, display: "grid", "grid-template-columns": "80px 1fr", gap: "6px 12px" }}><dt>Quality</dt><dd style={{ margin: 0, color: "var(--ink)" }}>{src().quality}</dd><dt>Offline</dt><dd style={{ margin: 0, color: "var(--ink)" }}>{src().offline}</dd></dl>}>{(f) => (
            <>
              <div class="row" style={{ gap: "20px", "align-items": "flex-start" }}>
                <div class="thumb" style={{ width: "224px", height: "126px" }}><Cover cover={cover()} /></div>
                <div class="grow col" style={{ gap: "10px" }}>
                  <label class="f">Course name<input value={title()} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
                  <p class="soft">{many(f().lessons.length, "lesson")}{total() ? `, ${span(total())}` : ""}{f().licence ? "" : f().canSave ? ". No licence stated." : ""}</p>
                  <Show when={f().licence}><p class="soft small text" style={{ "overflow-wrap": "anywhere" }}>Licence: {f().licence}</p></Show>
                  <Show when={f().note}><p class="small" style={{ color: "#ffc3a8" }}>{f().note}</p></Show>
                </div>
              </div>
              <Show when={f().source === "site"} fallback={
                <ol class="plain" style={{ "max-height": "150px", overflow: "auto" }}><For each={f().lessons.slice(0, 100)}>{(l, i) => <li><span class="grow cut">{i() + 1}. {l.title}</span><span class="soft">{l.duration ? span(l.duration) : ""}</span></li>}</For></ol>}>
                <label class="f">Lessons, one per line (you can add more later)<textarea rows={3} value={names()} onInput={(e) => setNames(e.currentTarget.value)} /></label>
              </Show>
              <div class="row wrap" style={{ gap: "10px" }}>
                <For each={arts}>{(a) => <button class="pick" aria-label={`Use the ${a} cover`} aria-pressed={cover() === `art:${a}`} onClick={() => { setCover(`art:${a}`); setCredit(null); }}><Cover cover={`art:${a}`} /></button>}</For>
                <button style={{ height: "46px" }} onClick={() => setPics(true)}>Find a picture on the web</button>
              </div>
              <div class="row wrap" style={{ "align-items": "flex-end" }}>
                <label class="f" style={{ flex: "1 1 160px" }}>Collection<input list="groups" value={group()} onInput={(e) => setGroup(e.currentTarget.value)} placeholder="Programming, Music…" /></label>
                <datalist id="groups"><For each={groups()}>{(g) => <option value={g} />}</For></datalist>
                <Show when={f().canSave}>
                  <label class="f" style={{ flex: "1 1 170px" }}>Save for offline<select value={save()} onChange={(e) => setSave(e.currentTarget.value)}><option value="0">Stream only</option><option value="3">First 3 lessons</option><option value="10000">All lessons</option></select></label>
                  <Show when={save() !== "0"}><label class="f" style={{ flex: "0 1 110px" }}>Quality<select value={quality()} onChange={(e) => setQuality(e.currentTarget.value)}><For each={["360p", "480p", "720p", "1080p"]}>{(x) => <option>{x}</option>}</For></select></label></Show>
                </Show>
                <button class="main" style={{ height: "46px", "margin-left": "auto" }} disabled={busy() || !title().trim() || (needsWord() && !allowed())} onClick={create}>Add to library</button>
              </div>
              <Show when={needsWord()}><label class="row"><input type="checkbox" checked={allowed()} onChange={(e) => setAllowed(e.currentTarget.checked)} />I'm allowed to keep a copy of these videos</label></Show>
            </>)}
          </Show>
        </section>
      </div>
      <Show when={pics()}><Pictures start={title()} close={() => setPics(false)} pick={(c, by) => { setCover(c); setCredit(by); setPics(false); }} /></Show>
    </main>
  );
}

export function Key(p: { again?: () => void }) {
  const [k, setK] = createSignal("");
  const [change, setChange] = createSignal(false);
  return (
    <Show when={!settings().hasKey || change()} fallback={<p class="soft small">Your YouTube key is saved{settings().keySecure ? "" : ", in the library file, since this computer's secure storage isn't available right now"}. <button class="link" style={{ height: "32px" }} onClick={() => setChange(true)}>Change it</button></p>}>
      <form class="col" style={{ gap: "10px" }} onSubmit={async (e) => { e.preventDefault(); if (await saveSetting("youtubeKey", k())) { setK(""); setChange(false); setSettings({ ...settings() }); say(settings().hasKey ? "Key saved." : "Key removed."); p.again?.(); } }}>
        <label class="f">YouTube key, for playlists and search<div class="row"><input type="password" autocomplete="off" value={k()} onInput={(e) => setK(e.currentTarget.value)} /><button style={{ height: "46px" }}>Save key</button></div></label>
        <p class="soft small">Single videos work without one. A key is free: create a project in Google Cloud, turn on "YouTube Data API v3", then make an API key. It's kept in this computer's own secure storage: Keychain on a Mac, Credential Manager on Windows. <button type="button" class="link" style={{ height: "28px", padding: 0 }} onClick={() => void openUrl("https://console.cloud.google.com/apis/library/youtube.googleapis.com")}>Open Google Cloud</button></p>
      </form>
    </Show>
  );
}

function Pictures(p: { start: string; close: () => void; pick: (cover: string, credit: string) => void }) {
  const [q, setQ] = createSignal(p.start);
  const [list, setList] = createSignal<Picture[] | null>(null);
  const [busy, setBusy] = createSignal(false);
  const find = async () => { setBusy(true); setList((await attempt<Picture[]>("pictures", { q: q() })) ?? list()); setBusy(false); };
  return (
    <Dialog title="Find a cover picture" close={p.close}>
      <form class="row" onSubmit={(e) => { e.preventDefault(); void find(); }}><input type="search" aria-label="What should the picture show?" value={q()} onInput={(e) => setQ(e.currentTarget.value)} /><button disabled={busy() || !q().trim()}>{busy() ? "Wait…" : "Search"}</button></form>
      <Show when={list()} fallback={<p class="soft">Pictures come from Openverse, a library of openly licensed images. The maker's name is kept with the course.</p>}>
        <div class="pics"><For each={list()!} fallback={<p class="soft">No pictures found. Try simpler words.</p>}>{(x) => <button disabled={busy()} title={`${x.title}, by ${x.credit}`} onClick={async () => { setBusy(true); const c = await attempt<string>("picture_save", { url: x.thumb }); setBusy(false); if (c) p.pick(c, x.credit); }}><img src={x.thumb} alt={x.title} loading="lazy" /></button>}</For></div>
      </Show>
    </Dialog>
  );
}

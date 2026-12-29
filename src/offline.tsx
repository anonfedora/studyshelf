import { listen } from "@tauri-apps/api/event";
import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { type Course, type Job, type Manifest, type Offline as Data, attempt, call, go, learner, many, perHour, say, saveSetting, settings, size } from "./api";
import { Bar, Cover, Dialog } from "./ui";

export function Offline() {
  const [d, { refetch }] = createResource(async () => {
    const [o, s] = await Promise.all([call<Data>("offline"), call<{ courses: Course[] }>("shelf", { learner: learner() })]);
    return { ...o, courses: s.courses.filter((k) => k.saved) };
  });
  const off = listen("downloads", () => void refetch());
  onCleanup(() => void off.then((f) => f()));
  const act = async (cmd: string, args: Record<string, unknown>) => { await attempt(cmd, args); void refetch(); };
  const s = () => d.latest!.storage;
  const part = (b: number) => `${(b / s().total) * 100}%`;
  const room = () => Math.max(0, Math.floor((s().free - settings().keepFree * 1e9) / perHour[settings().quality]));
  const word = (j: Job) => {
    const n = j.total ? `${size(j.done)} of ${size(j.total)}` : size(j.done);
    if (j.state === "failed") return j.error ?? "Stopped.";
    if (d.latest!.paused) return `Paused, ${n}, ${j.label}`;
    return j.state === "running" ? `${n}, ${j.label}` : `${j.error ?? "Waiting"}${j.total ? `, ${size(j.total)}` : ""}, ${j.label}`;
  };
  return (
    <main class="screen">
      <h1>Offline videos</h1>
      <Show when={d.latest}>
        <section aria-label="Storage">
          <div class="row wrap" style={{ "align-items": "baseline", "margin-bottom": "12px" }}><strong style={{ "font-size": "32px", "line-height": 1.1 }}>{s().courses ? size(s().courses) : "0 GB"} of courses</strong><span class="soft">{size(s().free)} free of {size(s().total)}</span></div>
          <div class="disk" role="img" aria-label={`${size(s().free)} free`}><div style={{ width: part(s().total - s().free - s().courses), background: "#5a5a63" }}>Other files</div><div style={{ width: part(s().courses), background: "var(--accent)", color: "var(--on)", "font-weight": 700, padding: s().courses / s().total > 0.06 ? undefined : 0 }}>{s().courses / s().total > 0.06 ? "Courses" : ""}</div><div>Free</div></div>
        </section>
        <div class="two">
          <section style={{ flex: "2 1 540px" }}>
            <div class="row" style={{ "min-height": "44px" }}><h2 class="grow">Saving now</h2><Show when={d.latest!.jobs.length}><button onClick={() => act("downloads_pause", { paused: !d.latest!.paused })}>{d.latest!.paused ? "Resume all" : "Pause all"}</button></Show></div>
            <Show when={d.latest!.jobs.length} fallback={<p class="soft">Nothing is being saved. Use the download button in a lesson, or a course's options in the library.</p>}>
              <For each={d.latest!.jobs}>{(j) => (
                <div class="item"><div class="thumb" style={{ width: "104px", height: "60px" }}><Cover cover={j.cover} /></div>
                  <div class="grow"><strong class="cut">{j.lesson}</strong><div class="row" style={{ margin: "7px 0 5px" }}><Bar value={j.total ? (j.done / j.total) * 100 : 0} label={j.lesson} dim={d.latest!.paused || j.state === "failed"} /></div><span class="small soft">{word(j)}</span></div>
                  <Show when={j.state === "failed"}><button onClick={() => act("download_retry", { id: j.id })}>Try again</button></Show>
                  <button class="link" aria-label={`Stop saving ${j.lesson}`} onClick={() => act("download_cancel", { id: j.id })}>Cancel</button></div>)}
              </For>
            </Show>
            <h2 style={{ margin: "22px 0 4px" }}>On this laptop</h2>
            <For each={d.latest!.courses} fallback={<p class="soft">Saved lessons are listed here. They play without internet.</p>}>{(k) => (
              <div class="item"><button class="hit grow" style={{ border: 0, "min-height": "52px" }} onClick={() => go({ at: "lesson", course: k.id })}><span class="grow"><strong class="cut">{k.title}</strong><span class="soft small">{many(k.saved, "lesson")}</span></span></button><span>{size(k.savedBytes)}</span><button class="link" aria-label={`Remove saved videos for ${k.title}`} onClick={() => act("saved_remove", { course: k.id })}>Remove</button></div>)}
            </For>
          </section>
          <section class="card" style={{ flex: "1 1 320px", "align-self": "flex-start" }} aria-label="Quality settings">
            <h2 style={{ "margin-bottom": "12px" }}>Quality for new videos</h2>
            <div style={{ display: "grid", "grid-template-columns": "repeat(4,1fr)", gap: "6px" }}><For each={["360p", "480p", "720p", "1080p"]}>{(q) => <button classList={{ light: settings().quality === q }} style={{ padding: 0 }} aria-pressed={settings().quality === q} onClick={() => void saveSetting("quality", q)}>{q}</button>}</For></div>
            <p style={{ margin: "12px 0 16px", color: "#d6d6db" }}>About {size(perHour[settings().quality])} an hour. Room for about {many(room(), "more hour")}.</p>
            <label class="line"><span class="grow">Remove saved videos once everyone who started them has finished</span><input type="checkbox" checked={settings().autoRemove} onChange={(e) => void saveSetting("autoRemove", String(e.currentTarget.checked))} /></label>
            <label class="line"><span class="grow">Always keep free</span><select style={{ width: "110px" }} value={String(settings().keepFree)} onChange={(e) => void saveSetting("keepFree", e.currentTarget.value)}><For each={["2", "5", "10", "20", "50"]}>{(g) => <option value={g}>{g} GB</option>}</For></select></label>
          </section>
        </div>
        <Backup />
      </Show>
    </main>
  );
}

function Backup() {
  const [manifest, setManifest] = createSignal<Manifest | null>(null);
  const [busy, setBusy] = createSignal(false);
  const run = async <T,>(f: () => Promise<T | undefined>) => {
    setBusy(true);
    const r = await f();
    setBusy(false);
    return r;
  };
  const exportLibrary = () => void run(async () => {
    const saved = await attempt<number | null>("library_export");
    if (saved) say(`Library saved. ${size(saved)} of saved video was left out, since it can always be saved again.`);
    else if (saved === 0) say("Library saved.");
  });
  const pick = () => void run(async () => setManifest((await attempt<Manifest | null>("library_import_pick")) ?? null));
  const cancel = () => { setManifest(null); void attempt("library_import_cancel"); };
  const confirmImport = () => void run(async () => {
    if ((await attempt("library_import_confirm")) !== undefined) location.reload();
  });
  return (
    <section class="card" aria-label="Export and import">
      <h2 style={{ "margin-bottom": "12px" }}>Your library</h2>
      <p class="soft small" style={{ "margin-bottom": "14px" }}>Save everything here &ndash; courses, progress, notes, decks and cards &ndash; to one file, or bring one in from another computer. Saved videos and your AI or YouTube key aren&rsquo;t included.</p>
      <div class="row wrap"><button disabled={busy()} onClick={exportLibrary}>Export library</button><button disabled={busy()} onClick={pick}>Import library</button></div>
      <Show when={manifest()}>{(m) => (
        <Dialog title="Import this library?" close={cancel}>
          <p>This file has {many(m().courses, "course")}, {many(m().decks, "deck")} and {many(m().docs, "note")}.</p>
          <p class="soft small">Everything here now will be backed up first, in case anything goes wrong. Saved videos will need to be saved again, and a folder course will need to be pointed at its folder again.</p>
          <div class="row"><span class="grow" /><button onClick={cancel}>Cancel</button><button class="main" disabled={busy()} onClick={confirmImport}>{busy() ? "Importing…" : "Import"}</button></div>
        </Dialog>
      )}</Show>
    </section>
  );
}

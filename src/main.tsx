import { ErrorBoundary, For, Match, Show, Switch, createSignal, onMount } from "solid-js";
import { render } from "solid-js/web";
import { type Learner, type Route, type Settings, call, go, learners, pickLearner, recall, route, say, setBase, setLearners, setSettings, toast } from "./api";
import { Add } from "./add";
import { LessonScreen } from "./lesson";
import { Library } from "./library";
import { Make } from "./make";
import { Notes } from "./notes";
import { Offline } from "./offline";
import { Practice } from "./practice";
import { Progress } from "./progress";
import { Search } from "./search";
import { Snap } from "./snap";
import { Empty, Icon, type paths } from "./ui";
import "./style.css";

// Older WKWebView builds (pre-Safari 17.4) don't have Promise.withResolvers, which
// pdfjs-dist calls as soon as a PDF is opened. Polyfill it so PDF upload doesn't
// crash with "undefined is not a function" on those machines.
if (!("withResolvers" in Promise)) {
  (Promise as unknown as { withResolvers: <T>() => { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } }).withResolvers = <T,>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
}

const menu: [keyof typeof paths, string, Route["at"]][] = [
  ["library", "Library", "library"], ["search", "Search", "search"], ["add", "Add", "add"],
  ["notes", "Notes", "notes"], ["practice", "Practice", "practice"], ["progress", "Progress", "progress"], ["offline", "Offline", "offline"],
];

function App() {
  const [ready, setReady] = createSignal(false);
  const [failed, setFailed] = createSignal("");
  onMount(async () => {
    try {
      const b = await call<{ base: string; learners: Learner[]; settings: Settings }>("boot");
      setBase(b.base);
      setLearners(b.learners);
      setSettings(b.settings);
      const last = Number(recall("learner"));
      pickLearner(learners().some((l) => l.id === last) ? last : b.learners[0].id);
      setReady(true);
    } catch (err) {
      setFailed(String(err));
    }
  });
  const here = () => ({ lesson: "library", snap: "notes", make: "practice" } as Record<string, string>)[route().at] ?? route().at;
  return (
    <div class="app">
      <nav class="rail" aria-label="Main menu">
        <For each={menu}>{([icon, name, at]) => <button aria-current={here() === at ? "page" : undefined} onClick={() => go({ at } as Route)}><Icon name={icon} />{name}</button>}</For>
      </nav>
      <Show when={!failed()} fallback={<Empty title="StudyShelf couldn't open your library" text={failed()} />}>
        <Show when={ready()}>
          {/* If one screen breaks, the rest of the app keeps working. */}
          <ErrorBoundary fallback={(err, reset) => <Empty title="This screen ran into a problem" text={String(err)}><button class="main" onClick={() => { go({ at: "library" }); reset(); }}>Back to library</button></Empty>}>
            <Switch>
              <Match when={route().at === "library"}><Library /></Match>
              <Match when={route().at === "search"}><Search /></Match>
              <Match when={route().at === "add" && (route() as Extract<Route, { at: "add" }>)} keyed>{(r) => <Add source={r.source} url={r.url} />}</Match>
              <Match when={route().at === "practice" && (route() as Extract<Route, { at: "practice" }>)} keyed>{(r) => <Practice {...r} />}</Match>
              <Match when={route().at === "notes" && (route() as Extract<Route, { at: "notes" }>)} keyed>{(r) => <Notes doc={r.doc} page={r.page} />}</Match>
              <Match when={route().at === "snap" && (route() as Extract<Route, { at: "snap" }>)} keyed>{(r) => <Snap lesson={r.lesson} course={r.course} />}</Match>
              <Match when={route().at === "make" && (route() as Extract<Route, { at: "make" }>)} keyed>{(r) => <Make doc={r.doc} text={r.text} title={r.title} want={r.want} />}</Match>
              <Match when={route().at === "progress"}><Progress /></Match>
              <Match when={route().at === "offline"}><Offline /></Match>
              <Match when={route().at === "lesson" && (route() as Extract<Route, { at: "lesson" }>)} keyed>{(r) => <LessonScreen course={r.course} lesson={r.lesson} time={r.time} />}</Match>
            </Switch>
          </ErrorBoundary>
        </Show>
      </Show>
      <div aria-live="polite"><Show when={toast()}>{(t) => <div class="toast" classList={{ bad: t().bad }}>{t().text}</div>}</Show></div>
    </div>
  );
}

window.addEventListener("unhandledrejection", (e) => { e.preventDefault(); say(String(e.reason?.message ?? e.reason), true); });
// Right-clicking a web page menu ("Reload", "Back") makes no sense in an app; keep it for text boxes.
window.addEventListener("contextmenu", (e) => { if (!(e.target as HTMLElement).closest("input,textarea,.text")) e.preventDefault(); });
// Dropping a file must not replace the app with that file.
for (const t of ["dragover", "drop"]) window.addEventListener(t, (e) => e.preventDefault());


render(() => <App />, document.getElementById("app")!);

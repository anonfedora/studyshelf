import { For, Show, createMemo, createResource, createSignal, onCleanup } from "solid-js";
import { type Question, attempt, call, clock, go, learner, many, recall, remember } from "./api";
import { isMaths } from "./maths";
import { Answer, Picture, Rich } from "./rich";
import { gapRight } from "./study";
import { Bar, Chips, Empty } from "./ui";

export type QuizProps = { title: string; lesson?: number; course?: number; deck?: number; mode?: string; write?: (list: () => Question[], set: (q: Question[]) => void) => unknown };
type Limit = "No limit" | "Whole quiz" | "Each question";
type Rules = { limit: Limit; minutes: number; seconds: number; show: "After each one" | "At the end"; mix: boolean };
type Reply = { pick: number | null; typed: string; checked: boolean; late: boolean };

const start: Rules = { limit: "No limit", minutes: 0, seconds: 30, show: "After each one", mix: false };
const saved = (): Rules => { try { return { ...start, ...JSON.parse(recall("quiz") ?? "{}"), minutes: 0 }; } catch { return start; } };
const shuffle = <T,>(l: T[]) => { const a = [...l]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const good = (q: Question, r: Reply) => (q.kind === "gap" ? gapRight(r.typed, q.options) : r.pick === q.answer);
const given = (q: Question, r: Reply) => (q.kind === "gap" ? !!r.typed.trim() : r.pick !== null);

export function Quiz(p: QuizProps) {
  const load = () => (p.mode === "mixed" ? call<Question[]>("questions_mixed", { learner: learner() })
    : p.mode === "mistakes" ? call<Question[]>("questions_mistakes", { learner: learner() })
    : call<Question[]>("questions", { learner: learner(), lesson: p.lesson ?? null, deck: p.deck ?? null }));
  const [list, { mutate, refetch }] = createResource(load);
  const [rules, setRules] = createSignal(saved());
  const [phase, setPhase] = createSignal<"setup" | "run" | "done">("setup");
  const [qs, setQs] = createSignal<Question[]>([]);
  const [replies, setReplies] = createSignal<Reply[]>([]);
  const [i, setI] = createSignal(0);
  const [write, setWrite] = createSignal(false);
  const [now, setNow] = createSignal(0);
  const [ends, setEnds] = createSignal(0);
  const [sure, setSure] = createSignal(false);
  const [used, setUsed] = createSignal(0);
  let began = 0, timer = 0;
  const n = () => qs().length, q = () => qs()[i()], r = () => replies()[i()];
  const atEnd = () => rules().show === "At the end";
  const minutes = () => rules().minutes || Math.max(1, list.latest?.length ?? 1);
  const change = (x: Partial<Rules>) => { setRules({ ...rules(), ...x }); remember("quiz", JSON.stringify(rules())); };
  const left = () => Math.max(0, Math.ceil((ends() - now()) / 1000));
  const low = () => left() <= (rules().limit === "Whole quiz" ? Math.min(60, minutes() * 12) : 5);
  onCleanup(() => clearInterval(timer));

  // The clock compares real times, so it stays right if the laptop sleeps or the window is hidden.
  const tick = () => {
    setNow(Date.now());
    if (phase() !== "run" || !ends() || Date.now() < ends()) return;
    if (rules().limit === "Whole quiz") return finish(true);
    if (atEnd()) { put({ late: true }); move(1); } else settle(true);
  };
  const clockOn = (ms: number) => { clearInterval(timer); setNow(Date.now()); setEnds(ms ? Date.now() + ms : 0); if (ms) timer = window.setInterval(tick, 200); };
  const perQuestion = () => { if (rules().limit === "Each question") clockOn(rules().seconds * 1000); };
  const begin = () => {
    const l = rules().mix ? shuffle(list.latest!) : [...list.latest!];
    setQs(l);
    setReplies(l.map(() => ({ pick: null, typed: "", checked: false, late: false })));
    setI(0); setSure(false); setPhase("run");
    began = Date.now();
    clockOn(rules().limit === "Whole quiz" ? minutes() * 60_000 : 0);
    perQuestion();
  };
  const put = (x: Partial<Reply>) => setReplies(replies().map((y, k) => (k === i() ? { ...y, ...x } : y)));
  const save = (l: [number, boolean][]) => { if (l.length) void attempt("answers_add", { learner: learner(), list: l }); };
  /** Marks the question on screen and shows the answer. */
  const settle = (late = false) => {
    if (r().checked || (!late && !given(q(), r()))) return;
    put({ checked: true, late: late && !given(q(), r()) });
    save([[q().id, good(q(), r())]]);
    if (rules().limit === "Each question") clockOn(0);
  };
  const move = (by: number) => { if (i() + by >= n()) return finish(); setI(i() + by); setSure(false); perQuestion(); };
  function finish(late = false) {
    clearInterval(timer);
    setEnds(0);
    setUsed(Math.round((Date.now() - began) / 1000));
    // A quiz marked at the end counts blanks as wrong, like a real test. When time runs out, so does any quiz.
    const rest = qs().flatMap((x, k) => (replies()[k].checked ? [] : atEnd() || late || given(x, replies()[k]) ? [[x.id, given(x, replies()[k]) && good(x, replies()[k])] as [number, boolean]] : []));
    save(rest);
    setReplies(replies().map((y) => ({ ...y, checked: true })));
    setLate(late);
    setPhase("done");
  }
  const [late, setLate] = createSignal(false);
  const score = createMemo(() => (phase() === "done" ? qs().filter((x, k) => given(x, replies()[k]) && good(x, replies()[k])).length : 0));
  const main = () => { if (atEnd()) return i() + 1 === n() && replies().some((y, k) => !given(qs()[k], y)) && !sure() ? setSure(true) : move(1); if (r().checked) move(1); else settle(); };
  const back = () => (p.lesson ? go({ at: "lesson", course: p.course!, lesson: p.lesson }) : go({ at: "practice" }));
  const see = (x: Question) => (
    <Show when={x.docId} fallback={<Show when={p.lesson}><button type="button" class="link" style={{ padding: 0 }} onClick={() => go({ at: "lesson", course: p.course!, lesson: p.lesson, time: x.at ?? undefined })}>{x.at !== null ? `Watch this part again at ${clock(x.at)}` : "Watch the lesson again"}</button></Show>}>
      <button type="button" class="link" style={{ padding: 0 }} onClick={() => go({ at: "notes", doc: x.docId!, page: x.page ?? undefined })}>{x.page ? `See page ${x.page} of the note` : "See the note"}</button>
    </Show>);

  return (
    <main class="screen">
      <header class="row wrap">
        <h1 class="grow cut">{p.title}</h1>
        <Show when={phase() === "run"}>
          <Show when={ends()}><strong class="clock" classList={{ low: low() }} role="timer" aria-label={`${left()} seconds left`}>{clock(left())}</strong><span class="hush" aria-live="assertive">{[60, 10].includes(left()) ? `${left()} seconds left` : ""}</span></Show>
          <span class="soft">Question {i() + 1} of {n()}</span><div class="row" style={{ width: "150px" }}><Bar value={((i() + (r()?.checked ? 1 : 0)) / n()) * 100} label="Questions answered" /></div>
        </Show>
        <Show when={p.write && list.latest?.length && phase() !== "run"}><button class="ghost" onClick={() => { setWrite(!write()); setPhase("setup"); }}>{write() ? "Back to quiz" : "Edit questions"}</button></Show>
        <button class="ghost" onClick={back}>{phase() === "run" ? "Leave quiz" : "Close"}</button>
      </header>
      <Show when={list.latest}>
        <Show when={list.latest!.length && !write()} fallback={p.write ? (p.write(() => list.latest!, mutate) as never) : <Empty title="No questions here yet" text="Make some from a PDF or your notes." />}>
          <Show when={phase() === "setup"}>
            <form class="setup" onSubmit={(e) => { e.preventDefault(); begin(); }}>
              <h2>{many(list.latest!.length, "question")}</h2>
              <fieldset><legend>Time limit</legend><div class="row wrap" style={{ gap: "8px" }}><Chips items={["No limit", "Whole quiz", "Each question"] as const} value={rules().limit} pick={(limit) => change({ limit })} /></div>
                <Show when={rules().limit === "Whole quiz"}><label class="row"><input type="number" min="1" max="240" value={minutes()} onInput={(e) => setRules({ ...rules(), minutes: Math.min(240, Math.max(0, Math.floor(+e.currentTarget.value))) })} />minutes for all of it</label></Show>
                <Show when={rules().limit === "Each question"}><label class="row"><input type="number" min="5" max="900" value={rules().seconds} onChange={(e) => change({ seconds: Math.min(900, Math.max(5, Math.floor(+e.currentTarget.value) || 30)) })} />seconds for each one</label></Show>
              </fieldset>
              <fieldset><legend>Show answers</legend><div class="row wrap" style={{ gap: "8px" }}><Chips items={["After each one", "At the end"] as const} value={rules().show} pick={(show) => change({ show })} /></div><p class="soft">{atEnd() ? "Like a real test: you can go back and change answers until you hand it in." : "You see if you were right straight away."}</p></fieldset>
              <label class="row"><input type="checkbox" checked={rules().mix} onChange={(e) => change({ mix: e.currentTarget.checked })} />Mix the order of the questions</label>
              <button class="main" style={{ height: "54px", "font-size": "17px" }}>Start quiz</button>
            </form>
          </Show>
          <Show when={phase() === "run" && q()} keyed>{(x) => (
            <form class="col grow" style={{ gap: "18px" }} onSubmit={(e) => { e.preventDefault(); main(); }}>
              <div class={x.code || x.picture ? "two" : "solo"}>
                <section class="col" style={{ flex: "1 1 0", gap: "18px" }}>
                  <Show when={x.kind === "gap"} fallback={<h2 class="text ask" classList={{ big: !x.code && !x.picture }}><Rich text={x.prompt} /></h2>}>
                    <p class="text gapline" classList={{ less: !!x.picture || !!x.code }}><Rich text={x.prompt.split("___")[0]} /><input class="gap" classList={{ ok: r().checked && good(x, r()), no: r().checked && !good(x, r()) }} aria-label="Missing word" autocomplete="off" autocapitalize="off" spellcheck={false} readOnly={r().checked} value={r().typed} onInput={(e) => put({ typed: e.currentTarget.value })} ref={(el) => queueMicrotask(() => el.focus())} /><Rich text={x.prompt.split("___").slice(1).join("___")} /></p>
                    <Show when={x.options.some(isMaths)}><Keys add={(t) => put({ typed: r().typed + t })} off={r().checked} typed={r().typed} /></Show>
                  </Show>
                  <Show when={x.picture}><Picture name={(r().checked && x.pictureAfter) || x.picture!} /></Show>
                  <Show when={x.code}><div class="card row grow"><pre class="grow text">{x.code}</pre></div></Show>
                </section>
                <section class="col" style={{ flex: "1 1 0", gap: "12px" }} aria-label="Answers">
                  <Show when={x.kind !== "gap"}><div class={x.code || x.picture ? "col" : "answers"} style={{ gap: "12px" }}><For each={x.options}>{(o, k) => {
                    const ok = () => r().checked && k() === x.answer, no = () => r().checked && r().pick === k() && !ok();
                    return <button type="button" class="ans" classList={{ ok: ok(), no: no() }} aria-pressed={r().pick === k()} onClick={() => !r().checked && put({ pick: k() })}><span class="grow"><Rich text={o} /></span><strong>{ok() ? "Correct" : no() ? "Not this one" : ""}</strong></button>;
                  }}</For></div></Show>
                  <div aria-live="polite" class="grow" style={{ "min-height": "84px", padding: "6px 4px" }}><Show when={r().checked}><strong style={{ "font-size": "20px" }}>{good(x, r()) ? "That's right" : r().late ? "Time's up" : "Not quite"}</strong><Show when={x.kind === "gap" && r().typed.trim() !== x.options[0]}><p>The answer is <strong><Answer text={x.options[0]} /></strong>.</p></Show><p style={{ color: "#d0d0d6", "margin-top": "4px" }}><Rich text={x.why} /></p></Show>
                    <Show when={sure()}><strong style={{ "font-size": "20px" }}>{many(replies().filter((y, k) => !given(qs()[k], y)).length, "question")} not answered</strong><p>Hand it in anyway, or go back. Blanks count as wrong.</p></Show></div>
                </section>
              </div>
              <div class="row" style={{ "margin-top": "auto" }}>
                <span class="grow"><Show when={!atEnd()}>{see(x)}</Show><Show when={atEnd() && rules().limit !== "Each question" && i() > 0}><button type="button" onClick={() => { setI(i() - 1); setSure(false); }}>Back</button></Show></span>
                <Show when={!r().checked && !atEnd()}><button type="button" onClick={() => move(1)}>Skip</button></Show>
                <button class="main" disabled={!atEnd() && !r().checked && !given(x, r())}>{atEnd() ? (i() + 1 < n() ? "Next" : "Hand in") : !r().checked ? "Check answer" : i() + 1 === n() ? "See result" : "Next question"}</button>
              </div>
            </form>)}
          </Show>
          <Show when={phase() === "done"}>
            <section class="result"><div class="row wrap" style={{ gap: "10px 20px" }}><h2>{score()} of {n()} right</h2><p class="soft grow">{late() ? "Time ran out, so it was handed in for you." : `You took ${clock(used())}.`}</p><button onClick={back}>{p.lesson ? "Back to the lesson" : "Back to practice"}</button><button class="main" onClick={async () => { if (p.mode === "mixed" || p.mode === "mistakes") await refetch(); begin(); }}>Practise again</button></div>
              <For each={qs()}>{(x, k) => { const y = replies()[k()], ok = given(x, y) && good(x, y); return (
                <div class="marked" classList={{ ok }}><span aria-hidden="true">{ok ? "✓" : "✕"}</span><div class="grow"><strong class="text"><Rich text={x.prompt.replace("___", "____")} /></strong>
                  <p class="text"><Show when={given(x, y)} fallback={<span class="soft">Not answered. </span>}>{ok ? "Your answer: " : "You said: "}{x.kind === "gap" ? <Answer text={y.typed} /> : <Rich text={x.options[y.pick!]} />}{". "}</Show><Show when={!ok}>Right answer: <strong style={{ "font-size": "inherit" }}>{x.kind === "gap" ? <Answer text={x.options[0]} /> : <Rich text={x.options[x.answer]} />}</strong>. </Show><Rich text={x.why} /></p>{see(x)}</div>
                  <Show when={x.pictureAfter ?? x.picture}>{(n) => <Picture name={n()} small />}</Show></div>); }}</For>
            </section>
          </Show>
        </Show>
      </Show>
    </main>
  );
}

/** Symbols that are hard to find on a keyboard, with what's been typed drawn as a formula. */
function Keys(p: { add: (t: string) => void; off: boolean; typed: string }) {
  return (
    <div class="row wrap" style={{ gap: "6px" }}>
      <For each={["²", "³", "^", "√", "π", "±", "≤", "≥", "°", "→"]}>{(k) => <button type="button" class="square" tabIndex={-1} disabled={p.off} aria-label={`Type ${k}`} onMouseDown={(e) => e.preventDefault()} onClick={() => p.add(k)}>{k}</button>}</For>
      <span class="typed" aria-hidden="true"><Answer text={p.typed} /></span>
    </div>
  );
}

import { PictureField, type Pics } from "./picture";
import { Quiz } from "./quiz";
import { Answer, Picture, Preview, Rich } from "./rich";
import { For, Match, Show, Switch, createResource, createSignal, onCleanup, onMount } from "solid-js";
import { base, type Card, type Deck, type NextExercise, type Practice as Row, type Question, type SkillMoved, type TopicOverview, attempt, call, go, learner, many, say } from "./api";
import { type Asked, good, given, kindName, parseCards, parseSet } from "./study";
import { Bar, Chips, Cover, Empty } from "./ui";

type P = { lesson?: number; title?: string; course?: number; deck?: number; mode?: "quiz" | "cards" | "edit" | "mixed" | "mistakes" | "skills" | "due"; write?: boolean };

export function Practice(p: P) {
  return (
    <Switch fallback={<Hub />}>
      <Match when={p.write}><NewDeck /></Match>
      <Match when={p.mode === "due" || p.mode === "cards"}><Cards deck={p.deck} title={p.title ?? "Review"} /></Match>
      <Match when={p.mode === "mixed"}><Quiz mode="mixed" title="Mixed quiz" /></Match>
      <Match when={p.mode === "mistakes"}><Quiz mode="mistakes" title="Mistakes" /></Match>
      <Match when={p.mode === "skills"}><SkillsPractice deck={p.deck!} title={p.title!} /></Match>
      <Match when={p.mode === "edit"}><DeckEdit deck={p.deck!} title={p.title!} /></Match>
      <Match when={p.lesson || p.deck}><Quiz lesson={p.lesson} course={p.course} deck={p.deck} title={p.title ?? "Exercises"} write={p.lesson ? (list, set) => <Write lesson={p.lesson} list={list()} set={set} /> : undefined} /></Match>
    </Switch>
  );
}

function Hub() {
  const [data] = createResource(learner, async (id) => {
    const [decks, lessons, mistakes] = await Promise.all([call<Deck[]>("decks", { learner: id }), call<Row[]>("practice", { learner: id }), call<number>("mistakes_count", { learner: id })]);
    return { decks, lessons, mistakes };
  });
  const [show, setShow] = createSignal<"All" | "Flashcards" | "Quizzes">("All");
  const due = () => data.latest!.decks.reduce((a, d) => a + d.due, 0);
  const dueDecks = () => data.latest!.decks.filter((d) => d.due);
  const quizzes = () => data.latest!.lessons.length + data.latest!.decks.filter((d) => d.questions).length;
  const first = () => dueDecks()[0]?.cover ?? data.latest!.decks[0]?.cover ?? data.latest!.lessons[0]?.cover ?? "art:leaf";
  return (
    <main class="screen">
      <header class="row wrap" style={{ gap: "10px" }}><h1 class="grow">Practice</h1><button onClick={() => go({ at: "practice", write: true })}>Write my own</button><button class="main" onClick={() => go({ at: "make" })}>Make from PDF or notes</button></header>
      <Show when={data.latest}>
        <Show when={data.latest!.decks.length || data.latest!.lessons.length} fallback={<Empty title="Nothing to practise yet" text="Turn a PDF or your notes into flashcards and quizzes, or write your own questions."><button class="main" onClick={() => go({ at: "make" })}>Make from PDF or notes</button></Empty>}>
          <section class="hero" style={{ height: "240px" }} aria-label="Due today">
            <div class="pic" style={{ flex: "0 1 470px" }}><Cover cover={first()} /></div>
            <div class="col"><h2 style={{ "font-size": "34px" }}>{due() ? `${many(due(), "card")} to review today` : "No cards due today"}</h2>
              <p class="soft" style={{ "margin-bottom": "10px" }}>{due() ? `From ${many(dueDecks().length, "deck")}. Cards you find hard come back sooner.` : "Cards you find hard come back sooner. A quiz keeps the rest fresh."}</p>
              <div class="row wrap"><Show when={due()}><button class="main" onClick={() => go({ at: "practice", mode: "due" })}>Start review</button></Show><Show when={quizzes()}><button onClick={() => go({ at: "practice", mode: "mixed" })}>Mixed quiz</button></Show><Show when={data.latest!.mistakes}><button onClick={() => go({ at: "practice", mode: "mistakes" })}>{many(data.latest!.mistakes, "mistake")} to fix</button></Show></div></div>
          </section>
          <div class="row wrap" style={{ gap: "8px" }}><Chips items={["All", "Flashcards", "Quizzes"] as const} value={show()} pick={setShow} /></div>
          <section class="decks">
            <For each={data.latest!.decks.filter((d) => show() === "All" || (show() === "Flashcards" ? d.cards : d.questions))}>{(d) => (
              <div class="item" style={{ "min-height": "84px" }}><div class="thumb" style={{ width: "104px", height: "60px" }}><Cover cover={d.cover} /></div>
                <button class="hit grow" style={{ border: 0 }} aria-label={`Open ${d.title}`} onClick={() => go({ at: "practice", deck: d.id, title: d.title, mode: "edit" })}><span class="grow"><strong class="cut">{d.title}</strong><span class="soft small cut">{[d.cards ? `${many(d.cards, "card")}${d.due ? `, ${d.due} due` : ""}` : "", d.questions ? (d.answered ? `${d.right} of ${d.questions} right` : many(d.questions, "question")) : ""].filter(Boolean).join(", ") || "Empty"}</span></span></button>
                <Show when={d.cards && show() !== "Quizzes"}><button onClick={() => go({ at: "practice", deck: d.id, title: d.title, mode: "cards" })}>Cards</button></Show>
                <Show when={d.hasUnits && show() !== "Flashcards"} fallback={<Show when={d.questions && show() !== "Flashcards"}><button onClick={() => go({ at: "practice", deck: d.id, title: d.title, mode: "quiz" })}>Quiz</button></Show>}>
                  <button class="main" onClick={() => go({ at: "practice", deck: d.id, title: d.title, mode: "skills" })}>Skills</button>
                </Show></div>)}
            </For>
            <Show when={show() !== "Flashcards"}><For each={data.latest!.lessons}>{(r) => (
              <div class="item" style={{ "min-height": "84px" }}><div class="thumb" style={{ width: "104px", height: "60px" }}><Cover cover={r.cover} /></div><div class="grow"><strong class="cut">{r.lesson}</strong><span class="soft small cut">{r.course}, {r.answered ? `${r.right} of ${r.questions} right` : many(r.questions, "question")}</span></div>
                <button onClick={() => go({ at: "practice", lesson: r.lessonId, title: r.lesson, course: r.courseId })}>Quiz</button></div>)}
            </For></Show>
          </section>
        </Show>
      </Show>
    </main>
  );
}

/** One exercise at a time, always from whichever skill needs it most, until every skill in
 * the topic is mastered. */
function SkillsPractice(p: { deck: number; title: string }) {
  const [overview, { refetch: refetchOverview }] = createResource(() => call<TopicOverview>("topic_overview", { learner: learner(), deck: p.deck }));
  const [x, setX] = createSignal<NextExercise | null | undefined>(undefined);
  const [pick, setPick] = createSignal<number | null>(null);
  const [typed, setTyped] = createSignal("");
  const [checked, setChecked] = createSignal(false);
  const [moved, setMoved] = createSignal<SkillMoved | null>(null);
  const r = () => ({ pick: pick(), typed: typed() });

  const next = async () => {
    setX(await call<NextExercise | null>("topic_next", { learner: learner(), deck: p.deck }));
    setPick(null); setTyped(""); setChecked(false); setMoved(null);
  };
  onMount(next);

  const submit = async () => {
    const e = x();
    if (!e) return;
    if (!checked()) {
      setChecked(true);
      const m = await attempt<SkillMoved>("skill_answer", { learner: learner(), question: e.question.id, correct: good(e.question, r()) });
      if (m) { setMoved(m); void refetchOverview(); }
    } else {
      void next();
    }
  };

  const totals = () => {
    const skills = overview.latest?.units.flatMap((u) => u.skills) ?? [];
    return { done: skills.filter((s) => s.mastered).length, total: skills.length };
  };

  return (
    <main class="screen">
      <header class="row">
        <h1 class="grow cut">{p.title}</h1>
        <Show when={overview.latest && totals().total}><span class="soft">{totals().done} of {many(totals().total, "skill")} mastered</span><div class="row" style={{ width: "160px" }}><Bar value={(totals().done / totals().total) * 100} label="Skills mastered" /></div></Show>
        <button class="ghost" onClick={() => go({ at: "practice" })}>Close</button>
      </header>
      <Show when={x() !== undefined} fallback={<p class="soft">Loading…</p>}>
        <Show when={x()} keyed fallback={<Empty title="Every skill here is mastered" text="Nothing left to practise right now."><button class="main" onClick={() => go({ at: "practice" })}>Back to practice</button></Empty>}>{(e) => {
          const q = e.question;
          return (
            <form class="col grow" style={{ gap: "18px" }} onSubmit={(ev) => { ev.preventDefault(); void submit(); }}>
              <span class="soft small">{e.skill}</span>
              <Show when={q.kind === "gap"} fallback={<h2 class="text ask big"><Rich text={q.prompt} /></h2>}>
                <p class="text gapline"><Rich text={q.prompt.split("___")[0]} /><input class="gap" classList={{ ok: checked() && good(q, r()), no: checked() && !good(q, r()) }} aria-label="Missing word" autocomplete="off" autocapitalize="off" spellcheck={false} readOnly={checked()} value={typed()} onInput={(ev) => setTyped(ev.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} /><Rich text={q.prompt.split("___").slice(1).join("___")} /></p>
              </Show>
              <Show when={q.kind !== "gap"}><div class="answers"><For each={q.options}>{(o, i) => {
                const ok = () => checked() && i() === q.answer, no = () => checked() && pick() === i() && !ok();
                return <button type="button" class="ans" classList={{ ok: ok(), no: no() }} aria-pressed={pick() === i()} onClick={() => !checked() && setPick(i())}><span class="grow"><Rich text={o} /></span><strong>{ok() ? "Correct" : no() ? "Not this one" : ""}</strong></button>;
              }}</For></div></Show>
              <div aria-live="polite" class="grow" style={{ "min-height": "70px" }}>
                <Show when={checked()}>
                  <strong style={{ "font-size": "20px" }}>{good(q, r()) ? "That's right" : "Not quite"}</strong>
                  <Show when={q.kind === "gap" && typed().trim() !== q.options[0]}><p>The answer is <strong><Answer text={q.options[0]} /></strong>.</p></Show>
                  <p style={{ color: "#d0d0d6", "margin-top": "4px" }}><Rich text={q.why} /></p>
                  <Show when={moved()?.stuck}><p class="soft">Two wrong in a row — worth another look at the explanation above before the next one.</p></Show>
                </Show>
              </div>
              <div class="row" style={{ "margin-top": "auto" }}><span class="grow" /><button class="main" disabled={!checked() && !given(q, r())}>{checked() ? "Next" : "Check answer"}</button></div>
            </form>
          );
        }}</Show>
      </Show>
    </main>
  );
}

const inDays = (d: number) => (d === 0 ? "In this round" : d === 1 ? "Tomorrow" : d < 14 ? `In ${d} days` : d < 60 ? `In ${Math.round(d / 7)} weeks` : `In ${Math.round(d / 30)} months`);

export function Cards(p: { deck?: number; title: string }) {
  const [every, setEvery] = createSignal(false);
  const [first] = createResource(() => ({ e: every() }), ({ e }) => call<Card[]>("cards", { learner: learner(), deck: p.deck ?? null, every: e }).then((c) => { setQueue(c); setTotal(c.length); setDone(0); return c; }));
  const [queue, setQueue] = createSignal<Card[]>([]);
  const [total, setTotal] = createSignal(0);
  const [done, setDone] = createSignal(0);
  const [back, setBack] = createSignal(false);
  const c = () => queue()[0];
  // A covered picture turns to its uncovered copy; a plain one stays in view with the answer.
  const side = () => (back() ? { text: c()!.back, pic: c()!.pictureAfter ?? c()!.picture } : { text: c()!.front, pic: c()!.picture });
  const rate = async (r: number) => {
    const x = c();
    if (!x) return;
    setBack(false);
    // "Again" goes to the end of this round; the others are finished for today.
    setQueue(r === 0 ? [...queue().slice(1), x] : queue().slice(1));
    if (r) setDone(done() + 1);
    await attempt("card_rate", { learner: learner(), card: x.id, rating: r });
  };
  const keys = (e: KeyboardEvent) => {
    if (!c() || e.ctrlKey || e.metaKey || (e.target as HTMLElement).closest("input,textarea")) return;
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); setBack(!back()); }
    else if (back() && "1234".includes(e.key)) void rate(Number(e.key) - 1);
  };
  onMount(() => window.addEventListener("keydown", keys));
  onCleanup(() => window.removeEventListener("keydown", keys));
  return (
    <main class="screen">
      <header class="row"><h1 class="grow cut">{p.deck ? p.title : c()?.deck ?? "Review"}</h1><Show when={c()}><span class="soft">{queue().length} left</span><div class="row" style={{ width: "200px" }}><Bar value={(done() / total()) * 100} label="Cards done" /></div></Show><button class="ghost" onClick={() => go({ at: "practice" })}>Close</button></header>
      <Show when={!first.loading}>
        <Show when={c()} keyed={false} fallback={
          <Empty title={done() ? `${many(done(), "card")} done` : "Nothing due right now"} text="Each card comes back when it's worth seeing again."><button class="main" onClick={() => go({ at: "practice" })}>Back to practice</button><Show when={p.deck && !done()}><button onClick={() => setEvery(true)}>Go through all cards anyway</button></Show></Empty>}>
          <div class="deck"><button class="face1" classList={{ back: back() }} aria-label="Turn the card over" onClick={() => setBack(!back())}><span>{back() ? "Answer" : "Question"}</span><Show when={side().pic}>{(n) => <img src={`${base()}/photo/${n()}`} alt={back() ? "Picture on the answer side" : "Picture on the question side"} />}</Show><Show when={side().text}><strong style={{ "font-size": side().text.length > 140 || side().pic ? "24px" : undefined }}><Rich text={side().text} /></strong></Show><span>{back() ? (c()!.page ? `From page ${c()!.page}` : "") : "Say it before you turn the card"}</span></button></div>
          <div class="row rates"><Show when={back()} fallback={<button class="main" style={{ height: "56px", "min-width": "260px", "font-size": "17px" }} onClick={() => setBack(true)}>Show answer</button>}><For each={["Again", "Hard", "Good", "Easy"]}>{(r, i) => <button onClick={() => void rate(i())}><strong>{r}</strong><small>{inDays(c()!.next[i()])}</small></button>}</For></Show></div>
        </Show>
      </Show>
    </main>
  );
}

function NewDeck() {
  const [title, setTitle] = createSignal("");
  const make = async () => { const id = await attempt<number>("deck_save", { id: null, title: title(), cover: "art:shapes", doc: null, questions: [], cards: [] }); if (id !== undefined) go({ at: "practice", deck: id, title: title(), mode: "edit" }); };
  return (
    <main class="screen">
      <header class="row"><h1 class="grow">Write my own</h1><button class="ghost" onClick={() => go({ at: "practice" })}>Close</button></header>
      <form class="card col" style={{ gap: "16px", "max-width": "520px" }} onSubmit={(e) => { e.preventDefault(); void make(); }}><label class="f">What is it about?<input value={title()} placeholder="Biology, chapter 4" onInput={(e) => setTitle(e.currentTarget.value)} /></label><button class="main" disabled={!title().trim()}>Start writing</button></form>
    </main>
  );
}

function DeckEdit(p: { deck: number; title: string }) {
  const [qs, { mutate }] = createResource(() => call<Question[]>("questions", { learner: learner(), lesson: null, deck: p.deck }));
  const [cards, { refetch }] = createResource(() => call<Card[]>("cards", { learner: learner(), deck: p.deck, every: true }));
  const [title, setTitle] = createSignal(p.title);
  const [tab, setTab] = createSignal<"Questions" | "Flashcards">("Questions");
  const [sure, setSure] = createSignal(false);
  const [front, setFront] = createSignal("");
  const [back, setBack] = createSignal("");
  const [pics, setPics] = createSignal<Pics>({ picture: null, pictureAfter: null });
  const [paste, setPaste] = createSignal("");
  // With a picture, a side can do without words: the covered label is the question, the uncovered one the answer.
  const full = () => !!(front().trim() || pics().picture) && !!(back().trim() || pics().pictureAfter);
  const add = async (list: ({ front: string; back: string } & Partial<Pics>)[]) => {
    if (!list.length) return say("No cards found. Put one on each line, with | between the two sides.", true), false;
    if ((await attempt("deck_save", { id: p.deck, title: title(), cover: "", doc: null, questions: [], cards: list })) === undefined) return false;
    await refetch();
    say(`${many(list.length, "card")} added.`);
    return true;
  };
  return (
    <main class="screen">
      <header class="row wrap"><input aria-label="Name" style={{ flex: 1, "font-size": "22px", "font-weight": 600, height: "50px" }} value={title()} onInput={(e) => setTitle(e.currentTarget.value)} onChange={() => void attempt("deck_rename", { id: p.deck, title: title() })} />
        <Show when={sure()} fallback={<button class="ghost" onClick={() => setSure(true)}>Delete</button>}><button class="link" onClick={async () => { if ((await attempt("deck_delete", { id: p.deck })) !== undefined) go({ at: "practice" }); }}>Yes, delete it with its scores</button></Show><button onClick={() => go({ at: "practice" })}>Done</button></header>
      <div class="row" style={{ gap: "8px" }}><Chips items={["Questions", "Flashcards"] as const} value={tab()} pick={setTab} /></div>
      <Show when={tab() === "Flashcards"} fallback={<Show when={qs.latest}><Write deck={p.deck} list={qs.latest!} set={mutate} /></Show>}>
        <div class="two"><section class="col" style={{ flex: "1 1 0", gap: "14px" }}>
          <form class="col" style={{ gap: "14px" }} onSubmit={async (e) => { e.preventDefault(); if (full() && (await add([{ front: front(), back: back(), ...pics() }]))) { setFront(""); setBack(""); setPics({ picture: null, pictureAfter: null }); } }}><label class="f">Front<textarea rows={2} value={front()} onInput={(e) => setFront(e.currentTarget.value)} /></label><Preview text={front()} /><label class="f">Back<textarea rows={2} value={back()} onInput={(e) => setBack(e.currentTarget.value)} /></label><Preview text={back()} /><PictureField value={pics()} set={setPics} /><div><button class="main" disabled={!full()}>Add card</button></div></form>
          <h2>Or paste many</h2><textarea rows={5} aria-label="Cards to paste" placeholder={"chloroplast | where photosynthesis happens\nstroma | where the Calvin cycle runs"} value={paste()} onInput={(e) => setPaste(e.currentTarget.value)} /><div><button disabled={!paste().trim()} onClick={async () => { if (await add(parseCards(paste()))) setPaste(""); }}>Add these cards</button></div>
        </section><section style={{ flex: "1 1 0" }}><h2>{many(cards.latest?.length ?? 0, "card")}</h2><For each={cards.latest}>{(k) => <div class="item"><Show when={k.picture}>{(n) => <Picture name={n()} small />}</Show><span class="grow"><strong class="cut"><Rich text={k.front || "Picture"} /></strong><span class="soft small cut"><Rich text={k.back || "Uncovered picture"} /></span></span><button class="link" aria-label={`Delete ${k.front}`} onClick={async () => { await attempt("card_delete", { id: k.id }); void refetch(); }}>Delete</button></div>}</For></section></div>
      </Show>
    </main>
  );
}

const blank = (kind: Asked["kind"] = "mcq"): Asked => ({ kind, prompt: "", code: "", options: kind === "tf" ? ["True", "False"] : kind === "gap" ? [""] : ["", "", "", ""], answer: 0, why: "", page: null, picture: null, pictureAfter: null });

function Write(p: { lesson?: number; deck?: number; list: Question[]; set: (q: Question[]) => void }) {
  const [d, setD] = createSignal(blank());
  const [paste, setPaste] = createSignal("");
  const send = (list: Asked[]) => attempt<Question[]>("questions_add", { learner: learner(), lesson: p.lesson ?? null, deck: p.deck ?? null, list });
  const one = async () => {
    const x = d();
    // Empty answer boxes are dropped, so the right answer's place has to follow.
    const kept = (x.kind === "gap" ? x.options[0].split("/") : x.options).map((o, i) => ({ o: o.trim(), i })).filter((y) => y.o);
    const answer = x.kind === "gap" ? 0 : kept.findIndex((y) => y.i === x.answer);
    if (answer < 0) return say("Mark which answer is right.", true);
    const r = await send([{ ...x, prompt: x.prompt.replace(/_{2,}/g, "___"), options: kept.map((y) => y.o), answer }]);
    if (r) { p.set(r); setD(blank(x.kind)); say("Question added."); }
  };
  const many_ = async () => {
    const all = parseSet(paste()), bad = all.findIndex((x) => x.answer < 0 || (x.kind !== "gap" && x.options.length < 2));
    if (!all.length) return say("No questions found. Start each one with Q:", true);
    if (bad >= 0) return say(`Question ${bad + 1} needs a right answer: put * in front of it, or add an Answer: line.`, true);
    const r = await send(all);
    if (r) { p.set(r); setPaste(""); say(`${many(all.length, "question")} added.`); }
  };
  return (
    <div class="two">
      <section class="col" style={{ flex: "1 1 0", gap: "14px" }}>
        <div class="row wrap" style={{ gap: "6px" }}><Chips items={["mcq", "tf", "gap"] as const} value={d().kind} pick={(k) => setD({ ...blank(k), prompt: d().prompt, why: d().why, picture: d().picture, pictureAfter: d().pictureAfter })} label={(k) => kindName[k]} /></div>
        <label class="f">{d().kind === "gap" ? "Sentence, with ___ for the gap" : d().kind === "tf" ? "Statement" : "Question"}<textarea rows={2} value={d().prompt} onInput={(e) => setD({ ...d(), prompt: e.currentTarget.value })} /></label><Preview text={d().prompt} />
        <PictureField value={{ picture: d().picture ?? null, pictureAfter: d().pictureAfter ?? null }} set={(v) => setD({ ...d(), ...v })} />
        <Show when={d().kind === "mcq"}><label class="f">Code or example (optional)<textarea rows={2} style={{ "font-family": "ui-monospace,Consolas,Menlo,monospace" }} value={d().code} onInput={(e) => setD({ ...d(), code: e.currentTarget.value })} /></label></Show>
        <Show when={d().kind !== "gap"} fallback={<label class="f">Missing word (split other accepted words with /)<input value={d().options[0]} onInput={(e) => setD({ ...d(), options: [e.currentTarget.value] })} /></label>}>
          <fieldset class="col" style={{ border: 0, padding: 0, margin: 0, gap: "8px" }}><legend style={{ "font-weight": 600, "margin-bottom": "8px" }}>Mark the right answer</legend>
            <For each={d().options.map((_, i) => i)}>{(i) => <div class="row"><input type="radio" name="right" aria-label={`Answer ${i + 1} is right`} checked={d().answer === i} onChange={() => setD({ ...d(), answer: i })} /><Show when={d().kind === "mcq"} fallback={<span>{d().options[i]}</span>}><input aria-label={`Answer ${i + 1}`} value={d().options[i]} onInput={(e) => { d().options[i] = e.currentTarget.value; }} /></Show></div>}</For>
          </fieldset>
        </Show>
        <label class="f">Why is it right? (optional)<input value={d().why} onInput={(e) => setD({ ...d(), why: e.currentTarget.value })} /></label>
        <div><button class="main" disabled={!d().prompt.trim()} onClick={one}>Add question</button></div>
      </section>
      <section class="col" style={{ flex: "1 1 0", gap: "14px" }}>
        <h2>Or paste a set</h2><p class="soft small">{"Put formulas between $ signs, like $x^2$ or $\\frac{1}{2}$."}</p>
        <textarea rows={9} aria-label="Questions to paste" value={paste()} onInput={(e) => setPaste(e.currentTarget.value)} placeholder={"Q: Where do the light reactions happen?\n- Stroma\n* Thylakoid\nQ: The Calvin cycle gives off oxygen.\nAnswer: false\nQ: Leaves are green because of ___.\nAnswer: chlorophyll"} />
        <div><button disabled={!paste().trim()} onClick={many_}>Add this set</button></div>
        <Show when={p.list.length}><h2>{many(p.list.length, "question")}</h2>
          <div><For each={p.list}>{(q) => <div class="item"><span class="grow"><strong class="cut"><Rich text={q.prompt} /></strong><span class="soft small">{kindName[q.kind]}</span></span><button class="link" aria-label={`Delete ${q.prompt}`} onClick={async () => { if ((await attempt("question_delete", { id: q.id })) !== undefined) p.set(p.list.filter((x) => x.id !== q.id)); }}>Delete</button></div>}</For></div>
        </Show>
      </section>
    </div>
  );
}

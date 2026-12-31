import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls: [string, Record<string, unknown>][] = [];
let answers: Record<string, (a: Record<string, unknown>) => unknown> = {};
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (c: string, a: Record<string, unknown>) => { calls.push([c, a]); if (!answers[c]) throw `no answer for ${c}`; return answers[c](a); } }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

import { go, route, setSettings, settings, toast } from "../src/api";
import { Key } from "../src/add";
import { AiSettings } from "../src/ask";
import { article } from "../src/reader";
import { Make } from "../src/make";
import { Notes } from "../src/notes";
import { Library } from "../src/library";
import { Offline } from "../src/offline";
import { Cards, Practice } from "../src/practice";
import { Progress } from "../src/progress";
import { Quiz } from "../src/quiz";

const sent = (c: string) => calls.filter(([x]) => x === c).map(([, a]) => a);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const base = { code: "", why: "Because.", at: null, page: 2, docId: 5, picture: null, pictureAfter: null };

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  answers = { answers_add: () => null, card_rate: () => null };
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  setSettings({ ...settings(), aiReady: true });
  go({ at: "practice" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("a quiz marks all three kinds, saves each answer once and shows the score", async () => {
  answers.questions = () => [
    { ...base, id: 1, kind: "mcq", prompt: "Where?", options: ["Stroma", "Thylakoid"], answer: 1 },
    { ...base, id: 2, kind: "tf", prompt: "It gives off oxygen.", options: ["True", "False"], answer: 1 },
    { ...base, id: 3, kind: "gap", prompt: "The green pigment is ___.", options: ["chlorophyll"], answer: 0 },
  ];
  render(() => <Quiz deck={9} title="Biology" />);
  await screen.findByText("3 questions");
  click("Start quiz");
  await screen.findByText("Where?");
  expect((screen.getByRole("button", { name: "Check answer" }) as HTMLButtonElement).disabled).toBe(true);
  click("Thylakoid"); click("Check answer");
  await screen.findByText("That's right");
  click(/Stroma/); // Changing your mind after checking does nothing.
  click("Next question");
  await screen.findByText("It gives off oxygen.");
  click("True"); click("Check answer");
  await screen.findByText("Not quite");
  click("See page 2 of the note");
  expect(route()).toEqual({ at: "notes", doc: 5, page: 2 });
  click("Next question");
  fireEvent.input(await screen.findByLabelText("Missing word"), { target: { value: "chlorophyl" } });
  click("Check answer");
  await screen.findByText("That's right");
  screen.getByText("chlorophyll", { selector: "strong" });
  click("See result");
  await screen.findByText("2 of 3 right");
  expect(sent("answers_add").flatMap((a) => a.list)).toEqual([[1, true], [2, false], [3, true]]);
  screen.getByText("You said: ", { exact: false });
});

it("flashcards turn, and Again brings a card back in the same round", async () => {
  answers.cards = () => ["A", "B"].map((x, i) => ({ id: i, deck: "D", front: x, back: `${x} back`, page: null, docId: null, next: [0, 1, 3, 7], picture: null, pictureAfter: null }));
  render(() => <Cards deck={1} title="D" />);
  await screen.findByText("A");
  expect(screen.queryByText("Hard")).toBeNull();
  fireEvent.keyDown(document.body, { key: "1" }); // Rating before the answer shows does nothing.
  fireEvent.keyDown(document.body, { key: " " });
  await screen.findByText("A back");
  screen.getByText("In 3 days");
  fireEvent.keyDown(document.body, { key: "1" });
  await screen.findByText("B");
  click("Show answer"); click(/Good/);
  await screen.findByText("A");
  click("Show answer"); click(/Easy/);
  await screen.findByText("2 cards done");
  expect(sent("card_rate").map((a) => [a.card, a.rating])).toEqual([[0, 0], [1, 2], [0, 3]]);
});

const doc = { id: 5, kind: "file", title: "Chapter 4", source: "ch4.pdf", text: "Leaves hold chlorophyll, which is green and catches light.\fThe Calvin cycle runs in the stroma and builds sugar.", summary: "", photos: [], lessonId: null };
const reply = JSON.stringify({ items: [{ type: "gap", sentence: "Leaves hold ___.", answers: ["chlorophyll"], page: 1 }, { type: "card", front: "Calvin cycle?", back: "Stroma", page: 2 }, { type: "card", front: "broken" }] });

it("a note becomes questions, which can be removed before saving", async () => {
  Object.assign(answers, { notebook: () => ({ docs: [doc], lessons: [] }), doc_open: () => doc, ai_ask: () => reply, deck_save: () => 1 });
  render(() => <Make doc={5} want="quiz" />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Make 14 items" }) as HTMLButtonElement).disabled).toBe(false));
  click("More: Flashcards"); click("Make 15 items");
  await screen.findByText("Leaves hold ___.");
  expect(sent("ai_ask")[0].prompt).toContain("[Page 2]\nThe Calvin cycle");
  expect(toast()?.text).toContain("1 left out");
  click("Remove: Calvin cycle?"); click("Save 1 item");
  await waitFor(() => expect(route()).toEqual({ at: "practice" }));
  expect(sent("deck_save")[0]).toMatchObject({ title: "Chapter 4", doc: 5, cards: [], questions: [{ kind: "gap", options: ["chlorophyll"], page: 1 }] });
});

it("works without a key, by copy and paste", async () => {
  setSettings({ ...settings(), aiReady: false });
  const writeText = vi.fn(async (_: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  Object.assign(answers, { notebook: () => ({ docs: [{ ...doc, id: 6 }], lessons: [] }), doc_open: () => ({ ...doc, id: 6 }) });
  render(() => <Make doc={6} want="cards" />);
  await waitFor(() => expect((screen.getByRole("button", { name: "Make 12 items" }) as HTMLButtonElement).disabled).toBe(false));
  click("Make 12 items"); click("1. Copy the request");
  await waitFor(() => expect(writeText.mock.calls[0][0]).toContain("12 of"));
  const box = screen.getByLabelText("The AI's answer");
  fireEvent.input(box, { target: { value: "I can't do that" } }); click("3. Use this answer");
  expect(toast()).toMatchObject({ bad: true });
  fireEvent.input(box, { target: { value: reply } }); click("3. Use this answer");
  await screen.findByText("Calvin cycle?");
  expect(sent("ai_ask")).toEqual([]);
});

it("notes show one page at a time and keep the other pages when edited", async () => {
  Object.assign(answers, { notebook: () => ({ docs: [doc], lessons: [{ lessonId: 3, courseId: 1, title: "Ownership", course: "Rust", count: 2 }] }), doc_open: () => doc, doc_save: () => 5 });
  render(() => <Notes doc={5} page={2} />);
  await screen.findByText(/builds sugar/, { selector: ".screenonly" });
  screen.getByText("2 notes, Rust");
  click("Edit");
  fireEvent.input(screen.getByLabelText("Page 2"), { target: { value: "Changed" } });
  click("Save changes");
  await screen.findByText("Changed", { selector: ".screenonly" });
  expect((sent("doc_save")[0].doc as { text: string }).text).toBe(doc.text.split("\f")[0] + "\fChanged");
});

it("web pages come in as clean text and nothing in them runs", async () => {
  const p = "Plants store light energy as sugar, and leaves are thin and flat so light reaches the cells easily, which matters a great deal.";
  const r = await article(`<html><head><title>Leaves</title><script>window.hacked=1</script></head><body><nav>Menu Home</nav><article><h1>Leaves</h1><p>${p}</p><p>${p}</p><ul><li>Stomata <b>open</b></li></ul><img src=x onerror="window.hacked=1"></article></body></html>`, "https://x.org/a");
  expect(r.title).toBe("Leaves");
  expect(r.pages[0]).toContain("- Stomata open");
  expect(r.pages[0]).not.toMatch(/Menu|hacked/);
  expect((window as unknown as { hacked?: number }).hacked).toBeUndefined();
});

const three = () => [
  { ...base, id: 1, kind: "mcq", prompt: "One?", options: ["Yes", "No"], answer: 0 },
  { ...base, id: 2, kind: "tf", prompt: "Two?", options: ["True", "False"], answer: 0 },
  { ...base, id: 3, kind: "gap", prompt: "$x^2 = 4$ and x < 0, so x is ___.", options: ["−2"], answer: 0 },
];
const marks = () => sent("answers_add").flatMap((a) => a.list);

it("a whole-quiz limit counts down, warns, and hands in what's there", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answers.questions = three;
  render(() => <Quiz deck={9} title="Timed" />);
  await screen.findByText("3 questions");
  click("Whole quiz"); click("At the end");
  fireEvent.input(screen.getByRole("spinbutton"), { target: { value: "2" } });
  click("Start quiz");
  await screen.findByText("One?");
  const clock = screen.getByRole("timer");
  expect(clock.textContent).toBe("2:00");
  click("Yes");
  expect(screen.queryByText("Correct")).toBeNull(); // Nothing is given away before the end.
  click("Next"); await screen.findByText("Two?");
  await vi.advanceTimersByTimeAsync(97_000);
  expect(clock.classList.contains("low")).toBe(true);
  expect(marks()).toEqual([]);
  // The laptop sleeps past the end: the clock goes by real time, not by counting.
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(300);
  await screen.findByText("1 of 3 right");
  screen.getByText(/Time ran out/);
  expect(marks()).toEqual([[1, true], [2, false], [3, false]]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(sent("answers_add")).toHaveLength(1);
});

it("a test marked at the end lets you go back, and asks about blanks", async () => {
  answers.questions = three;
  render(() => <Quiz deck={9} title="Test" />);
  await screen.findByText("3 questions");
  click("At the end"); click("Start quiz");
  await screen.findByText("One?"); click("No"); click("Next");
  await screen.findByText("Two?"); click("Next");
  await screen.findByLabelText("Missing word"); click("Hand in");
  await screen.findByText("2 questions not answered");
  click("Back"); await screen.findByText("Two?"); click("True");
  click("Back"); await screen.findByText("One?");
  expect(screen.getByRole("button", { name: "No" }).getAttribute("aria-pressed")).toBe("true");
  click("Yes"); click("Next"); await screen.findByText("Two?"); click("Next");
  fireEvent.input(await screen.findByLabelText("Missing word"), { target: { value: "-2" } });
  click("Hand in");
  await screen.findByText("3 of 3 right");
  expect(marks()).toEqual([[1, true], [2, true], [3, true]]);
});

it("a limit for each question shows the answer when time is up", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  answers.questions = three;
  render(() => <Quiz deck={9} title="Quick" />);
  await screen.findByText("3 questions");
  click("Each question"); fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "10" } });
  click("Start quiz"); await screen.findByText("One?");
  await vi.advanceTimersByTimeAsync(10_300);
  await screen.findByText("Time's up"); screen.getByText("Correct");
  expect(screen.queryByRole("timer")).toBeNull();
  await vi.advanceTimersByTimeAsync(20_000);
  click("Next question"); await screen.findByText("Two?");
  expect(screen.getByRole("timer").textContent).toBe("0:10");
  click("True"); click("Check answer"); await screen.findByText("That's right");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(marks()).toEqual([[1, false], [2, true]]);
});

it("the hub offers a mistakes quiz when there are any, which pulls from questions_mistakes", async () => {
  Object.assign(answers, {
    decks: () => [{ id: 1, title: "D", cover: "art:leaf", source: null, questions: 2, answered: 1, right: 0, cards: 0, due: 0 }],
    practice: () => [],
    mistakes_count: () => 2,
  });
  render(() => <Practice />);
  await screen.findByText("2 mistakes to fix");
  click("2 mistakes to fix");
  expect(route()).toEqual({ at: "practice", mode: "mistakes" });

  answers.questions_mistakes = () => [{ ...base, id: 9, kind: "tf", prompt: "Retried.", options: ["True", "False"], answer: 0 }];
  cleanup();
  render(() => <Practice mode="mistakes" />);
  await screen.findByText("Mistakes");
  await screen.findByText("1 question");
  expect(sent("questions_mistakes")).toHaveLength(1);
  expect(sent("questions_mixed")).toHaveLength(0);
});

it("says so clearly when a key isn't protected by the computer's secure storage", async () => {
  setSettings({ ...settings(), hasAiKey: true, aiKeySecure: false, aiReady: true });
  render(() => <AiSettings close={() => {}} />);
  await screen.findByText(/isn't available right now, so this key is kept in the library file instead/);
  cleanup();

  setSettings({ ...settings(), hasAiKey: true, aiKeySecure: true });
  render(() => <AiSettings close={() => {}} />);
  expect(screen.queryByText(/isn't available right now/)).toBeNull();
  cleanup();

  setSettings({ ...settings(), hasKey: true, keySecure: false });
  render(() => <Key />);
  await screen.findByText(/since this computer's secure storage isn't available right now/);
});

it("offers Find folder when a course can't find its folder, and relinks it", async () => {
  const course = {
    id: 1, title: "My videos", source: "folder", url: "/old", cover: "art:leaf", coverCredit: null, collection: "", licence: null, quality: null,
    refreshedAt: 0, needsFolder: true, lessons: 3, done: 0, saved: 0, savedBytes: 0, right: 0, answered: 0, lastAt: 0,
  };
  Object.assign(answers, {
    shelf: () => ({ courses: [course], resume: null }),
    folder_find: () => ({ matched: 2, total: 3 }),
    folder_find_confirm: () => null,
  });
  render(() => <Library />);
  await screen.findByText("Can't find its folder");
  click("Options for My videos");
  await screen.findByText("This course can't find its folder any more.");
  click("Find folder");
  await screen.findByText("2 lessons of 3 matched.");
  click("Use this folder");
  await waitFor(() => expect(sent("folder_find_confirm")).toHaveLength(1));
});

it("exports the library, and imports one back after showing what's in it", async () => {
  Object.assign(answers, {
    offline: () => ({ jobs: [], paused: false, storage: { total: 1e12, free: 5e11, courses: 0 } }),
    shelf: () => ({ courses: [], resume: null }),
    library_export: () => 2_000_000_000,
    library_import_pick: () => ({ learners: 1, courses: 2, lessons: 5, docs: 1, decks: 1, coverFiles: 2, photoFiles: 0 }),
    library_import_confirm: () => null,
  });
  const reload = vi.fn();
  Object.defineProperty(window, "location", { value: { ...window.location, reload }, writable: true });
  render(() => <Offline />);
  await screen.findByText("Your library");
  click("Export library");
  await waitFor(() => expect(toast()?.text).toContain("2.0 GB"));
  click("Import library");
  await screen.findByText("This file has 2 courses, 1 deck and 1 note.");
  click("Import");
  await waitFor(() => expect(reload).toHaveBeenCalled());
});

it("makes a topic of skills, lets you trim the outline, and saves it", async () => {
  const reply = JSON.stringify({
    title: "Quadratic Equations",
    units: [{ title: "Factoring", skills: [
      { title: "GCF", items: [{ type: "mcq", question: "GCF of 6 and 9?", options: ["3", "6", "9", "1"], why: "w" }] },
      { title: "Trinomials", items: [{ type: "tf", statement: "S", answer: true }] },
    ] }],
  });
  Object.assign(answers, { notebook: () => ({ docs: [], lessons: [] }), ai_ask: () => reply, topic_save: () => 9 });
  render(() => <Make />);
  click("Make a topic of skills");
  fireEvent.input(screen.getByLabelText("What do you want to learn?"), { target: { value: "Quadratic equations" } });
  click("Break it into skills");
  await screen.findByText("Trinomials");
  screen.getByText("1 unit, 2 skills. Here's the outline — remove anything that doesn't belong before saving.");
  click("Remove Trinomials");
  await waitFor(() => expect(screen.queryByText("Trinomials")).toBeNull());
  screen.getByText(/1 unit, 1 skill\./);
  click("Create");
  await waitFor(() => expect(sent("topic_save")).toHaveLength(1));
  const saved = sent("topic_save")[0] as { title: string; units: { skills: { title: string }[] }[] };
  expect(saved.title).toBe("Quadratic Equations");
  expect(saved.units[0].skills.map((s) => s.title)).toEqual(["GCF"]);
});

it("making a topic from a note sends every page, not just the first", async () => {
  const doc = { id: 5, kind: "file", title: "Chapter 4", source: "ch4.pdf", text: "Page one text\fPage two text\fPage three text", summary: "", photos: [], lessonId: null };
  const reply = JSON.stringify({ title: "Chapter 4", units: [{ title: "U", skills: [{ title: "S", items: [{ type: "tf", statement: "x", answer: true }] }] }] });
  Object.assign(answers, { notebook: () => ({ docs: [doc], lessons: [] }), doc_open: () => doc, ai_ask: () => reply, topic_save: () => 1 });
  render(() => <Make />);
  click("Make a topic of skills");
  click("From a note");
  const select = screen.getByLabelText("Note or PDF") as HTMLSelectElement;
  await waitFor(() => expect(select.options.length).toBe(2)); // "Choose one" + the note, once the notebook resource resolves
  fireEvent.change(select, { target: { value: "5" } });
  await waitFor(() => expect((screen.getByRole("button", { name: "Break it into skills" }) as HTMLButtonElement).disabled).toBe(false));
  click("Break it into skills");
  await waitFor(() => expect(sent("ai_ask")).toHaveLength(1));
  const prompt = sent("ai_ask")[0].prompt as string;
  expect(prompt).toContain("[Page 1]\nPage one text");
  expect(prompt).toContain("[Page 2]\nPage two text");
  expect(prompt).toContain("[Page 3]\nPage three text");
});

it("practises skills one at a time, adapting as mastery moves, until everything's mastered", async () => {
  const q1 = { ...base, id: 1, kind: "tf", prompt: "Is it true?", options: ["True", "False"], answer: 0 };
  const q2 = { ...q1, id: 2, prompt: "Another one?" };
  let turn = 0;
  Object.assign(answers, {
    topic_overview: () => ({ title: "T", units: [{ title: "U", skills: [{ id: 1, title: "S", level: 0, mastered: false, items: 2 }] }] }),
    topic_next: () => [{ question: q1, skill: "S" }, { question: q2, skill: "S" }, null][turn++],
    skill_answer: () => ({ level: 1, mastered: false, stuck: false }),
  });
  render(() => <Practice deck={1} title="Topic" mode="skills" />);
  await screen.findByText("Is it true?");
  screen.getByText("S");
  click("True"); click("Check answer");
  await screen.findByText("That's right");
  click("Next");
  await screen.findByText("Another one?");
  click("True"); click("Check answer");
  await screen.findByText("That's right");
  click("Next");
  await screen.findByText("Every skill here is mastered");
  expect(sent("skill_answer")).toHaveLength(2);
});

it("formulas are drawn, and nothing in one can run", async () => {
  answers.questions = () => [{ ...base, id: 1, kind: "mcq", prompt: "Solve $\\frac{1}{2}x=3$ for $5", options: ["$x=6$", "$\\href{javascript:alert(1)}{x}$", "$\\broken{$", "<img src=x onerror=alert(1)>"], answer: 0 }];
  const { container } = render(() => <Quiz deck={9} title="Maths" />);
  await screen.findByText("1 question"); click("Start quiz");
  await waitFor(() => expect(container.querySelectorAll(".katex .mfrac").length).toBe(1));
  expect(container.textContent).toContain("for $5");
  expect(container.querySelector("a,img[src=x]")).toBeNull();
  expect(container.textContent).toContain("$\\broken{$".slice(1, -1));
});

it("shows the current streak on the Progress screen, or that there isn't one yet", async () => {
  Object.assign(answers, { week: () => [{ day: "Mon", minutes: 0 }], shelf: () => ({ courses: [] }), streak: () => ({ current: 3, longest: 5 }) });
  const r1 = render(() => <Progress />);
  await r1.findByText("3");
  r1.getByText("days in a row");
  r1.getByText("Best: 5 days");
  cleanup();

  answers.streak = () => ({ current: 0, longest: 0 });
  const r2 = render(() => <Progress />);
  await r2.findByText("finish a lesson to start a streak");
});

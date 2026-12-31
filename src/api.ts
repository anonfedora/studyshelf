import { invoke } from "@tauri-apps/api/core";
import { createSignal } from "solid-js";

export type Variant = { label: string; height: number; url: string; bytes: number };
export type NewLesson = { title: string; kind: string; url: string; duration: number; variants: Variant[]; bytes: number };
export type Preview = { title: string; source: string; url: string; lessons: NewLesson[]; licence: string | null; canSave: boolean; note: string | null };
export type Course = {
  id: number; title: string; source: string; url: string; cover: string; coverCredit: string | null; collection: string; licence: string | null;
  quality: string | null; refreshedAt: number; needsFolder: boolean; lessons: number; done: number; saved: number; savedBytes: number; right: number; answered: number; lastAt: number;
};
export type Lesson = {
  id: number; courseId: number; pos: number; title: string; kind: string; url: string; duration: number; variants: Variant[];
  saved: boolean; savedLabel: string | null; savedBytes: number; position: number; done: boolean; questions: number;
};
export type Learner = { id: number; name: string };
export type Settings = {
  hasKey: boolean; keySecure: boolean; quality: string; autoRemove: boolean; keepFree: number;
  aiReady: boolean; aiKind: "claude" | "other"; aiModel: string; aiBase: string; hasAiKey: boolean; aiKeySecure: boolean;
};
export type Note = { id: number; at: number; text: string };
export type Question = { id: number; kind: "mcq" | "tf" | "gap"; page: number | null; docId: number | null; picture: string | null; pictureAfter: string | null; prompt: string; code: string; options: string[]; answer: number; why: string; at: number | null };
export type Practice = { lessonId: number; lesson: string; courseId: number; course: string; cover: string; questions: number; answered: number; right: number };
export type Hit = { kind: string; text: string; courseId: number | null; course: string | null; docId: number | null; lessonId: number | null; pos: number | null; at: number | null };
export type DocRow = { id: number; kind: "typed" | "photo" | "file" | "web"; title: string; source: string; lesson: string | null; updatedAt: number };
export type LessonNotes = { lessonId: number; courseId: number; title: string; course: string; count: number };
/** Pages in `text` are split by a form feed. */
export type Doc = { id: number | null; kind: DocRow["kind"]; title: string; source: string; text: string; summary: string; photos: string[]; lessonId: number | null; file?: string | null };
export type Deck = { id: number; title: string; cover: string; source: string | null; questions: number; answered: number; right: number; cards: number; due: number; hasUnits: boolean };
export type Card = { id: number; deck: string; front: string; back: string; page: number | null; docId: number | null; next: number[]; picture: string | null; pictureAfter: string | null };
export type Found = { title: string; source: string; url: string; image: string | null; meta: string };
export type Tip = { title: string; why: string; courseId: number; lessonId: number | null; cover: string };
export type Picture = { thumb: string; title: string; credit: string };
export type Job = { id: number; lessonId: number; lesson: string; course: string; cover: string; label: string; total: number; done: number; state: string; error: string | null };
export type Offline = { jobs: Job[]; paused: boolean; storage: { total: number; free: number; courses: number } };
export type Manifest = { learners: number; courses: number; lessons: number; docs: number; decks: number; coverFiles: number; photoFiles: number };
export type FolderMatch = { matched: number; total: number };
export type SkillRow = { id: number; title: string; level: number; mastered: boolean; items: number };
export type TopicOverview = { title: string; units: { title: string; skills: SkillRow[] }[] };
export type SkillMoved = { level: number; mastered: boolean; stuck: boolean };
export type NextExercise = { question: Question; skill: string };
export type Streak = { current: number; longest: number };

export type Route =
  | { at: "library" } | { at: "add"; source?: string; url?: string } | { at: "search" } | { at: "progress" } | { at: "offline" }
  | { at: "notes"; doc?: number; page?: number } | { at: "snap"; lesson?: number; course?: number }
  | { at: "make"; doc?: number; text?: string; title?: string; want?: "cards" | "quiz" }
  | { at: "practice"; lesson?: number; title?: string; course?: number; deck?: number; mode?: "quiz" | "cards" | "edit" | "mixed" | "mistakes" | "skills" | "due"; write?: boolean } | { at: "lesson"; course: number; lesson?: number; time?: number };

export const [route, go] = createSignal<Route>({ at: "library" });
export const [base, setBase] = createSignal("");
export const [learners, setLearners] = createSignal<Learner[]>([]);
export const [learner, setLearnerId] = createSignal(1);
export const [settings, setSettings] = createSignal<Settings>({ hasKey: false, keySecure: true, quality: "480p", autoRemove: false, keepFree: 10, aiReady: false, aiKind: "claude", aiModel: "", aiBase: "", hasAiKey: false, aiKeySecure: true });
export const [toast, setToast] = createSignal<{ text: string; bad: boolean } | null>(null);

let timer = 0;
export function say(text: string, bad = false) {
  clearTimeout(timer);
  setToast({ text, bad });
  timer = window.setTimeout(() => setToast(null), bad ? 9000 : 2800);
}

/** Calls the Rust side. */
export const call = <T,>(cmd: string, args: Record<string, unknown> = {}) => invoke<T>(cmd, args);

/** The same, but shows what went wrong instead of throwing. */
export async function attempt<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T | undefined> {
  try {
    return await call<T>(cmd, args);
  } catch (err) {
    say(String(err), true);
    return undefined;
  }
}

export function pickLearner(id: number) {
  setLearnerId(id);
  remember("learner", String(id));
}

export function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* only a convenience */ }
}
export function recall(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export async function saveSetting(key: string, value: string) {
  const s = await attempt<Settings>("setting_save", { key, value });
  if (s) setSettings(s);
  return !!s;
}

export const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s || 0)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};
export const span = (s: number) => {
  const m = Math.round(s / 60), h = Math.floor(m / 60);
  return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ""}` : `${Math.max(1, m)} min`;
};
export const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
export const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export const pct = (k: { done: number; lessons: number }) => (k.lessons ? Math.round((k.done / k.lessons) * 100) : 0);
/** Rough data use per hour when the source doesn't say */
export const perHour: Record<string, number> = { "1080p": 1.5e9, "720p": 9e8, "480p": 4.5e8, "360p": 2.5e8 };
export const sourceName: Record<string, string> = { youtube: "YouTube", vimeo: "Vimeo", archive: "Internet Archive", link: "Video links", folder: "Folder on this laptop", site: "Course website" };

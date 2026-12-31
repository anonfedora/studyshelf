// Turns files, photos and web pages into text. The heavy parts load only when needed and are let go of afterwards.
import { invoke } from "@tauri-apps/api/core";
import type { Worker } from "tesseract.js";
import { call, learner } from "./api";
import { readDocx } from "./study";

export type Read = { title: string; pages: string[]; source: string; file?: string | null };
export type Step = (text: string) => void;
const stop = (s?: AbortSignal) => { if (s?.aborted) throw new DOMException("Stopped", "AbortError"); };
const named = (f: File) => f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Note";

export async function readFile(f: File, step: Step, signal?: AbortSignal): Promise<Read> {
  if (f.size > 200_000_000) throw new Error("That file is too big. The limit is 200 MB.");
  const kind = f.name.split(".").pop()!.toLowerCase();
  if (kind === "pdf") return readPdf(f, step, signal);
  if (kind === "docx") {
    const text = readDocx(new Uint8Array(await f.arrayBuffer()));
    if (!text) throw new Error("There is no text in that Word file.");
    return { title: named(f), pages: [text], source: f.name };
  }
  if (["txt", "md", "markdown", "text"].includes(kind)) {
    const b = new Uint8Array(await f.arrayBuffer());
    const text = new TextDecoder(b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : "utf-8").decode(b).replace(/\0/g, "").trim();
    if (!text) throw new Error("That file is empty.");
    return { title: named(f), pages: [text], source: f.name };
  }
  throw new Error(kind === "doc" ? "This is an old Word file. Open it in Word, save it as .docx, and bring that in." : "Bring in a PDF, Word (.docx), text or Markdown file.");
}

// Loaded as a plain classic script, not an ES module: pdf.js's newer versions always
// spin up their worker with `new Worker(url, { type: "module" })`, which some WKWebView
// builds can't complete a handshake with (it starts a task, then kills it mid-flight).
// This older build's worker is a classic (non-module) Worker, which doesn't hit that.
let pdfjs: Promise<typeof import("pdfjs-dist/legacy/build/pdf")> | undefined;
function loadPdfjs() {
  pdfjs ??= (async () => {
    const src = (await import("pdfjs-dist/legacy/build/pdf.min.js?url")).default;
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error("Couldn't load the PDF reader."));
      document.head.appendChild(s);
    });
    const lib = (globalThis as unknown as { pdfjsLib: typeof import("pdfjs-dist/legacy/build/pdf") }).pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.js?url")).default;
    return lib;
  })();
  return pdfjs;
}

async function openPdf(data: Uint8Array) {
  const pdf = await loadPdfjs();
  return pdf.getDocument({ data, disableFontFace: true });
}

/** Draws pages of a kept PDF, one after another, each about as big as a photo. */
export async function pdfPages(doc: number, pages: number[], use: (c: HTMLCanvasElement, page: number) => Promise<void>, signal?: AbortSignal) {
  const task = await openPdf(new Uint8Array(await call<ArrayBuffer>("doc_file", { learner: learner(), id: doc })));
  try {
    const d = await task.promise;
    for (const n of pages) {
      stop(signal);
      const p = await d.getPage(n), one = p.getViewport({ scale: 1 }), v = p.getViewport({ scale: 1900 / Math.max(one.width, one.height) }), c = document.createElement("canvas");
      c.width = v.width; c.height = v.height;
      await p.render({ canvasContext: c.getContext("2d")!, viewport: v }).promise;
      await use(c, n);
      p.cleanup();
    }
  } finally { void task.destroy(); }
}

export async function pdfPage(doc: number, page: number): Promise<HTMLCanvasElement> {
  let out!: HTMLCanvasElement;
  await pdfPages(doc, [page], async (c) => { out = c; });
  return out;
}

async function readPdf(f: File, step: Step, signal?: AbortSignal): Promise<Read> {
  step("Opening the PDF…");
  const bytes = new Uint8Array(await f.arrayBuffer());
  // pdf.js takes the bytes over, so it gets its own copy.
  const task = await openPdf(bytes.slice());
  try {
    const doc = await task.promise.catch((x: { name?: string }) => {
      throw new Error(x.name === "PasswordException" ? "That PDF is locked with a password. Save an unlocked copy and bring that in." : "That PDF couldn't be opened. It may be damaged.");
    });
    if (doc.numPages > 1500) throw new Error("That PDF has more than 1,500 pages. Split it first.");
    const pages: string[] = [], blank: number[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      stop(signal);
      if (n % 5 === 1) step(`Reading page ${n} of ${doc.numPages}`);
      const p = await doc.getPage(n);
      let text = "";
      for (const it of (await p.getTextContent()).items) if ("str" in it) text += it.str + (it.hasEOL ? "\n" : "");
      text = text.replace(/[ \t]+\n/g, "\n").replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2").trim();
      if (text.length < 15) blank.push(n);
      pages.push(text);
      p.cleanup();
    }
    // Scanned pages are pictures, so read them the way photos are read.
    const scanned = blank.length > doc.numPages / 2 ? blank.slice(0, 60) : [];
    for (const [i, n] of scanned.entries()) {
      stop(signal);
      step(`This PDF is scanned. Reading picture ${i + 1} of ${scanned.length}`);
      const p = await doc.getPage(n), v = p.getViewport({ scale: 2 }), c = document.createElement("canvas");
      c.width = v.width; c.height = v.height;
      await p.render({ canvasContext: c.getContext("2d")!, viewport: v }).promise;
      pages[n - 1] = (await readPhoto(c)).text;
      c.width = c.height = 0;
      p.cleanup();
    }
    if (!pages.some(Boolean)) throw new Error("No text was found in that PDF.");
    // Keeping the PDF is a bonus for formulas and pictures. The text is saved either way.
    const file = bytes.length <= 60_000_000 ? await invoke<string>("file_save", bytes).catch(() => null) : null;
    return { title: named(f), pages, source: f.name, file };
  } finally {
    void task.destroy();
  }
}

export async function readWeb(link: string): Promise<Read> {
  const p = await call<{ url: string; html: string }>("web_page", { url: link });
  return article(p.html, p.url);
}

export async function article(html: string, url: string): Promise<Read> {
  const { Readability } = await import("@mozilla/readability");
  // Parsed as a separate document: its scripts never run and its pictures never load.
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,noscript,iframe,svg,nav,footer,form").forEach((x) => x.remove());
  const title = doc.title.trim();
  const art = new Readability(doc.cloneNode(true) as Document, { serializer: (n) => n as Element }).parse();
  const root = (art?.content as Element | undefined) ?? doc.body, lines: string[] = [];
  const walk = (n: Node) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) lines[lines.length - 1] = (lines[lines.length - 1] ?? "") + (c.textContent ?? "").replace(/\s+/g, " ");
      else if (c.nodeType === 1) {
        const block = /^(P|DIV|LI|H[1-6]|BR|TR|UL|OL|TABLE|SECTION|ARTICLE|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|DD|DT)$/.test(c.nodeName);
        if (block) lines.push(c.nodeName === "LI" ? "- " : "");
        walk(c);
        if (block) lines.push("");
      }
    }
  };
  lines.push("");
  walk(root);
  const text = lines.map((l) => l.trim()).filter((l) => l && l !== "-").join("\n");
  if (text.length < 40) throw new Error("There wasn't enough text on that page to bring in. It may need you to sign in.");
  return { title: art?.title?.trim() || title || new URL(url).hostname, pages: [text], source: url };
}

// ---------- Photos

/** Turns the photo the right way up and makes it small enough to keep and send. */
export async function shrink(f: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(f), img = new Image();
  try {
    img.src = url;
    await img.decode();
  } catch {
    throw new Error(/hei[cf]$/i.test(f.name) ? "This laptop can't open iPhone HEIC photos. On the phone, choose Settings, Camera, Formats, Most Compatible, or send it as JPEG." : `${f.name} isn't a photo this app can open.`);
  } finally {
    URL.revokeObjectURL(url);
  }
  const k = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

export async function keepPhoto(c: HTMLCanvasElement): Promise<string> {
  const b = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.9));
  if (!b) throw new Error("That photo couldn't be saved.");
  return invoke<string>("photo_save", new Uint8Array(await b.arrayBuffer()));
}

let reader: Promise<Worker> | undefined;
// A few bytes of WebAssembly that only newer processors accept.
const simd = () => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));

/** Reads printed text with no internet. Handwriting comes out rough. */
export async function readPhoto(c: HTMLCanvasElement): Promise<{ text: string; words: string[] }> {
  reader ??= (async () => {
    const [{ createWorker }, data] = await Promise.all([import("tesseract.js"), fetch("/ocr/english.bin").then((r) => r.arrayBuffer())]);
    return createWorker([{ code: "eng", data: new Uint8Array(data) }] as never, 1, { workerPath: "/ocr/worker.js", corePath: simd() ? "/ocr/core-simd.js" : "/ocr/core.js", workerBlobURL: false, cacheMethod: "none" });
  })();
  let w: Worker;
  try { w = await reader; } catch { reader = undefined; throw new Error("The photo reader couldn't start on this laptop."); }
  // Never leave someone waiting on a photo that can't be read.
  let timer = 0;
  const late = new Promise<never>((_, no) => { timer = window.setTimeout(() => no(new Error("Reading that photo took too long. Try a clearer or closer photo.")), 120_000); });
  const { data } = await Promise.race([w.recognize(c, {}, { text: true, blocks: true }), late]).catch((x) => { closeReader(); throw x; }).finally(() => clearTimeout(timer));
  // Table edges and shadows come out as lines of nonsense that the reader itself doubts, so they're left out.
  const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.map((p) => p.lines.filter((l) => l.confidence >= 45))).filter((p) => p.length);
  const words = lines.flatMap((p) => p.flatMap((l) => l.words)).filter((x) => x.confidence < 60 && /[\p{L}\p{N}]{3}/u.test(x.text)).map((x) => x.text);
  return { text: lines.map((p) => p.map((l) => l.text.trim()).join("\n")).join("\n\n").trim(), words: [...new Set(words)].slice(0, 12) };
}

/** The photo reader takes about 100 MB while it's open. */
export function closeReader() {
  void reader?.then((w) => w.terminate(), () => {});
  reader = undefined;
}

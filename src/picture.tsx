import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { say } from "./api";
import { keepPhoto, pdfPage, shrink } from "./reader";
import { Picture } from "./rich";
import { Chips, Dialog } from "./ui";

export type Pics = { picture: string | null; pictureAfter: string | null };
type Box = { x: number; y: number; w: number; h: number };
const fail = (err: unknown) => say(err instanceof Error ? err.message : String(err), true);

/** Adds a picture to a question or card, from a file, the clipboard, or a page of the PDF it came from. */
export function PictureField(p: { value: Pics; set: (v: Pics) => void; from?: { doc: number; page: number } | null }) {
  const [work, setWork] = createSignal<HTMLCanvasElement | null>(null);
  const [busy, setBusy] = createSignal(false);
  let file!: HTMLInputElement;
  const take = async (get: () => Promise<HTMLCanvasElement>) => { setBusy(true); try { setWork(await get()); } catch (err) { fail(err); } setBusy(false); };
  const paste = (e: ClipboardEvent) => { const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/")); if (f) { e.preventDefault(); void take(() => shrink(f)); } };
  onMount(() => window.addEventListener("paste", paste));
  onCleanup(() => window.removeEventListener("paste", paste));
  return (
    <div class="col" style={{ gap: "8px" }}>
      <input ref={file} type="file" hidden accept="image/*" data-picture onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void take(() => shrink(f)); }} />
      <div class="row wrap" style={{ gap: "8px" }}>
        <Show when={p.value.picture} fallback={<>
          <button type="button" disabled={busy()} onClick={() => file.click()}>{busy() ? "Opening…" : "Add a picture"}</button>
          <Show when={p.from}>{(f) => <button type="button" disabled={busy()} onClick={() => void take(() => pdfPage(f().doc, f().page))}>From page {f().page}</button>}</Show>
          <span class="soft small">or paste one</span></>}>
          {(n) => <><Picture name={n()} small /><Show when={p.value.pictureAfter && p.value.pictureAfter !== n()}><Picture name={p.value.pictureAfter!} small alt="Picture shown with the answer" /></Show><button type="button" class="link" onClick={() => p.set({ picture: null, pictureAfter: null })}>Remove picture</button></>}
        </Show>
      </div>
      <Show when={work()} keyed>{(c) => <Cropper from={c} close={() => setWork(null)} done={(v) => { p.set(v); setWork(null); }} />}</Show>
    </div>
  );
}

function Cropper(p: { from: HTMLCanvasElement; close: () => void; done: (v: Pics) => void }) {
  const [tool, setTool] = createSignal<"Cut out" | "Cover labels">("Cut out");
  const [cut, setCut] = createSignal<Box | null>(null);
  const [covers, setCovers] = createSignal<Box[]>([]);
  const [draw, setDraw] = createSignal<Box | null>(null);
  const [busy, setBusy] = createSignal(false);
  let area!: HTMLDivElement, start: { x: number; y: number } | null = null;
  p.from.className = "source";
  // Everything is kept as a share of the picture, so it holds at any screen size.
  const at = (e: PointerEvent) => { const r = area.getBoundingClientRect(), f = (v: number) => Math.min(1, Math.max(0, v)); return { x: f((e.clientX - r.left) / r.width), y: f((e.clientY - r.top) / r.height) }; };
  const move = (e: PointerEvent) => { if (!start) return; const q = at(e); setDraw({ x: Math.min(q.x, start.x), y: Math.min(q.y, start.y), w: Math.abs(q.x - start.x), h: Math.abs(q.y - start.y) }); };
  const up = () => { const b = draw(); start = null; setDraw(null); if (!b || b.w < 0.01 || b.h < 0.01) return; if (tool() === "Cut out") setCut(b); else setCovers([...covers(), b]); };
  const css = (b: Box) => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
  const make = (hide: boolean) => {
    const b = cut() ?? { x: 0, y: 0, w: 1, h: 1 }, W = p.from.width, H = p.from.height, c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(b.w * W)); c.height = Math.max(1, Math.round(b.h * H));
    const g = c.getContext("2d")!;
    g.drawImage(p.from, -b.x * W, -b.y * H);
    g.fillStyle = "#ff7d5c";
    if (hide) for (const x of covers()) g.fillRect((x.x - b.x) * W, (x.y - b.y) * H, x.w * W, x.h * H);
    return keepPhoto(c);
  };
  const use = async () => { setBusy(true); try { const picture = await make(true); p.done({ picture, pictureAfter: covers().length ? await make(false) : null }); } catch (err) { fail(err); setBusy(false); } };
  return (
    <Dialog title="Picture" close={p.close} wide>
      <div class="row wrap" style={{ gap: "8px" }}><Chips items={["Cut out", "Cover labels"] as const} value={tool()} pick={setTool} /><span class="soft small grow">{tool() === "Cut out" ? "Drag around the part you want, or use all of it." : "Drag over each label to hide it. It shows again with the answer."}</span></div>
      <div class="crop"><div ref={area} class="area" onPointerDown={(e) => { e.preventDefault(); area.setPointerCapture(e.pointerId); start = at(e); }} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {p.from}
        <Show when={cut()}>{(b) => <i class="cut-box" style={css(b())} />}</Show><For each={covers()}>{(b) => <i class="cover-box" style={css(b)} />}</For><Show when={draw()}>{(b) => <i class={tool() === "Cut out" ? "cut-box" : "cover-box"} style={css(b())} />}</Show>
      </div></div>
      <div class="row"><Show when={cut() || covers().length}><button type="button" class="ghost" onClick={() => { setCut(null); setCovers([]); }}>Start over</button></Show><span class="grow" /><button type="button" class="main" disabled={busy()} onClick={use}>{busy() ? "Saving…" : cut() || covers().length ? "Use this" : "Use the whole picture"}</button></div>
    </Dialog>
  );
}

import { openUrl } from "@tauri-apps/plugin-opener";
import { Show, createSignal } from "solid-js";
import { type Settings, call, saveSetting, say, setSettings, settings } from "./api";
import { Chips, Dialog } from "./ui";

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); return; } catch { /* some systems only allow the older way */ }
  const t = document.createElement("textarea");
  t.value = text;
  t.style.cssText = "position:fixed;opacity:0";
  document.body.append(t);
  t.select();
  const ok = document.execCommand("copy");
  t.remove();
  if (!ok) throw new Error("Copying didn't work. Try again.");
}

/** One button when an AI key is saved; otherwise copy the request, and paste the answer. */
export function Ask(p: { label: string; prompt: () => string; photos?: string[]; done: (reply: string) => void; disabled?: boolean; plain?: boolean }) {
  const [busy, setBusy] = createSignal(false);
  const [paste, setPaste] = createSignal(false);
  const [reply, setReply] = createSignal("");
  const [setup, setSetup] = createSignal(false);
  const fail = (err: unknown) => say(err instanceof Error ? err.message : String(err), true);
  const go = async () => {
    setBusy(true);
    try { p.done(await call<string>("ai_ask", { prompt: p.prompt(), photos: p.photos ?? [] })); } catch (err) { fail(err); }
    setBusy(false);
  };
  return (
    <div class="col" style={{ gap: "10px" }}>
      <Show when={settings().aiReady && !paste()} fallback={
        <Show when={paste()} fallback={
          <div class="row wrap" style={{ gap: "10px" }}>
            <button class={p.plain ? "grow" : "main grow"} disabled={p.disabled} onClick={() => setPaste(true)}>{p.label}</button>
          </div>}>
          <div class="col" style={{ gap: "10px" }}>
            <p class="small soft">Copy the request into any AI chat, then paste its answer here.</p>
            <button onClick={async () => { try { await copy(p.prompt()); say("Request copied. Paste it into an AI chat."); } catch (err) { fail(err); } }}>1. Copy the request</button>
            <textarea rows={3} aria-label="The AI's answer" placeholder="2. Paste the answer" value={reply()} onInput={(e) => setReply(e.currentTarget.value)} />
            <div class="row" style={{ gap: "8px" }}><button class="main grow" disabled={!reply().trim()} onClick={() => { try { p.done(reply()); setReply(""); setPaste(false); } catch (err) { fail(err); } }}>3. Use this answer</button><button class="ghost" onClick={() => setPaste(false)}>Close</button></div>
            <button class="link" style={{ height: "32px" }} onClick={() => setSetup(true)}>Do it in one click with an AI key</button>
          </div>
        </Show>}>
        <button class={p.plain ? "" : "main"} disabled={busy() || p.disabled} onClick={go}>{busy() ? "Working…" : p.label}</button>
      </Show>
      <Show when={setup()}><AiSettings close={() => { setSetup(false); if (settings().aiReady) setPaste(false); }} /></Show>
    </div>
  );
}

export function AiSettings(p: { close: () => void }) {
  const [kind, setKind] = createSignal(settings().aiKind);
  const [key, setKey] = createSignal("");
  const [model, setModel] = createSignal(settings().aiModel);
  const [url, setUrl] = createSignal(settings().aiBase);
  const [busy, setBusy] = createSignal(false);
  const other = () => kind() === "other";
  const pick = async (k: "claude" | "other") => { setKind(k); if (await saveSetting("aiKind", k)) setModel(settings().aiModel); };
  const save = async () => {
    setBusy(true);
    const all: [string, string][] = [[other() ? "aiModelOther" : "aiModel", model()], ...(other() ? [["aiBase", url()] as [string, string]] : []), ...(key() ? [[other() ? "aiKeyOther" : "aiKey", key()] as [string, string]] : [])];
    let ok = true;
    for (const [k, v] of all) ok = ok && (await saveSetting(k, v));
    if (ok) {
      try {
        await call("ai_ask", { prompt: "Reply with the word OK.", photos: [] });
        say("The AI is connected.");
        p.close();
      } catch (err) { say(String(err), true); }
    }
    setBusy(false);
  };
  const remove = async () => { if (await saveSetting(other() ? "aiKeyOther" : "aiKey", "")) { setSettings({ ...settings() } as Settings); say("Key removed."); } };
  return (
    <Dialog title="AI settings" close={p.close}>
      <div class="row" style={{ gap: "8px" }}><Chips items={["claude", "other"] as const} value={kind()} pick={pick} label={(k) => (k === "claude" ? "Claude" : "Another service")} /></div>
      <form class="col" style={{ gap: "16px" }} onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Show when={other()}><label class="f">Address<input value={url()} placeholder="https://…/v1" onInput={(e) => setUrl(e.currentTarget.value)} /></label></Show>
        <label class="f">Key<input type="password" autocomplete="off" value={key()} placeholder={settings().hasAiKey ? "Saved. Type a new one to change it." : ""} onInput={(e) => setKey(e.currentTarget.value)} /></label>
        <Show when={other()} fallback={
          <label class="f">Model<select value={model()} onChange={(e) => setModel(e.currentTarget.value)}><option value="claude-haiku-5-5">Haiku 5.5, lowest price</option><option value="claude-sonnet-5-6">Sonnet 5.6, more careful</option></select></label>}>
          <label class="f">Model<input value={model()} onInput={(e) => setModel(e.currentTarget.value)} /></label>
        </Show>
        <p class="soft small">The text or photo you choose is sent to this service, which charges you for use. It's kept in this computer's own secure storage: Keychain on a Mac, Credential Manager on Windows.{settings().hasAiKey && !settings().aiKeySecure ? " That isn't available right now, so this key is kept in the library file instead." : ""} {other() ? "Works with services that follow the OpenAI format, and with an AI running on this computer." : <button type="button" class="link" style={{ height: "24px", padding: 0 }} onClick={() => void openUrl("https://platform.claude.com/")}>Get a Claude key</button>}</p>
        <div class="row"><Show when={settings().hasAiKey}><button type="button" class="link" onClick={remove}>Remove key</button></Show><span class="grow" /><button class="main" disabled={busy()}>{busy() ? "Checking…" : "Save and test"}</button></div>
      </form>
    </Dialog>
  );
}

export const AiButton = () => {
  const [open, setOpen] = createSignal(false);
  return <><button class="ghost" onClick={() => setOpen(true)}>AI settings</button><Show when={open()}><AiSettings close={() => setOpen(false)} /></Show></>;
};

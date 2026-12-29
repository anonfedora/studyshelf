import { type JSX, Match, Show, Switch, createEffect, onCleanup } from "solid-js";
import { base } from "./api";

export const paths = {
  library: "M4 4h5v16H4z M9 4h5v16H9z M15 5l4-1 3 15-4 1z", search: "M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14z M16 16l5 5", add: "M12 5v14 M5 12h14",
  notes: "M6 3h9l4 4v14H6z M9 11h7 M9 15h7", practice: "M4 20h4L20 8l-4-4L4 16z M13 7l4 4", progress: "M5 20v-7 M12 20V5 M19 20v-11", offline: "M12 4v11 M7 11l5 5 5-5 M4 20h16",
  back: "M15 5l-7 7 7 7", play: "M3 6h18v12H3z M10 9l5 3-5 3z", book: "M4 5h7a1 1 0 0 1 1 1v14a3 3 0 0 0-3-2H4z M20 5h-7a1 1 0 0 0-1 1v14a3 3 0 0 1 3-2h5z",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1 M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1", folder: "M3 6h6l2 3h10v10H3z",
  globe: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z M3 12h18 M12 3c6 6 6 12 0 18 M12 3c-6 6-6 12 0 18", more: "M5 12h.01 M12 12h.01 M19 12h.01",
  full: "M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5", sound: "M4 9v6h4l5 4V5L8 9z M17 9a4 4 0 0 1 0 6", mute: "M4 9v6h4l5 4V5L8 9z M17 9l5 6 M22 9l-5 6", close: "M6 6l12 12 M18 6L6 18",
};

export const Icon = (p: { name: keyof typeof paths; size?: number }) => (
  <svg aria-hidden="true" width={p.size ?? 22} height={p.size ?? 22} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={p.name === "more" ? 3 : 1.8} stroke-linecap="round" stroke-linejoin="round">
    <path d={paths[p.name]} />
  </svg>
);

export const arts = ["blocks", "data", "camera", "shapes", "music", "graph", "leaf"] as const;
const box = { width: "100%", height: "100%", viewBox: "0 0 320 180", preserveAspectRatio: "xMidYMid slice", "aria-hidden": true } as const;

/** A course cover: `art:name` is drawn here, `file:name` is a saved picture. */
export function Cover(p: { cover: string }) {
  const art = () => p.cover.replace("art:", "");
  return (
    <div class="cover">
      <Switch fallback={<svg {...box}><rect width="320" height="180" fill="#6b2a1f" /><path d="M0 128L320 96V180H0z" fill="#4c1c15" /><path d="M160 72l58 29v54l-58 29-58-29v-54z" fill="#c4553a" /><path d="M160 72l58 29-58 29-58-29z" fill="#ff9a78" /><path d="M160 130l58-29v54l-58 29z" fill="#8f3826" /><path d="M206 18l42 21v40l-42 21-42-21V39z" fill="#e0785a" /><path d="M206 18l42 21-42 21-42-21z" fill="#ffc3a8" /><path d="M206 60l42-21v40l-42 21z" fill="#a84831" /><path d="M70 104l26 13v26l-26 13-26-13v-26z" fill="#c4553a" /><path d="M70 104l26 13-26 13-26-13z" fill="#ff9a78" /></svg>}>
        <Match when={p.cover.startsWith("file:")}><img src={`${base()}/cover/${encodeURIComponent(p.cover.slice(5))}`} alt="" loading="lazy" decoding="async" /></Match>
        <Match when={art() === "data"}><svg {...box}><rect width="320" height="180" fill="#1d3a63" /><rect y="132" width="320" height="48" fill="#152b4b" /><path d="M96 112v34c0 12 29 20 64 20s64-8 64-20v-34z" fill="#3f78bd" /><ellipse cx="160" cy="112" rx="64" ry="19" fill="#6ea5e6" /><path d="M96 74v34c0 12 29 20 64 20s64-8 64-20V74z" fill="#5b93d6" /><ellipse cx="160" cy="74" rx="64" ry="19" fill="#8dbdf4" /><path d="M96 36v34c0 12 29 20 64 20s64-8 64-20V36z" fill="#7fb2ee" /><ellipse cx="160" cy="36" rx="64" ry="19" fill="#d3e7ff" /></svg></Match>
        <Match when={art() === "camera"}><svg {...box}><rect width="320" height="180" fill="#4a3b78" /><path d="M0 142h320v38H0z" fill="#35295a" /><path d="M152 128h16l22 52h-14l-16-36-16 36h-14z" fill="#1c1633" /><rect x="84" y="44" width="122" height="84" rx="12" fill="#221b3d" /><path d="M206 74l42-22v68l-42-22z" fill="#2f2553" /><circle cx="136" cy="86" r="32" fill="#8f7bd6" /><circle cx="136" cy="86" r="22" fill="#161029" /><circle cx="136" cy="86" r="12" fill="#c9bcff" /><circle cx="130" cy="79" r="4" fill="#fff" /><circle cx="188" cy="58" r="5" fill="#ff7d5c" /></svg></Match>
        <Match when={art() === "shapes"}><svg {...box}><rect width="320" height="180" fill="#e8b93c" /><circle cx="112" cy="92" r="56" fill="#d9482f" /><path d="M150 148L206 40l58 108z" fill="#1f3f8f" /><rect x="226" y="26" width="52" height="52" fill="#fff3d6" /><path d="M30 168C90 120 160 190 290 156" fill="none" stroke="#201a10" stroke-width="5" stroke-linecap="round" /></svg></Match>
        <Match when={art() === "music"}><svg {...box}><rect width="320" height="180" fill="#7a2348" /><path d="M0 50h320M0 70h320M0 90h320M0 110h320M0 130h320" stroke="#a94c74" stroke-width="2" /><g fill="#ffd1df"><ellipse cx="82" cy="120" rx="15" ry="11" transform="rotate(-20 82 120)" /><rect x="92" y="46" width="5" height="72" /><ellipse cx="152" cy="100" rx="15" ry="11" transform="rotate(-20 152 100)" /><rect x="162" y="30" width="5" height="68" /><path d="M92 46l75-16v16L92 62z" /><ellipse cx="236" cy="80" rx="15" ry="11" transform="rotate(-20 236 80)" /><rect x="223" y="82" width="5" height="68" /></g></svg></Match>
        <Match when={art() === "leaf"}><svg {...box}><rect width="320" height="180" fill="#1f5a46" /><circle cx="262" cy="36" r="58" fill="#f2c14e" /><path d="M0 132C80 112 200 152 320 124V180H0z" fill="#174435" /><path d="M72 158C60 70 130 26 236 30C244 116 180 172 72 158z" fill="#7cc78f" /><path d="M72 158C120 118 170 76 236 30C244 116 180 172 72 158z" fill="#55a672" /><path d="M54 172C110 124 166 80 236 30M112 124l-6-46M112 124l54 6M146 97l-4-42M146 97l54 2" fill="none" stroke="#e4f5dc" stroke-width="4" stroke-linecap="round" /></svg></Match>
        <Match when={art() === "graph"}><svg {...box}><rect width="320" height="180" fill="#d9d6cd" /><path d="M40 0v180M80 0v180M120 0v180M160 0v180M200 0v180M240 0v180M280 0v180M0 30h320M0 60h320M0 90h320M0 120h320M0 150h320" stroke="#bdb9ad" stroke-width="1.5" /><path d="M80 120C130 110 150 40 200 40S250 90 280 100V120z" fill="#8fb0dd" /><path d="M0 128C110 128 140 40 200 40S260 100 320 104" fill="none" stroke="#1c2b45" stroke-width="5" /><path d="M0 120h320M80 0v180" stroke="#1c2b45" stroke-width="2.5" /><circle cx="200" cy="40" r="8" fill="#d9482f" /></svg></Match>
      </Switch>
    </div>
  );
}

export const Bar = (p: { value: number; label: string; dim?: boolean }) => (
  <div class="bar" role="progressbar" aria-label={p.label} aria-valuenow={Math.round(p.value)} aria-valuemin="0" aria-valuemax="100">
    <div style={{ width: `${Math.min(100, Math.max(0, p.value))}%`, background: p.dim ? "#8a8a93" : undefined }} />
  </div>
);

export function Chips<T extends string>(p: { items: readonly T[]; value: T; pick: (v: T) => void; label?: (v: T) => string }) {
  return <>{p.items.map((v) => <button type="button" class="chip" aria-pressed={p.value === v} onClick={() => p.pick(v)}>{p.label?.(v) ?? v}</button>)}</>;
}

export function Dialog(p: { title: string; close: () => void; children: JSX.Element; wide?: boolean }) {
  let el!: HTMLDialogElement;
  createEffect(() => { if (!el.open) el.showModal(); });
  onCleanup(() => el.close());
  return (
    <dialog ref={el} classList={{ wide: p.wide }} onCancel={(e) => { e.preventDefault(); p.close(); }} onClick={(e) => { if (e.target === el) p.close(); }} aria-label={p.title}>
      <div class="dialog">
        <div class="row"><h2 class="grow">{p.title}</h2><button type="button" class="ghost square" aria-label="Close" onClick={() => p.close()}><Icon name="close" /></button></div>
        {p.children}
      </div>
    </dialog>
  );
}

export const Empty = (p: { title: string; text: string; children?: JSX.Element }) => (
  <div class="empty"><h2>{p.title}</h2><p>{p.text}</p><Show when={p.children}><div class="row">{p.children}</div></Show></div>
);

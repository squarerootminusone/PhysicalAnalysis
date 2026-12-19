// Keys. One listener for the page; a key goes to one viewer only: the one with focus inside it, else the one last
// clicked, else the one on screen (when only one is). So two viewers on a page never both react.
import type { KeyAction } from "./schema.ts";
import { esc } from "./util.ts";

export const DEFAULT_KEYS: Record<KeyAction, string[]> = {
  play: [" ", "k"], frameNext: ["ArrowRight", "."], framePrev: ["ArrowLeft", ","], secondNext: ["l", "Shift+ArrowRight"],
  secondPrev: ["j", "Shift+ArrowLeft"], start: ["Home", "0"], end: ["End"], faster: [">"], slower: ["<"], center: ["c"],
  fullscreen: ["f"], help: ["?"], gridPlay: ["g"], gridRestart: ["r"], nextEpisode: ["]", "n"], prevEpisode: ["[", "p"],
  toggleContacts: ["x"], toggleForces: ["v"],
};

export const KEY_TEXT: Record<KeyAction, string> = {
  play: "play or pause the inspected clip", frameNext: "next frame", framePrev: "previous frame", secondNext: "a second ahead",
  secondPrev: "a second back", start: "first frame", end: "last frame", faster: "faster", slower: "slower",
  center: "center the view on the object", fullscreen: "full screen", help: "this list", gridPlay: "play or pause the grid",
  gridRestart: "restart the grid", nextEpisode: "inspect the next clip", prevEpisode: "inspect the previous clip",
  toggleContacts: "contact points on or off", toggleForces: "force arrows on or off",
};

export interface KeyTarget {
  root: HTMLElement;
  bindings: Map<string, KeyAction>;
  act(a: KeyAction): void;
  visible(): boolean;
}

const targets = new Set<KeyTarget>();
let last: KeyTarget | null = null;
let installed = false;

const name = (e: KeyboardEvent) => {
  const k = e.key.length === 1 ? e.key : e.key;
  return e.shiftKey && k.length > 1 ? `Shift+${k}` : k;
};

function pick(e: KeyboardEvent): KeyTarget | null {
  const t = e.target as Node | null;
  for (const x of targets) if (t && x.root.contains(t) && t !== document.body) return x;
  if (last && targets.has(last) && last.visible()) return last;
  const vis = [...targets].filter(x => x.visible());
  return vis.length === 1 ? vis[0]! : null;
}

function onKey(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
  const t = e.target as HTMLElement;
  if (t.isContentEditable || /^(SELECT|TEXTAREA)$/.test(t.tagName) || (t.tagName === "INPUT" && !["range", "checkbox"].includes((t as HTMLInputElement).type))) return;
  if ((t.tagName === "BUTTON" || t.getAttribute?.("role") === "option" || t.getAttribute?.("role") === "tab") && (e.key === " " || e.key === "Enter")) return;
  const x = pick(e);
  if (!x) return;
  const a = x.bindings.get(name(e)) ?? x.bindings.get(e.key);
  if (!a) return;
  // arrows inside a widget that moves focus with them (chips, tabs, sliders, the grid) belong to the widget
  if (/^Arrow/.test(e.key) && !e.shiftKey && t !== x.root && t.closest?.("[role=group],[role=tablist],[role=slider],[role=listbox],[data-part=root]")) return;
  e.preventDefault();
  x.act(a);
}

export function register(t: KeyTarget): () => void {
  targets.add(t);
  t.root.addEventListener("pointerdown", () => { last = t; }, true);
  t.root.addEventListener("focusin", () => { last = t; });
  if (!installed) { addEventListener("keydown", onKey); installed = true; }
  return () => { targets.delete(t); if (last === t) last = null; };
}

export function bindingsOf(keys: Partial<Record<KeyAction, string[]>> | false | undefined): Map<string, KeyAction> {
  const m = new Map<string, KeyAction>();
  if (keys === false) return m;
  const all = { ...DEFAULT_KEYS, ...(keys ?? {}) };
  for (const [a, ks] of Object.entries(all) as [KeyAction, string[]][]) for (const k of ks) m.set(k, a);
  return m;
}

const ARROWS: Record<string, string> = { ArrowRight: "→", ArrowLeft: "←", ArrowUp: "↑", ArrowDown: "↓" };
const show = (k: string) => (k === " " ? "Space" : k.replace(/Arrow(Right|Left|Up|Down)/, m => ARROWS[m]!).replace("Shift+", "Shift "));

/** The key list as a dialog (Escape or the button closes it). */
export function helpDialog(host: HTMLElement, bindings: Map<string, KeyAction>): HTMLDialogElement {
  const byAction = new Map<KeyAction, string[]>();
  for (const [k, a] of bindings) byAction.set(a, [...(byAction.get(a) ?? []), k]);
  const d = document.createElement("dialog");
  d.className = "pa-help";
  d.setAttribute("aria-label", "Keys");
  d.innerHTML = `<h2>Keys</h2><dl>${[...byAction].map(([a, ks]) => `<dt>${ks.map(k => `<kbd>${esc(show(k))}</kbd>`).join(" ")}</dt><dd>${esc(KEY_TEXT[a])}</dd>`).join("")}</dl>
    <p>Keys act on the viewer you last clicked or focused. In the grid, arrows move between clips and Enter inspects one.</p>
    <form method="dialog"><button>Close</button></form>`;
  host.appendChild(d);
  return d;
}

/** One line of the main keys under the inspector. */
export function keyHint(bindings: Map<string, KeyAction>): string {
  const first = (a: KeyAction) => { for (const [k, x] of bindings) if (x === a) return show(k); return null; };
  const parts: [KeyAction, string][] = [["play", "play"], ["frameNext", "frame"], ["secondNext", "second"], ["nextEpisode", "next clip"], ["fullscreen", "full screen"], ["help", "all keys"]];
  return parts.map(([a, t]) => { const k = first(a); return k ? `<kbd>${esc(k)}</kbd> ${t}` : ""; }).filter(Boolean).join(" · ");
}

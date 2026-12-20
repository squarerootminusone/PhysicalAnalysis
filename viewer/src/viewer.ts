// The viewer: recording tabs, filters, a grid of episodes playing together, and an inspector for the episode
// chosen, with overlays, plots and keys. mount() is the entry point; everything is set by ClipsConfig.
import * as tabs from "@zag-js/tabs";
import { normalizeProps, spreadProps, VanillaMachine } from "@zag-js/vanilla";
import { defaultFilters, filterFrom, type Filter, type FilterHost } from "./filters.ts";
import { addContactSeries, bytesLoaded, duration, frameAt, loadEpisode, posedWith, type Episode } from "./format/episode.ts";
import { ObjectView } from "./objview.ts";
import { loadScene, type SceneTemplate } from "./format/scene.ts";
import { bindingsOf, helpDialog, register } from "./keys.ts";
import { defaultPanels, Panel } from "./panels.ts";
import type { ClipIndex, ClipsConfig, EpisodeEntry, GroupContact, KeyAction, Recording, Template, TemplateContext, ToggleName } from "./schema.ts";
import { addStyle } from "./style.ts";
import { fill } from "./template.ts";
import { clamp, esc, MB, resolve } from "./util.ts";

/** Play and pause as thin SVG shapes: the text glyphs (❚❚) render heavy and differ between fonts. */
const PLAY = `<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/></svg>`;
/** Copy (two sheets) and copied (a tick), for the clip-id buttons. */
const COPY = `<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8.5" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 3.6V3.4A1.6 1.6 0 0 0 8.9 1.8H4.1A1.6 1.6 0 0 0 2.5 3.4v5.2a1.6 1.6 0 0 0 1.6 1.6h.4" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`;
const COPIED = `<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><path d="M3 8.6l3.1 3.1L13 4.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const PAUSE = `<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><rect x="4" y="3" width="2.4" height="10" rx=".6" fill="currentColor"/><rect x="9.6" y="3" width="2.4" height="10" rx=".6" fill="currentColor"/></svg>`;
import { episodeGeoms, overlayDefaults, View, type Overlays } from "./view.ts";

/** What on("frame") listeners get: the inspector's frame and, with the object view, the groups touching the object. */
export interface FrameEvent {
  frame: number;
  /** Seconds. */
  t: number;
  entry: EpisodeEntry;
  episode: Episode;
  /** Groups touching the object (object frame), when the object view is on; else empty. */
  touching: GroupContact[];
}

/** Things a page adds to the inspected episode, e.g. a simulator rollout to compare (ClipsHandle.overlay). */
export interface Overlay {
  /** Extra series by name, one value per frame (NaN or null: none); panels can name them. */
  series?: Record<string, ArrayLike<number | null>>;
  /** Points on the object per frame, in the object's frame (black dots in the object view). */
  objectPoints?: (frame: number) => number[][] | null;
  /** A see-through blue copy of the object in the 3D view, at x y z qw qx qy qz per frame. */
  ghost?: (frame: number) => number[] | null;
}

/** What mount() returns: the viewer, to steer from a page or an agent's script. */
export interface ClipsHandle {
  /** Show recording `id`. */
  setRecording(id: string): Promise<void>;
  /** Inspect the k-th tile of the grid. */
  inspect(k: number): Promise<void>;
  /** Seek the inspector to frame f. */
  seek(f: number): void;
  /** The episodes that pass the filters, in grid order. */
  episodes(): EpisodeEntry[];
  /** The inspected episode's data, once loaded. */
  current(): { entry: EpisodeEntry; episode: Episode } | null;
  /** Resolves when the first recording is shown (rejects with the load error). */
  ready: Promise<void>;
  /** Listen to the inspector: "frame" (every frame change), "inspect" (a new episode). Returns the unsubscribe. */
  on(event: "frame" | "inspect", cb: (e: FrameEvent) => void): () => void;
  /** Play or pause the inspector (toggle without an argument). */
  play(on?: boolean): void;
  /** Redraw the current frame, e.g. after a page changed what an objectShader hook reads. */
  refresh(): void;
  /** Add (or with null remove) a page's overlay on the inspected episode; it lasts until the next episode. */
  overlay(o: Overlay | null): void;
  destroy(): void;
}

const TOGGLE_HTML: Record<ToggleName, string> = {
  contacts: `<label><input type="checkbox" data-o="contacts"> contacts</label>`, forces: `<label><input type="checkbox" data-o="forces"> forces</label>`,
  objectOnly: `<label><input type="checkbox" data-o="objectOnly"> object contacts only</label>`, goal: `<label><input type="checkbox" data-o="goal"> goal</label>`,
  keypoints: `<label><input type="checkbox" data-o="keypoints"> keypoints</label>`, forceScale: `<label>force scale <select class="pa-fscale"></select></label>`,
  map: `<label><input type="checkbox" data-v="map"> force map</label>`, touch: `<label><input type="checkbox" data-v="touch"> touch points</label>`,
  pads: `<label><input type="checkbox" data-v="pads"> touching pads</label>`,
};

const HUD_DEFAULT: Template[] = [
  "<b>t {t|2} s</b> · frame {frame}/{lastFrame}{?s.goals} · goals {s.goals}{/}",
  "{?s.kp_cm}keypoints {s.kp_cm|2} cm · {/}{?s.pos_cm}position {s.pos_cm|2} cm{/}{?s.rot_deg} · rotation {s.rot_deg|1}°{/}",
  ctx => ctx.source ? `contacts ${ctx.stats.ncon}, on the object ${ctx.stats.nobj} (normal force ${ctx.stats.fn.toFixed(1)} N) · ${ctx.source}`
    + (ctx.s.reward != null ? ` · reward ${ctx.s.reward.toFixed(2)}` : "") : (ctx.meta.physx ? "poses only, no contacts or forces" : ""),
];

/** Mount a viewer into root. */
export function mount(root: HTMLElement, config: ClipsConfig): ClipsHandle {
  addStyle();
  const cfg = config;
  const gridCfg = cfg.grid === false ? null : cfg.grid ?? {};
  const inspCfg = cfg.inspector === false ? null : cfg.inspector ?? {};
  const objCfg = inspCfg?.objectView ? (inspCfg.objectView === true ? {} : inspCfg.objectView) : null;
  const allToggles: ToggleName[] = ["contacts", "forces", "objectOnly", "goal", "keypoints", "forceScale",
    ...(objCfg && objCfg.toggles !== false ? ["map", "touch", "pads"] as ToggleName[] : [])];
  const togList: ToggleName[] = !inspCfg || inspCfg.toggles === false ? [] : Array.isArray(inspCfg.toggles) ? inspCfg.toggles : allToggles;
  const N = gridCfg ? gridCfg.tiles ?? 8 : 1;
  const speeds = cfg.speeds ?? [0.25, 0.5, 1, 2, 4];
  const bindings = bindingsOf(cfg.keys);
  const uid = Math.random().toString(36).slice(2, 8);
  root.classList.add("pa");
  const dark = cfg.theme === "dark" || (cfg.theme === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  if (dark) root.dataset.theme = "dark";
  // clip ids: copied, never shown (for handing a clip to an agent or the CLI); copyId() below
  const clipIdT = cfg.clipId === false ? null : cfg.clipId ?? "{ep.id}";
  const copyBtn = (cls: string, label: string, tab = 0) => clipIdT == null ? ""
    : `<button class="${cls}" type="button" aria-label="${label}" title="${label}${cfg.keys === false || tab < 0 ? "" : " (i)"}"${tab < 0 ? ' tabindex="-1"' : ""}>${COPY}</button>`;
  root.innerHTML = `
    <div class="pa-tabs"><div class="pa-tablist"></div></div>
    <div class="pa-content">
      <div class="pa-filters"></div>
      <div class="pa-bar">
        ${gridCfg ? `<button class="pa-play" type="button" title="Play or pause the grid (g)">Pause</button>
        <button class="pa-restart" type="button" title="Restart the grid (r)">Restart</button>
        <label>speed <select class="pa-speed">${speeds.map(s => `<option value="${s}"${s === 1 ? " selected" : ""}>${s}×</option>`).join("")}</select></label>` : ""}
        <span class="pa-count" aria-live="polite"></span><span class="pa-load"></span><span class="pa-sp"></span>
        ${cfg.keys === false ? "" : `<button class="pa-helpbtn" type="button" aria-label="Keys" title="Keys (?)">?</button>`}
      </div>
      <p class="pa-desc"></p>
      ${gridCfg ? `<div class="pa-grid" role="listbox" aria-label="Clips" aria-orientation="horizontal"></div>` : ""}
      ${inspCfg ? `<div class="pa-insp">
        <div class="pa-ihead"><span class="pa-iht"></span>${copyBtn("pa-copy", "Copy the clip's id")}</div>
        <div class="${objCfg ? "pa-views" : "pa-views1"}">
        <div class="pa-stage pa-big"><div class="pa-hud"></div>${inspCfg.title ? `<div class="pa-vt">${esc(inspCfg.title)}</div>` : ""}<div class="pa-flash" aria-hidden="true"></div>
          <div class="pa-pbar">
            <input class="pa-t" type="range" min="0" max="0" value="0" step="1" aria-label="Frame">
            <div class="pa-prow">
              <button class="pa-iplay" type="button" aria-label="Play">${PLAY}</button>
              <button class="pa-prev" type="button" aria-label="Previous frame">⏮</button>
              <button class="pa-next" type="button" aria-label="Next frame">⏭</button>
              <span class="pa-time"></span><span class="pa-sp"></span>
              <select class="pa-ispeed" aria-label="Playback speed">${speeds.map(s => `<option value="${s}"${s === 1 ? " selected" : ""}>${s}×</option>`).join("")}</select>
              <button class="pa-center" type="button" aria-label="Center on the object">⌖</button>
              <button class="pa-fs" type="button" aria-label="Full screen">⛶</button>
            </div>
          </div>
        </div>
        ${objCfg ? `<div class="pa-stage pa-objv"><div class="pa-hud pa-ohud"></div><div class="pa-vt">${esc(objCfg.title ?? "Object, fixed")}</div>
          ${objCfg.colorbar === false ? "" : `<div class="pa-cbar">force density 0 <i></i> <span>–</span></div>`}</div>` : ""}
        </div>
        ${togList.length ? `<div class="pa-tog">${togList.map(k => TOGGLE_HTML[k]).join("")}</div>` : ""}
        <div class="pa-panels"></div>
      </div>` : ""}
    </div>
    <div class="pa-sr" aria-live="polite"></div>`;
  const $ = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s);
  const note = $(".pa-load")!, live = $(".pa-sr")!, countEl = $(".pa-count")!;
  const say = (s: string) => { live.textContent = s; };
  const progress = () => { note.textContent = `loading… ${MB(bytesLoaded())}`; };
  const fail = (err: unknown) => {
    const msg = String((err as Error)?.message ?? err);
    note.innerHTML = `<span class="pa-err">could not load: ${esc(msg.length > 240 ? msg.slice(0, 240) + "…" : msg)}</span>`;
    console.error("physical-analysis:", err);
  };

  // ---- state
  let index: ClipIndex | null = null, base = "", recs: Recording[] = [], rec: Recording | null = null;
  let scene: SceneTemplate | null = null, list: EpisodeEntry[] = [], eps: (Episode | null)[] = [], cur = -1, token = 0;
  let filters: Filter[] = [];
  const filterEls = new Map<Filter, HTMLElement>();
  let gridPlay = gridCfg?.autoplay ?? true, gt = 0, ip = false, it = 0, last = performance.now(), visible = true, alive = true;

  // ---- clip ids
  async function copyText(text: string): Promise<boolean> {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* a sandboxed frame may refuse: the old way below */ }
    const prev = document.activeElement as HTMLElement | null, ta = document.createElement("textarea");
    ta.value = text; ta.readOnly = true; ta.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0";
    root.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove(); prev?.focus({ preventScroll: true });
    return ok;
  }
  const copyTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
  async function copyId(j: number, btn: HTMLElement | null): Promise<void> {
    const entry = list[j];
    if (!entry || clipIdT == null) return;
    const ok = await copyText(fill(clipIdT, ctxOf(entry, eps[j] ?? null, j === cur && insp ? insp.frame : 0)));
    say(ok ? "Copied the clip id" : "Could not copy the clip id");
    if (!btn) return;
    btn.innerHTML = ok ? COPIED : COPY; btn.classList.toggle("done", ok);
    clearTimeout(copyTimers.get(btn));
    copyTimers.set(btn, setTimeout(() => { btn.innerHTML = COPY; btn.classList.remove("done"); }, 1400));
  }

  // ---- tiles
  const grid = $(".pa-grid");
  const tileOverlays: Overlays = { ...overlayDefaults(true), ...(gridCfg?.overlays ?? {}) };
  const tiles: { el: HTMLElement; v: View; hud: HTMLElement; cap: HTMLElement }[] = [];
  if (grid) {
    grid.style.setProperty("--pa-cols", String(gridCfg?.columns ?? 4));
    for (let i = 0; i < N; i++) {
      const el = document.createElement("div");
      el.className = "pa-tile"; el.setAttribute("role", "option"); el.tabIndex = i === 0 ? 0 : -1; el.id = `pa-${uid}-t${i}`;
      el.innerHTML = `<div class="pa-stage"><div class="pa-thud" aria-hidden="true"></div>${copyBtn("pa-tcopy", "Copy this clip's id", -1)}</div><div class="pa-cap"></div>`;
      grid.appendChild(el);
      const v = new View(el.querySelector(".pa-stage")!, true, tileOverlays);
      let down: number[] | null = null;
      v.canvas.addEventListener("pointerdown", e => { down = [e.clientX, e.clientY]; });
      v.canvas.addEventListener("pointerup", e => { if (down && Math.hypot(e.clientX - down[0]!, e.clientY - down[1]!) < 5) void inspect(i); down = null; });
      el.querySelector(".pa-cap")!.addEventListener("click", () => void inspect(i));
      el.querySelector(".pa-tcopy")?.addEventListener("click", e => { e.stopPropagation(); void copyId(i, e.currentTarget as HTMLElement); });
      tiles.push({ el, v, hud: el.querySelector(".pa-thud")!, cap: el.querySelector(".pa-cap")! });
    }
    grid.addEventListener("keydown", e => {
      const i = tiles.findIndex(t => t.el === document.activeElement);
      if (i < 0) return;
      const n = tiles.filter(t => !t.el.hidden).length, cols = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
      const go = ({ ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols, Home: 0, End: n - 1 } as Record<string, number>)[e.key];
      if (go != null) { e.preventDefault(); focusTile(clamp(go, 0, n - 1)); }
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); void inspect(i); }
    });
  }
  const focusTile = (i: number) => { tiles.forEach((t, k) => { t.el.tabIndex = k === i ? 0 : -1; }); tiles[i]?.el.focus(); };

  // ---- inspector
  const big = $(".pa-big");
  const inspOverlays: Overlays = { ...overlayDefaults(false), ...(inspCfg?.overlays ?? {}) };
  const hook = inspCfg?.objectShader ?? null;
  const insp = big ? new View(big, false, inspOverlays, { aspect: inspCfg?.aspect, maxHeight: objCfg ? 620 : 540, hook,
    camera: inspCfg?.camera, ground: inspCfg?.ground }) : null;
  const objStage = $(".pa-objv");
  const objv = objStage && insp && objCfg ? new ObjectView(objStage, objCfg, hook, w => insp.heightFor(w)) : null;
  const listeners = { frame: new Set<(e: FrameEvent) => void>(), inspect: new Set<(e: FrameEvent) => void>() };
  let overlayNames: string[] = [];
  const panels: Panel[] = [];
  /** A series' settings: the embed's, then the shown recording's over them. */
  const seriesInfo = (n: string) => ({ ...cfg.series?.[n], ...rec?.series?.[n] });
  const panelHost = $(".pa-panels");
  let panelsFor: Episode | null = null;
  const seekTo = (f: number) => {
    if (!insp?.ep) return;
    insp.setFrame(clamp(f, 0, insp.ep.frames - 1));
    it = insp.ep.times[insp.frame]!; updInsp(); showBar();
  };
  const fscaleChoices = inspCfg?.overlays?.forceScales ?? [0.0005, 0.001, 0.003, 0.01];
  const fsel = $<HTMLSelectElement>(".pa-fscale");
  if (fsel) fsel.innerHTML = fscaleChoices.map(v => `<option value="${v}">${+(v * 100).toPrecision(3)} cm/N</option>`).join("");
  let fsPicked = inspCfg?.overlays?.forceScale != null;

  const ctxOf = (entry: EpisodeEntry, ep: Episode | null, frame: number, stats = { ncon: 0, nobj: 0, fn: 0 }): TemplateContext => {
    const s: Record<string, number | null> = {};
    if (ep) for (const [k, v] of ep.series) { const x = v[frame]; s[k] = x == null || Number.isNaN(x) ? null : x; }
    const frames = ep?.frames ?? entry.frames ?? 0, dt = ep?.dt ?? entry.dt ?? 0;
    return { rec: rec!, ep: entry, meta: { ...(ep?.header.meta ?? {}), ...entry.meta }, label: entry.label ?? entry.id,
      tag: entry.tag ?? (entry.ok ? "Success" : entry.ok === false ? "Failure" : ""), ok: !!entry.ok, frame, frames,
      lastFrame: Math.max(0, frames - 1), t: ep ? ep.times[frame]! : frame * dt, duration: ep ? duration(ep) : Math.max(0, frames - 1) * dt, s, stats,
      source: ep?.contacts ? ep.header.contacts?.source ?? "" : "" };
  };
  const tagHTML = (ctx: TemplateContext) => {
    if (cfg.tag === false) return "";
    const t = fill(cfg.tag ?? "{tag}", ctx);
    return t ? `<span class="pa-tag ${ctx.ep.ok === false ? "bad" : ctx.ep.ok ? "ok" : ""}">${esc(t)}</span>: ` : "";
  };
  // templates may hold <b>; everything else they produce is escaped
  const safe = (s: string) => esc(s).replace(/&lt;(\/?)b&gt;/g, "<$1b>");

  function updInsp(): void {
    const ep = insp?.ep;
    if (!insp || !ep || cur < 0) return;
    const f = insp.frame, ctx = ctxOf(list[cur]!, ep, f, insp.stats);
    const t = $<HTMLInputElement>(".pa-t")!;
    t.value = String(f);
    t.setAttribute("aria-valuetext", `${ctx.t.toFixed(2)} seconds, frame ${f}`);
    $(".pa-time")!.textContent = `${ctx.t.toFixed(2)} / ${ctx.duration.toFixed(2)} s`;
    $(".pa-hud")!.innerHTML = (inspCfg?.hud ?? HUD_DEFAULT).map(h => safe(fill(h, ctx))).filter(Boolean).join("<br>");
    if (objv) {
      objv.setFrame(f);
      const oh = $(".pa-ohud");
      if (oh) { const html = (objCfg?.hud ?? []).map(h => safe(fill(h, ctx))).filter(Boolean).join("<br>"); oh.innerHTML = html; oh.hidden = !html; }
    }
    for (const p of panels) p.draw(f);
    emit("frame");
  }
  function emit(kind: "frame" | "inspect"): void {
    const ep = insp?.ep;
    if (!ep || cur < 0 || !listeners[kind].size) return;
    const e: FrameEvent = { frame: insp!.frame, t: ep.times[insp!.frame]!, entry: list[cur]!, episode: ep, touching: objv?.touching ?? [] };
    for (const cb of listeners[kind]) { try { cb(e); } catch (err) { console.error("physical-analysis listener:", err); } }
  }

  const showBarState = { t: 0 as ReturnType<typeof setTimeout> | 0 };
  function showBar(): void {
    if (!big) return;
    big.classList.add("show");
    clearTimeout(showBarState.t);
    showBarState.t = setTimeout(() => { if (ip || !big.matches(":hover")) big.classList.remove("show"); }, 2500);
  }
  $(".pa-copy")?.addEventListener("click", e => void copyId(cur, e.currentTarget as HTMLElement));
  const iplay = $(".pa-iplay"), flash = $(".pa-flash");
  const setIcon = () => {
    if (!iplay || !big) return;
    iplay.innerHTML = ip ? PAUSE : PLAY;
    iplay.setAttribute("aria-label", ip ? "Pause" : "Play");
    big.classList.toggle("playing", ip);
  };
  function itoggle(): void {
    if (!insp?.ep) return;
    ip = !ip;
    if (ip && insp.frame >= insp.ep.frames - 1) it = insp.ep.times[0]!;
    setIcon();
    if (flash) { flash.innerHTML = ip ? PLAY : PAUSE; flash.classList.remove("go"); void flash.offsetWidth; flash.classList.add("go"); }
    showBar(); say(ip ? "Playing" : "Paused");
  }
  const speedOf = (sel: HTMLSelectElement | null) => (sel ? +sel.value : 1);
  const ispeed = $<HTMLSelectElement>(".pa-ispeed"), gspeed = $<HTMLSelectElement>(".pa-speed");
  const bump = (d: number) => { if (!ispeed) return; ispeed.selectedIndex = clamp(ispeed.selectedIndex + d, 0, ispeed.options.length - 1); showBar(); say(`speed ${ispeed.value}×`); };
  const fsToggle = () => { if (!big) return; if (document.fullscreenElement) void document.exitFullscreen(); else void big.requestFullscreen?.(); };
  if (big && insp) {
    big.addEventListener("pointermove", showBar);
    big.addEventListener("pointerleave", () => { clearTimeout(showBarState.t); showBarState.t = setTimeout(() => big.classList.remove("show"), 600); });
    let bdown: number[] | null = null;
    insp.canvas.addEventListener("pointerdown", e => { bdown = [e.clientX, e.clientY]; });
    insp.canvas.addEventListener("pointerup", e => { if (bdown && Math.hypot(e.clientX - bdown[0]!, e.clientY - bdown[1]!) < 5) itoggle(); bdown = null; });
    iplay!.addEventListener("click", itoggle);
    $(".pa-prev")!.addEventListener("click", () => seekTo(insp.frame - 1));
    $(".pa-next")!.addEventListener("click", () => seekTo(insp.frame + 1));
    $(".pa-t")!.addEventListener("input", e => seekTo(+(e.target as HTMLInputElement).value));
    $(".pa-center")!.addEventListener("click", () => insp.centerOnObject());
    $(".pa-fs")!.addEventListener("click", fsToggle);
    document.addEventListener("fullscreenchange", () => { insp.resize(); insp.draw(true); objv?.resize(); objv?.draw(true); });
    root.querySelectorAll<HTMLInputElement>(".pa-tog input[data-v]").forEach(cb => {
      if (!objv) return;
      const k = cb.dataset.v as "map" | "touch" | "pads";
      cb.checked = objv.cfg[k];
      cb.addEventListener("change", () => { objv.cfg[k] = cb.checked; objv.refresh(); });
    });
    root.querySelectorAll<HTMLInputElement>(".pa-tog input[data-o]").forEach(cb => {
      cb.checked = !!inspOverlays[cb.dataset.o as keyof Overlays];
      cb.addEventListener("change", () => { (insp.show as unknown as Record<string, boolean>)[cb.dataset.o!] = cb.checked; insp.refresh(); updInsp(); });
    });
    fsel?.addEventListener("change", () => { fsPicked = true; insp.show.forceScale = +fsel.value; insp.refresh(); });
  }

  async function inspect(j: number): Promise<void> {
    const ep = eps[j], entry = list[j];
    if (!ep || !entry) return;
    cur = j;
    tiles.forEach((t, k) => { t.el.setAttribute("aria-selected", String(k === j)); t.el.tabIndex = k === j ? 0 : -1; });
    if (insp && scene) {
      if (!fsPicked) {
        insp.show.forceScale = ep.header.contacts?.source === "physx" ? 0.01 : 0.001;
        if (fsel) { if (![...fsel.options].some(o => +o.value === insp.show.forceScale)) fsel.add(new Option(`${insp.show.forceScale * 100} cm/N`, String(insp.show.forceScale))); fsel.value = String(insp.show.forceScale); }
      }
      if (insp.ep) for (const n of overlayNames) insp.ep.series.delete(n);
      overlayNames = [];
      insp.ghostPose = null;
      await insp.load(scene, ep);
      if (objv) {
        const ob = ep.header.objectBody ?? scene.extras.objectBody ?? -1;
        objv.extraPoints = null;
        if (ob >= 0) objv.load(scene, ep, await episodeGeoms(ep), ob, new Set(scene.extras.objectGeoms ?? []));
      }
      it = ep.times[0]!;
      const t = $<HTMLInputElement>(".pa-t")!;
      t.max = String(ep.frames - 1);
      const pa = !ep.contacts;
      root.querySelectorAll<HTMLInputElement>('.pa-tog input[data-o="contacts"],.pa-tog input[data-o="forces"],.pa-tog input[data-o="objectOnly"]').forEach(x => { x.disabled = pa; });
      if (fsel) fsel.disabled = pa && !ep.applied;
      if (panelsFor !== ep && panelHost) {
        panelHost.innerHTML = ""; panels.length = 0;
        for (const spec of inspCfg?.panels ?? defaultPanels(ep)) { const p = new Panel(panelHost, spec, seekTo, seriesInfo); p.setEpisode(ep); panels.push(p); }
        panelsFor = ep;
      }
      const ctx = ctxOf(entry, ep, 0);
      const ih = $(".pa-ihead")!, iht = $(".pa-iht")!, hd = inspCfg?.header;
      iht.innerHTML = inspCfg?.headerHTML ? inspCfg.headerHTML(ctx)
        : hd === false || hd === "" ? "" : `${tagHTML(ctx)}${safe(fill(hd ?? "{label}", ctx))}${gridCfg ? ` <span class="pa-dim">(${esc(rec!.label)})</span>` : ""}`;
      ih.hidden = !iht.innerHTML && clipIdT == null;
      const cb = $(".pa-copy"); if (cb) cb.hidden = false;
      updInsp();
      emit("inspect");
      if (inspCfg?.autoplay && !ip) itoggle();
      say(`Inspecting ${ctx.tag ? ctx.tag + ": " : ""}${ctx.label}`);
    }
    cfg.onInspect?.(entry, rec!);
  }

  // ---- filters
  const host: FilterHost = {
    get rec() { return rec!; },
    get episodes() { return rec?.episodes ?? []; },
    others: (f: Filter) => (rec?.episodes ?? []).filter(e => filters.every(g => g === f || g.test(e))),
    changed: () => { for (const f of filters) f.update(host); void showList().catch(fail); },
  };
  const filterHost = $(".pa-filters")!;
  function mountFilters(): void {
    for (const f of filters) {
      let el = filterEls.get(f);
      if (!el) { el = document.createElement("div"); el.className = "pa-filter"; el.setAttribute("role", "group"); filterHost.appendChild(el); filterEls.set(f, el); }
      el.innerHTML = "";
      f.mount(el, host);
    }
    for (const f of filters) f.update(host);
  }

  function describe(): void {
    const d = $(".pa-desc")!;
    if (cfg.description === false || !rec) { d.hidden = true; return; }
    if (cfg.description) { d.textContent = list[0] ? fill(cfg.description, ctxOf(list[0], null, 0)) : ""; return; }
    let text = rec.desc ?? "";
    const by = rec.descBy;
    if (by) {
      const f = filters.find(x => x.value && (x as unknown as { spec?: { field?: string } }).spec?.field === by.field);
      const v = f?.value?.() ?? "";
      text = by.texts[v] ?? text;
    }
    d.textContent = text;
  }

  // ---- loading
  async function showList(): Promise<void> {
    if (!rec) return;
    const my = ++token, r = rec;
    const all = r.episodes.filter(e => filters.every(f => f.test(e)));
    list = all.slice(0, N);
    countEl.textContent = !gridCfg ? "" : all.length > list.length ? `showing ${list.length} of ${all.length}` : `${all.length} clip${all.length === 1 ? "" : "s"}`;
    describe();
    progress();
    const [sc, ...es] = await Promise.all([loadScene(resolve(r.scene, base), progress), ...list.map(e => loadEpisode(resolve(e.file, base), progress))]);
    if (my !== token || !alive) return;
    note.textContent = "";
    scene = sc;
    const og = new Set(sc.extras.objectGeoms ?? []);
    for (const e of es) { posedWith(e, sc.extras.kinematics); if (!e.series.has("contacts.count")) addContactSeries(e, og); }
    eps = es;
    await Promise.all(tiles.map(async (t, j) => {
      const e = es[j];
      t.el.hidden = !e;
      if (!e) return;
      await t.v.load(sc, e);
      const ctx = ctxOf(list[j]!, e, 0);
      t.cap.innerHTML = tagHTML(ctx) + safe(fill(gridCfg?.caption ?? "{label}", ctx));
      t.el.setAttribute("aria-label", `${ctx.tag ? ctx.tag + ": " : ""}${ctx.label}`);
    }));
    if (my !== token) return;
    gt = 0;
    panelsFor = null;
    if (list.length) await inspect(0);
    else if (big) { $(".pa-ihead")!.hidden = false; $(".pa-iht")!.textContent = "No clip passes the filters."; const cb = $(".pa-copy"); if (cb) cb.hidden = true; }
  }

  let tabMachine: VanillaMachine<any> | null = null;
  async function setRecording(id: string): Promise<void> {
    const r = recs.find(x => x.id === id);
    if (!r) throw new Error(`no recording ${id}`);
    rec = r;
    if (tabMachine) { const a = tabs.connect(tabMachine.service, normalizeProps); if (a.value !== id) a.setValue(id); }
    mountFilters();
    await showList();
  }

  function buildTabs(): void {
    const el = $(".pa-tabs")!, listEl = $(".pa-tablist")!;
    if (cfg.tabs === false || (cfg.tabs == null && recs.length < 2)) { el.hidden = true; return; }
    let grp: string | undefined;
    const triggers: HTMLButtonElement[] = [];
    for (const r of recs) {
      if (r.group !== grp) { grp = r.group; if (grp) { const s = document.createElement("span"); s.className = "pa-grp"; s.setAttribute("role", "presentation"); s.textContent = grp; listEl.appendChild(s); } }
      const b = document.createElement("button");
      b.type = "button"; b.className = "pa-tab"; b.textContent = r.label; b.dataset.value = r.id;
      listEl.appendChild(b); triggers.push(b);
    }
    const content = $(".pa-content")!;
    const m = new VanillaMachine(tabs.machine, {
      id: `pa-tabs-${uid}`, defaultValue: rec?.id, activationMode: "automatic", loopFocus: true,
      onValueChange: ({ value }) => { if (value && value !== rec?.id) setRecording(value).catch(fail); },
    });
    const render = () => {
      const a = tabs.connect(m.service, normalizeProps);
      spreadProps(el, a.getRootProps());
      spreadProps(listEl, a.getListProps());
      triggers.forEach(b => spreadProps(b, a.getTriggerProps({ value: b.dataset.value! })));
      const cp = a.getContentProps({ value: a.value ?? "" }) as Record<string, unknown>;
      delete cp.hidden;
      spreadProps(content, cp);
    };
    m.subscribe(render);
    m.start();
    render();
    tabMachine = m;
  }

  // ---- grid buttons, keys, loop
  const gplay = $(".pa-play");
  const setGridPlay = (on: boolean) => { gridPlay = on; if (gplay) gplay.textContent = on ? "Pause" : "Play"; };
  gplay?.addEventListener("click", () => setGridPlay(!gridPlay));
  $(".pa-restart")?.addEventListener("click", () => { gt = 0; });
  setGridPlay(gridPlay);
  let dialog: HTMLDialogElement | null = null;
  const help = () => { dialog ??= helpDialog(root, bindings); if (dialog.open) dialog.close(); else dialog.showModal(); };
  $(".pa-helpbtn")?.addEventListener("click", help);
  const step = (d: number) => { const n = list.length; if (n) void inspect((cur + d + n) % n).then(() => focusTile(cur)); };
  const sec = () => (insp?.ep ? Math.max(1, Math.round(1 / insp.ep.dt)) : 1);
  const toggleOverlay = (k: "contacts" | "forces") => {
    if (!insp) return;
    insp.show[k] = !insp.show[k];
    const cb = root.querySelector<HTMLInputElement>(`.pa-tog input[data-o="${k}"]`);
    if (cb) cb.checked = insp.show[k];
    insp.refresh(); updInsp(); say(`${k} ${insp.show[k] ? "on" : "off"}`);
  };
  const actions: Record<KeyAction, () => void> = {
    play: itoggle, frameNext: () => seekTo((insp?.frame ?? 0) + 1), framePrev: () => seekTo((insp?.frame ?? 0) - 1),
    secondNext: () => seekTo((insp?.frame ?? 0) + sec()), secondPrev: () => seekTo((insp?.frame ?? 0) - sec()),
    start: () => seekTo(0), end: () => seekTo(1e9), faster: () => bump(1), slower: () => bump(-1),
    center: () => insp?.centerOnObject(), fullscreen: fsToggle, help, gridPlay: () => setGridPlay(!gridPlay), gridRestart: () => { gt = 0; },
    nextEpisode: () => step(1), prevEpisode: () => step(-1), toggleContacts: () => toggleOverlay("contacts"), toggleForces: () => toggleOverlay("forces"),
    copyId: () => {                                 // the focused tile's clip, else the inspected one
      const f = tiles.findIndex(t => t.el === document.activeElement), j = f >= 0 ? f : cur;
      void copyId(j, j === cur ? $(".pa-copy") : tiles[j]?.el.querySelector<HTMLElement>(".pa-tcopy") ?? null);
    },
  };
  const io = new IntersectionObserver(es => { visible = es.some(x => x.isIntersecting); });
  io.observe(root);
  const unregister = cfg.keys === false ? () => {} : register({ root, bindings, act: a => actions[a](), visible: () => visible || document.fullscreenElement === big });

  function loop(now: number): void {
    if (!alive) return;
    requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!visible && document.fullscreenElement !== big) return;
    const shown = tiles.filter((t, j) => !t.el.hidden && eps[j]);
    if (gridPlay && shown.length) {
      gt += dt * speedOf(gspeed);
      const dur = Math.max(...shown.map(t => duration(t.v.ep!)));
      if (gt > dur + 1) gt = 0;
    }
    tiles.forEach((t, j) => {
      const e = eps[j];
      if (t.el.hidden || !e || t.v.ep !== e) return;
      t.v.setFrame(frameAt(e, e.times[0]! + gt));
      const ctx = ctxOf(list[j]!, e, t.v.frame);
      const txt = fill(gridCfg?.hud ?? "{t|1} s{?s.goals} · goals {s.goals}{/}", ctx);
      if (t.hud.textContent !== txt) t.hud.textContent = txt;
      t.v.draw();
    });
    if (insp?.ep) {
      if (ip) {
        it += dt * speedOf(ispeed);
        const f = Math.floor(frameAt(insp.ep, it));
        if (f >= insp.ep.frames - 1 && inspCfg?.loop) { if (it > insp.ep.times[insp.ep.frames - 1]! + 0.8) it = insp.ep.times[0]!; insp.setFrame(insp.ep.frames - 1); }
        else if (f >= insp.ep.frames - 1) { insp.setFrame(insp.ep.frames - 1); ip = false; setIcon(); big?.classList.add("show"); say("Paused at the end"); }
        else insp.setFrame(f);
        updInsp();
      }
      insp.draw();
      objv?.draw();
    }
  }

  const ready = (async () => {
    try {
      if (typeof cfg.index === "string") {
        base = cfg.base ?? new URL(cfg.index, location.href).href;
        const r = await fetch(cfg.index);
        if (!r.ok) throw new Error(`${cfg.index}: HTTP ${r.status}`);
        index = await r.json();
      } else { index = cfg.index; base = cfg.base ?? location.href; }
      if (!index || index.format !== "nabla.clips.index") throw new Error("the index is not a nabla.clips index (format field)");
      recs = cfg.recordings ? cfg.recordings.map(id => index!.recordings.find(r => r.id === id)).filter((r): r is Recording => !!r) : index.recordings;
      if (!recs.length) throw new Error("no recordings to show");
      filters = cfg.filters === false ? [] : cfg.filters ? cfg.filters.map(filterFrom) : defaultFilters(recs);
      rec = recs.find(r => r.id === cfg.recording) ?? recs[0]!;
      buildTabs();
      requestAnimationFrame(loop);
      await setRecording(rec.id);
    } catch (err) { fail(err); throw err; }
  })();
  ready.catch(() => {});

  return {
    setRecording, inspect, seek: seekTo, ready,
    episodes: () => rec?.episodes.filter(e => filters.every(f => f.test(e))) ?? [],
    current: () => (cur >= 0 && eps[cur] && list[cur] ? { entry: list[cur]!, episode: eps[cur]! } : null),
    play: on => { if (on === undefined || on !== ip) itoggle(); },
    on: (event, cb) => { listeners[event].add(cb); return () => { listeners[event].delete(cb); }; },
    refresh: () => { insp?.refresh(); objv?.refresh(); updInsp(); insp?.draw(true); objv?.draw(true); },
    overlay: o => {
      const ep = insp?.ep;
      if (!ep || !insp) return;
      for (const n of overlayNames) ep.series.delete(n);
      overlayNames = [];
      for (const [n, v] of Object.entries(o?.series ?? {})) {
        const a = new Float32Array(ep.frames);
        for (let i = 0; i < ep.frames; i++) { const x = v[i]; a[i] = x == null ? NaN : x; }
        ep.series.set(n, a); overlayNames.push(n);
      }
      insp.ghostPose = o?.ghost ?? null;
      if (objv) objv.extraPoints = o?.objectPoints ?? null;
      for (const p of panels) p.setEpisode(ep);
      insp.refresh(); objv?.refresh(); updInsp();
    },
    destroy: () => {
      alive = false; unregister(); io.disconnect(); tabMachine?.stop();
      for (const f of filters) f.destroy?.();
      for (const t of tiles) t.v.dispose();
      insp?.dispose(); objv?.dispose();
      root.innerHTML = ""; root.classList.remove("pa");
    },
  };
}

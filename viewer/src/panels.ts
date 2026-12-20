// Time-series panels under the inspector's view: any scalar series of the episode, linear / log / symlog, with
// reference lines, marks (goal ticks, success spans), a legend with the values at the frame, and a cursor. A click
// or drag seeks.
import type { Episode } from "./format/episode.ts";
import type { SeriesInfo, SeriesSpec, TimeSeriesPanel } from "./schema.ts";

const PALETTE = ["#1f6feb", "#e8590c", "#1a7f37", "#8b5cf6", "#c99700", "#d6336c", "#0b7285", "#8a8f98", "#5c940d", "#862e9c"];
const KNOWN: Record<string, string> = {
  "terms.reach": "#8a8f98", "terms.lift": "#1f6feb", "terms.goal": "#e8590c", "terms.bonus": "#c99700", "terms.act": "#8b5cf6",
  "terms.hit": "#1a7f37", "terms.near": "#1a7f37", "terms.far": "#d6336c",
};
const X0 = 44, PADR = 8;

interface Line { name: string; label: string; color: string; width: number; dash: number[]; data: Float32Array; tex?: string; help?: string }

declare global { interface Window { katex?: { renderToString(tex: string, opts?: Record<string, unknown>): string } } }

let tipEl: HTMLDivElement | null = null;
/** The one tooltip of all panels: the series' formula (KaTeX when the page has it) and its help. */
function tip(): HTMLDivElement {
  if (!tipEl) {                                  // in a .pa wrapper of its own on the body: the viewer's CSS is scoped
    const wrap = document.createElement("div");  // under .pa, and the viewer's host may be transformed (fixed would follow it)
    wrap.className = "pa"; wrap.style.cssText = "position:static;width:0;height:0;margin:0;padding:0;border:0";
    tipEl = document.createElement("div"); tipEl.className = "pa-stip"; tipEl.hidden = true;
    wrap.appendChild(tipEl); document.body.appendChild(wrap);
  }
  return tipEl;
}
const escHTML = (t: string) => t.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The default panels for an episode: distance to the goal, and the reward with its terms, where it has them. */
export function defaultPanels(ep: Episode): TimeSeriesPanel[] {
  const out: TimeSeriesPanel[] = [];
  const has = (n: string) => { const s = ep.series.get(n); return !!s && s.some(v => !Number.isNaN(v)); };
  const dist = has("kp_cm") ? "kp_cm" : has("pos_cm") ? "pos_cm" : null;
  if (dist) out.push({ kind: "timeseries", title: dist === "kp_cm" ? "keypoint distance to the goal (cm)" : "object distance to the goal (cm)",
    series: [{ name: dist, label: "distance", color: "#1f6feb", width: 2 }], y: { min: 0 }, thresholds: [{ y: 2, label: "2 cm" }],
    marks: has("goals") ? [{ series: "goals", mode: "ticks" }] : has("succ") ? [{ series: "succ", mode: "span" }] : [], height: 130, legendValues: false });
  if (has("reward")) out.push({ kind: "timeseries", title: "reward per step, symlog", series: ["reward", "terms.*"], scale: "symlog", linthresh: 0.02, height: 230 });
  if (has("contacts.fn")) out.push({ kind: "timeseries", title: "normal force on the object (N)", series: [{ name: "contacts.fn", label: "normal force", color: "#1f6feb", width: 1.6 }], y: { min: 0 }, height: 110, legendValues: true });
  return out;
}

export class Panel {
  readonly canvas: HTMLCanvasElement;
  private lines: Line[] = [];

  /** The legend entries drawn last: canvas pixels and the line, for the tooltip. */
  private boxes: { x0: number; x1: number; y0: number; y1: number; line: Line }[] = [];

  constructor(host: HTMLElement, readonly spec: TimeSeriesPanel, private readonly seek: (frame: number) => void,
              private readonly info: (name: string) => SeriesInfo | undefined = () => undefined) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "pa-plot";
    this.canvas.setAttribute("role", "img");
    host.appendChild(this.canvas);
    this.canvas.addEventListener("pointermove", e => this.hover(e));
    this.canvas.addEventListener("pointerleave", () => { tip().hidden = true; this.canvas.style.cursor = ""; });
    this.canvas.addEventListener("pointerdown", e0 => {
      const go = (e: PointerEvent) => { const f = this.frameAt(e.clientX); if (f != null) this.seek(f); };
      go(e0);
      const up = () => { removeEventListener("pointermove", go); removeEventListener("pointerup", up); };
      addEventListener("pointermove", go); addEventListener("pointerup", up);
    });
  }

  private hover(e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, t = tip();
    const b = this.boxes.find(b => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1 && (b.line.tex || b.line.help));
    this.canvas.style.cursor = b ? "help" : "";
    if (!b) { t.hidden = true; return; }
    const l = b.line, k = window.katex, theme = this.canvas.closest<HTMLElement>(".pa")?.dataset.theme;
    if (theme) t.parentElement!.dataset.theme = theme; else delete t.parentElement!.dataset.theme;
    const f = l.tex ? (k ? k.renderToString(l.tex, { throwOnError: false, displayMode: true }) : `<code>${escHTML(l.tex)}</code>`) : "";
    t.innerHTML = `<b>${escHTML(l.label)}</b>${f ? `<div class="pa-stex">${f}</div>` : ""}${l.help ? `<p>${escHTML(l.help)}</p>` : ""}`;
    t.hidden = false;
    const w = t.offsetWidth, h = t.offsetHeight;
    t.style.left = Math.max(8, Math.min(e.clientX + 14, innerWidth - w - 8)) + "px";
    t.style.top = (e.clientY + 16 + h > innerHeight - 8 ? e.clientY - 12 - h : e.clientY + 16) + "px";
  }

  private ep: Episode | null = null;
  /** The frames shown, first and last (the window). */
  private i0 = 0;
  private i1 = 0;

  private frameAt(clientX: number): number | null {
    const ep = this.ep;
    if (!ep) return null;
    const r = this.canvas.getBoundingClientRect(), u = (clientX - r.left - X0) / (r.width - X0 - PADR);
    return Math.max(0, Math.min(ep.frames - 1, Math.round(this.i0 + u * (this.i1 - this.i0))));
  }

  /** The window's frames: all, or where a series is above a level, widened by pad seconds. */
  private windowOf(ep: Episode): [number, number] {
    const w = this.spec.window, n = ep.frames;
    if (!w || w === "all") return [0, n - 1];
    const s = ep.series.get(w.series);
    if (!s) return [0, n - 1];
    let a = -1, b = -1;
    for (let i = 0; i < n; i++) if (s[i]! > (w.above ?? 0)) { if (a < 0) a = i; b = i; }
    if (a < 0) return [0, n - 1];
    const T = ep.times, pad = w.pad ?? 0;
    const ta = T[a]! - pad, tb = T[b]! + pad;
    while (a > 0 && T[a - 1]! >= ta) a--;
    while (b < n - 1 && T[b + 1]! <= tb) b++;
    return [a, Math.max(b, a + 1)];
  }

  /** Bind to an episode; false when none of the panel's series is in it (the panel hides). */
  setEpisode(ep: Episode): boolean {
    this.ep = ep;
    const specs: SeriesSpec[] = [];
    for (const s of this.spec.series) {
      const sp = typeof s === "string" ? { name: s } : s;
      if (sp.name.endsWith("*")) {
        const pre = sp.name.slice(0, -1);
        // a series a wildcard picks up is left out when it is zero (or missing) the whole episode, e.g. a reward term
        // whose weight is 0 in this run; a series named outright is drawn even then
        for (const [n, v] of ep.series) if (n.startsWith(pre) && v.some(x => x !== 0 && !Number.isNaN(x))) specs.push({ name: n });
      } else specs.push(sp);
    }
    let k = 0;
    const merged = specs.map(s => ({ ...this.info(s.name), ...s }));   // the panel's own settings over the recording's
    const shown = merged.filter(s => !s.hide && ep.series.get(s.name)?.some(v => !Number.isNaN(v)));
    this.lines = shown.map((s, i) => ({
      name: s.name, label: s.label ?? s.name.replace(/^terms\./, ""), width: s.width ?? (i === 0 ? 2 : 1.3), dash: s.dash ?? [],
      color: s.color ?? KNOWN[s.name] ?? (i === 0 && shown.length > 1 ? "currentColor" : PALETTE[k++ % PALETTE.length]!), data: ep.series.get(s.name)!,
      tex: s.tex, help: s.help,
    }));
    [this.i0, this.i1] = this.windowOf(ep);
    this.canvas.hidden = !this.lines.length;
    this.canvas.setAttribute("aria-label", `${this.spec.title ?? "plot"}: ${this.lines.map(l => l.label).join(", ")}`);
    return this.lines.length > 0;
  }

  draw(frame: number): void {
    const ep = this.ep;
    if (!ep || !this.lines.length) return;
    const c = this.canvas, sp = this.spec, H = sp.height ?? 130, W = c.clientWidth || 600, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); c.style.height = H + "px"; }
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const ink = getComputedStyle(c).color, i0 = this.i0, i1 = this.i1;
    const x = (i: number) => X0 + ((W - X0 - PADR) * (i - i0)) / Math.max(1, i1 - i0);
    g.font = "12px system-ui, sans-serif";
    // legend (and title), in as many rows as it needs
    let lx = X0 + 4, ly = 14;
    if (sp.title) { g.fillStyle = ink; g.globalAlpha = 0.75; g.fillText(sp.title, lx, ly); g.globalAlpha = 1; lx += g.measureText(sp.title).width + 16; }
    const showVals = sp.legendValues ?? true;
    this.boxes = [];
    if (this.lines.length > 1 || showVals) for (const l of this.lines) {
      const v = l.data[frame], txt = showVals ? `${l.label} ${v == null || Number.isNaN(v) ? "–" : (+v).toFixed(3)}` : l.label, w = g.measureText(txt).width;
      if (lx + 16 + w > W - PADR) { lx = X0 + 4; ly += 16; }
      this.boxes.push({ x0: lx - 2, x1: lx + 18 + w, y0: ly - 13, y1: ly + 4, line: l });
      g.strokeStyle = l.color === "currentColor" ? ink : l.color; g.lineWidth = 2.5; g.setLineDash(l.dash);
      g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + 12, ly - 4); g.stroke(); g.setLineDash([]);
      g.fillStyle = ink; g.fillText(txt, lx + 16, ly); lx += w + 30;
    }
    const top = ly + 10, bot = H - 18;
    // y mapping
    let lo = Infinity, hi = -Infinity;
    for (const l of this.lines) for (let i = i0; i <= i1; i++) { const v = l.data[i]!; if (!Number.isNaN(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    const scale = sp.scale ?? "linear", lt = sp.linthresh ?? 0.02;
    if (sp.y?.min != null) lo = sp.y.min;
    if (sp.y?.max != null) hi = sp.y.max;
    if (scale === "symlog") { lo = Math.min(0, lo); hi = Math.max(0.1, hi); }
    if (scale === "log") { lo = Math.max(lo, 1e-6); hi = Math.max(hi, lo * 10); }
    if (!(hi > lo)) hi = lo + 1;
    const tf = (v: number) => (scale === "symlog" ? Math.sign(v) * Math.log10(1 + Math.abs(v) / lt) : scale === "log" ? Math.log10(Math.max(v, 1e-12)) : v);
    const t0 = tf(lo), t1 = tf(hi);
    const y = (v: number) => top + (bot - top) * (1 - (tf(Math.max(lo, Math.min(hi, v))) - t0) / (t1 - t0 || 1));
    // marks
    for (const mk of sp.marks ?? []) {
      const s = ep.series.get(mk.series);
      if (!s) continue;
      g.fillStyle = mk.color ?? "#30c060"; g.globalAlpha = 0.16;
      if (mk.mode === "ticks") { for (let i = Math.max(1, i0); i <= i1; i++) if (s[i]! > s[i - 1]!) g.fillRect(x(i) - 1, top, 3, bot - top); }
      else { let a = -1; for (let i = i0; i <= i1 + 1; i++) { const on = i <= i1 && s[i]! > 0; if (on && a < 0) a = i; if (!on && a >= 0) { g.fillRect(x(a), top, x(i - 1) - x(a) + 1, bot - top); a = -1; } } }
      g.globalAlpha = 1;
    }
    // axes, grid, thresholds
    g.strokeStyle = ink; g.lineWidth = 1; g.globalAlpha = 0.3;
    g.beginPath(); g.moveTo(X0, top); g.lineTo(X0, bot); g.lineTo(W - PADR, bot); g.stroke();
    const ticks = scale === "symlog" ? [-100, -10, -1, -0.1, 0, 0.1, 1, 10, 100].filter(v => v >= lo && v <= hi)
      : scale === "log" ? [1e-4, 1e-3, 1e-2, 0.1, 1, 10, 100, 1000].filter(v => v >= lo && v <= hi) : niceTicks(lo, hi);
    g.fillStyle = ink; g.textAlign = "right";
    for (const v of ticks) {
      g.globalAlpha = v === 0 ? 0.35 : 0.12; g.beginPath(); g.moveTo(X0, y(v)); g.lineTo(W - PADR, y(v)); g.stroke();
      g.globalAlpha = 0.8; g.fillText(fmtTick(v), X0 - 5, y(v) + 4);
    }
    g.textAlign = "left";
    g.setLineDash([3, 3]);
    for (const th of sp.thresholds ?? []) {
      if (th.y < lo || th.y > hi) continue;
      g.globalAlpha = 0.45; g.beginPath(); g.moveTo(X0, y(th.y)); g.lineTo(W - PADR, y(th.y)); g.stroke();
      if (th.label) { g.globalAlpha = 0.75; g.fillText(th.label, X0 + 4, y(th.y) - 3); }
    }
    g.setLineDash([]); g.globalAlpha = 1;
    // lines (the first on top)
    for (const l of this.lines.slice().reverse()) {
      g.strokeStyle = l.color === "currentColor" ? ink : l.color; g.lineWidth = l.width; g.setLineDash(l.dash); g.beginPath();
      let on = false;
      const step = Math.max(1, Math.floor((i1 - i0) / (W * 2)));
      for (let i = i0; i <= i1; i += step) { const v = l.data[i]!; if (Number.isNaN(v)) { on = false; continue; } if (on) g.lineTo(x(i), y(v)); else g.moveTo(x(i), y(v)); on = true; }
      g.stroke(); g.setLineDash([]);
    }
    // time axis: whole seconds (or a nicer step) between the window's ends
    g.fillStyle = ink; g.globalAlpha = 0.75; g.textAlign = "center";
    const T = ep.times, ta = T[i0]!, tb = T[i1]!, xt = (t: number) => {
      let lo = i0, hi = i1;                                           // times can be uneven: place a tick by frame
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m]! <= t) lo = m; else hi = m; }
      return x(lo + (t - T[lo]!) / Math.max(1e-9, T[hi]! - T[lo]!));
    };
    const span = tb - ta, step = span > 40 ? 10 : span > 16 ? 2 : span > 6 ? 1 : span > 2.5 ? 0.5 : 0.2;
    for (let t = Math.ceil(ta / step) * step; t <= tb + 1e-9; t += step) {
      const px = xt(t);
      g.globalAlpha = 0.12; g.beginPath(); g.moveTo(px, bot); g.lineTo(px, bot + 3); g.stroke();
      const lab = String(+t.toFixed(1));
      if (px + g.measureText(lab).width / 2 < W - g.measureText("s").width - 6) { g.globalAlpha = 0.75; g.fillText(lab, px, H - 4); }
    }
    g.textAlign = "right"; g.fillText("s", W - 1, H - 4); g.textAlign = "left";
    g.globalAlpha = 1;
    if (frame >= i0 && frame <= i1) { g.strokeStyle = ink; g.lineWidth = 1; g.beginPath(); g.moveTo(x(frame), top); g.lineTo(x(frame), bot); g.stroke(); }
  }
}

function niceTicks(lo: number, hi: number): number[] {
  const span = hi - lo, step0 = span / 4, mag = 10 ** Math.floor(Math.log10(step0)), r = step0 / mag;
  const step = (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * mag, out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 * span; v += step) out.push(Math.abs(v) < 1e-12 * span ? 0 : v);
  return out;
}

const fmtTick = (v: number) => (Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(0) : String(+v.toPrecision(3))).replace("-", "−");

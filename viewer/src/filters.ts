// Filters of the episode grid. A filter is any object with the Filter interface; ChoiceFilter, RangeFilter and
// BoolFilter are built in (their UI is Zag's accessible toggle group and range slider). Within a filter the chosen
// values are OR; across filters AND. Counts show how many episodes each choice would leave, given the other filters.
import * as slider from "@zag-js/slider";
import * as toggle from "@zag-js/toggle-group";
import { normalizeProps, spreadProps, VanillaMachine } from "@zag-js/vanilla";
import type { BoolFilterSpec, ChoiceFilterSpec, EpisodeEntry, FieldValue, FilterSpec, RangeFilterSpec, Recording } from "./schema.ts";
import { esc } from "./util.ts";

/** What a filter sees of the viewer. */
export interface FilterHost {
  rec: Recording;
  /** Every episode of the recording. */
  episodes: EpisodeEntry[];
  /** The episodes that pass every filter but f (what f's counts are taken over). */
  others(f: Filter): EpisodeEntry[];
  /** Call after the filter's choice changed. */
  changed(): void;
}

/** A filter of the episode grid. Write a class with these members to add your own. */
export interface Filter {
  /** Unique among the viewer's filters. */
  readonly id: string;
  /** Build the UI into el. Called for each recording shown (el is emptied before). Hide el when there is nothing
   *  to choose (el.hidden = true). */
  mount(el: HTMLElement, host: FilterHost): void;
  /** Whether the episode passes. */
  test(ep: EpisodeEntry): boolean;
  /** Refresh counts and disabled states after any filter changed. */
  update(host: FilterHost): void;
  /** For an exclusive choice: the value chosen (the viewer's descBy uses it). */
  value?(): string | undefined;
  /** Go back to the default choice. */
  reset?(): void;
  destroy?(): void;
}

const str = (v: FieldValue | undefined) => (v == null ? "" : String(v));
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
let uid = 0;
const ALL = "__all__";

/** One toggle button per value of a field, with counts. */
export class ChoiceFilter implements Filter {
  readonly id: string;
  private sel: string[] = [];
  private machine: VanillaMachine<any> | null = null;
  private el: HTMLElement | null = null;
  private values: string[] = [];
  private readonly multiple: boolean;
  private readonly all: boolean;
  private labels: Record<string, string> = {};

  constructor(readonly spec: Omit<ChoiceFilterSpec, "kind">) {
    this.id = `choice:${spec.field}`;
    this.multiple = spec.multiple ?? true;
    this.all = spec.all ?? this.multiple;
  }

  private defaults(): string[] {
    const d = this.spec.default;
    const v = d == null ? [] : Array.isArray(d) ? d : [d];
    return v.filter(x => this.values.includes(x));
  }

  mount(el: HTMLElement, host: FilterHost): void {
    this.destroy();
    this.el = el;
    const f = this.spec.field;
    const seen = [...new Set(host.episodes.map(e => str(e.meta[f])))];
    const order = this.spec.order ?? [];
    this.values = [...order, ...seen.filter(v => !order.includes(v)).sort()];
    if (!seen.some(v => v !== "") || (this.values.length < 2 && !this.spec.order)) { el.hidden = true; this.sel = []; return; }
    el.hidden = false;
    this.labels = { ...(host.rec.descBy?.field === f ? host.rec.descBy.labels ?? {} : {}), ...(this.spec.labels ?? {}) };
    const keep = this.sel.filter(v => this.values.includes(v));
    this.sel = keep.length ? keep : this.defaults();
    if (!this.multiple && !this.sel.length) this.sel = [this.values.find(v => host.episodes.some(e => str(e.meta[f]) === v)) ?? this.values[0]!];
    const label = this.spec.label ?? cap(f);
    const items = [...(this.all ? [ALL] : []), ...this.values];
    el.innerHTML = `<span class="pa-flab" id="pa-fl-${++uid}">${esc(label)}</span><div class="pa-chips"></div>`;
    const group = el.querySelector<HTMLElement>(".pa-chips")!;
    group.setAttribute("aria-labelledby", `pa-fl-${uid}`);
    const buttons = items.map(v => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.value = v;
      b.innerHTML = `<span>${esc(v === ALL ? "All" : this.labels[v] ?? (cap(v) || "None"))}</span><small></small>`;
      group.appendChild(b);
      return b;
    });
    const current = () => (this.sel.length ? this.sel : this.all ? [ALL] : []);
    const m = new VanillaMachine(toggle.machine, {
      id: `pa-tg-${uid}`, multiple: this.multiple, deselectable: this.multiple, defaultValue: current(), loopFocus: true,
      onValueChange: ({ value }) => {
        const prev = current();
        let v = value;
        if (this.all) {
          if (v.includes(ALL) && !prev.includes(ALL)) v = [ALL];
          else if (v.length > 1) v = v.filter(x => x !== ALL);
          if (!v.length) v = [ALL];
        } else if (!v.length) v = prev;
        if (v.join("\u0000") !== value.join("\u0000")) { api().setValue(v); return; }
        this.sel = v.filter(x => x !== ALL);
        host.changed();
      },
    });
    const api = () => toggle.connect(m.service, normalizeProps);
    const render = () => {
      const a = api();
      spreadProps(group, a.getRootProps());
      buttons.forEach(b => spreadProps(b, a.getItemProps({ value: b.dataset.value!, disabled: b.disabled })));
    };
    m.subscribe(render);
    m.start();
    render();
    this.machine = m;
    this.update(host);
  }

  test(ep: EpisodeEntry): boolean {
    return !this.sel.length || this.sel.includes(str(ep.meta[this.spec.field]));
  }

  update(host: FilterHost): void {
    if (!this.el || this.el.hidden) return;
    const pool = host.others(this), f = this.spec.field, n = new Map<string, number>();
    for (const e of pool) { const v = str(e.meta[f]); n.set(v, (n.get(v) ?? 0) + 1); }
    this.el.querySelectorAll<HTMLButtonElement>("button[data-value]").forEach(b => {
      const v = b.dataset.value!, c = v === ALL ? pool.length : n.get(v) ?? 0;
      b.querySelector("small")!.textContent = String(c);
      const off = c === 0 && !this.sel.includes(v) && v !== ALL;
      if (b.disabled !== off) { b.disabled = off; b.toggleAttribute("data-disabled", off); }
      b.setAttribute("aria-label", `${b.querySelector("span")!.textContent}, ${c} episode${c === 1 ? "" : "s"}`);
    });
  }

  value(): string | undefined { return this.multiple ? undefined : this.sel[0]; }
  reset(): void { this.sel = this.defaults(); }
  destroy(): void { this.machine?.stop(); this.machine = null; }
}

/** Yes / no over a boolean field (a ChoiceFilter over "true" and "false"). */
export class BoolFilter extends ChoiceFilter {
  constructor(spec: Omit<BoolFilterSpec, "kind">) {
    super({ field: spec.field, label: spec.label, order: ["true", "false"], multiple: true,
      labels: { true: spec.trueLabel ?? "Yes", false: spec.falseLabel ?? "No" } });
  }
}

/** A two-thumb slider over a numeric field. */
export class RangeFilter implements Filter {
  readonly id: string;
  private lo = -Infinity;
  private hi = Infinity;
  private min = 0;
  private max = 1;
  private machine: VanillaMachine<any> | null = null;
  private el: HTMLElement | null = null;

  constructor(readonly spec: Omit<RangeFilterSpec, "kind">) { this.id = `range:${spec.field}`; }

  mount(el: HTMLElement, host: FilterHost): void {
    this.destroy();
    this.el = el;
    const vals = host.episodes.map(e => e.meta[this.spec.field]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (!vals.length) { el.hidden = true; return; }
    el.hidden = false;
    this.min = this.spec.min ?? Math.min(...vals);
    this.max = this.spec.max ?? Math.max(...vals);
    if (this.max <= this.min) this.max = this.min + 1;
    const step = this.spec.step ?? (Number.isInteger(this.min) && Number.isInteger(this.max) && vals.every(Number.isInteger) ? 1 : (this.max - this.min) / 100);
    const start = [Math.max(this.min, this.lo), Math.min(this.max, this.hi)];
    const unit = this.spec.unit ? ` ${this.spec.unit}` : "";
    const fmt = (v: number) => (Number.isInteger(step) ? String(Math.round(v)) : v.toFixed(2)) + unit;
    const label = this.spec.label ?? cap(this.spec.field);
    el.innerHTML = `<span class="pa-flab"></span><div class="pa-range"><div class="pa-rctl"><div class="pa-rtrack"><div class="pa-rrange"></div></div>
      <div class="pa-rthumb"><input></div><div class="pa-rthumb"><input></div></div><output class="pa-rval"></output><small></small></div>`;
    const q = <T extends Element>(s: string) => el.querySelector<T>(s)!;
    const thumbs = [...el.querySelectorAll<HTMLElement>(".pa-rthumb")];
    const m = new VanillaMachine(slider.machine, {
      id: `pa-sl-${++uid}`, min: this.min, max: this.max, step, defaultValue: start, minStepsBetweenThumbs: 0,
      "aria-label": [`${label}, from`, `${label}, to`], getAriaValueText: ({ value }) => fmt(value),
      onValueChangeEnd: ({ value }) => {
        this.lo = value[0]! <= this.min ? -Infinity : value[0]!;
        this.hi = value[1]! >= this.max ? Infinity : value[1]!;
        host.changed();
      },
    });
    const render = () => {
      const a = slider.connect(m.service, normalizeProps);
      spreadProps(q(".pa-flab"), a.getLabelProps());
      spreadProps(q(".pa-range"), a.getRootProps());
      spreadProps(q(".pa-rctl"), a.getControlProps());
      spreadProps(q(".pa-rtrack"), a.getTrackProps());
      spreadProps(q(".pa-rrange"), a.getRangeProps());
      thumbs.forEach((t, i) => { spreadProps(t, a.getThumbProps({ index: i })); spreadProps(t.querySelector("input")!, a.getHiddenInputProps({ index: i })); });
      q<HTMLOutputElement>(".pa-rval").textContent = `${fmt(a.value[0]!)} – ${fmt(a.value[1]!)}`;
    };
    q(".pa-flab").textContent = label;
    m.subscribe(render);
    m.start();
    render();
    this.machine = m;
    this.update(host);
  }

  test(ep: EpisodeEntry): boolean {
    const v = ep.meta[this.spec.field];
    if (this.lo === -Infinity && this.hi === Infinity) return true;
    return typeof v === "number" && v >= this.lo && v <= this.hi;
  }

  update(host: FilterHost): void {
    if (!this.el || this.el.hidden) return;
    const n = host.others(this).filter(e => this.test(e)).length;
    this.el.querySelector("small")!.textContent = String(n);
  }

  reset(): void { this.lo = -Infinity; this.hi = Infinity; }
  destroy(): void { this.machine?.stop(); this.machine = null; }
}

/** A built-in filter from its spec. */
export function filterFrom(spec: FilterSpec | Filter): Filter {
  if (typeof (spec as Partial<Filter>).test === "function") return spec as Filter;
  if (!("kind" in spec)) throw new Error("a filter needs kind (choice, range, bool) or the Filter methods");
  if (spec.kind === "choice") return new ChoiceFilter(spec);
  if (spec.kind === "range") return new RangeFilter(spec);
  if (spec.kind === "bool") return new BoolFilter(spec);
  throw new Error(`unknown filter kind ${(spec as { kind: string }).kind}`);
}

/** The default filters for a recording set: the episode set (exclusive) and the tool, where episodes have them. */
export function defaultFilters(recs: Recording[]): Filter[] {
  const any = (f: string) => recs.some(r => r.episodes.some(e => str(e.meta[f]) !== ""));
  const out: Filter[] = [];
  if (any("set")) out.push(new ChoiceFilter({ field: "set", label: "Episodes", multiple: false, default: "" }));
  if (any("tool")) out.push(new ChoiceFilter({ field: "tool", label: "Tool" }));
  return out;
}

// Text templates: "{tag}: {label}", "{t|1} s", "{?s.goals} · goals {s.goals}{/}". See schema.ts Template.
import type { Template, TemplateContext } from "./schema.ts";

type Part = { text: string } | { path: string[]; digits: number | null } | { cond: string[]; body: Part[] };

function get(ctx: unknown, path: string[]): unknown {
  let v: unknown = ctx;
  for (const k of path) {
    if (v == null) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

function has(v: unknown): boolean {
  return v != null && v !== false && v !== "" && !(typeof v === "number" && Number.isNaN(v));
}

/** Path of a field: "s.terms.reach" -> ["s", "terms.reach"] (series names keep their dots). */
function splitPath(p: string): string[] {
  const parts = p.split(".");
  if ((parts[0] === "s" || parts[0] === "meta") && parts.length > 2) return [parts[0], parts.slice(1).join(".")];
  return parts;
}

function parse(src: string): Part[] {
  const root: Part[] = [], stack: Part[][] = [root];
  const re = /\{(\?)?([^{}|]*)(?:\|(\d+))?\}|\{\/\}/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const cur = stack[stack.length - 1]!;
    if (m.index > last) cur.push({ text: src.slice(last, m.index) });
    last = re.lastIndex;
    if (m[0] === "{/}") { if (stack.length > 1) stack.pop(); continue; }
    const path = splitPath(m[2]!.trim());
    if (m[1]) { const body: Part[] = []; cur.push({ cond: path, body }); stack.push(body); }
    else cur.push({ path, digits: m[3] != null ? +m[3] : null });
  }
  if (last < src.length) stack[stack.length - 1]!.push({ text: src.slice(last) });
  return root;
}

function render(parts: Part[], ctx: TemplateContext): string {
  let out = "";
  for (const p of parts) {
    if ("text" in p) out += p.text;
    else if ("cond" in p) { if (has(get(ctx, p.cond))) out += render(p.body, ctx); }
    else {
      const v = get(ctx, p.path);
      if (!has(v)) out += v === false ? "no" : "–";
      else if (typeof v === "number") out += p.digits != null ? v.toFixed(p.digits) : String(+v.toPrecision(6));
      else out += String(v);
    }
  }
  return out;
}

const compiled = new Map<string, Part[]>();

/** The template's text for ctx (plain text; escape it before putting it into HTML). */
export function fill(t: Template, ctx: TemplateContext): string {
  if (typeof t === "function") return t(ctx);
  let parts = compiled.get(t);
  if (!parts) { parts = parse(t); compiled.set(t, parts); }
  return render(parts, ctx);
}

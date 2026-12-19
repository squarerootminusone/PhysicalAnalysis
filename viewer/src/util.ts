// Small helpers.
export const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** URL of a file the index names, relative to base. */
export const resolve = (path: string, base: string): string => new URL(path, base).href;

export const MB = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`;

/** The 3D background: the stage's --pa-stage colour (light #d9dfe6, dark #1d2127). */
export function stageColor(el: HTMLElement): string {
  return getComputedStyle(el).getPropertyValue("--pa-stage").trim() || "#d9dfe6";
}
/** Whether the viewer around el uses the dark theme. */
export function isDark(el: HTMLElement): boolean {
  return el.closest<HTMLElement>(".pa")?.dataset.theme === "dark";
}

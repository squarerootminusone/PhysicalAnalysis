// Small helpers.
export const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** URL of a file the index names, relative to base. */
export const resolve = (path: string, base: string): string => new URL(path, base).href;

export const MB = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`;

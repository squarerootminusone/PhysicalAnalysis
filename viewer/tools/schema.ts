// JSON Schema from the interfaces in src/schema.ts (the only definition): schema/<Type>.json, and a copy under
// src/physical_analysis/schema/ for `python -m physical_analysis validate`. CI runs this with --check, which fails
// when the committed files differ from what the interfaces give.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createGenerator } from "ts-json-schema-generator";

const TYPES = ["ClipIndex", "ClipHeader", "SceneExtras", "FilterSpec", "TimeSeriesPanel", "OverlayConfig"];
const check = process.argv.includes("--check");
const here = new URL("..", import.meta.url).pathname;
const gen = createGenerator({ path: `${here}src/schema.ts`, tsconfig: `${here}tsconfig.json`, skipTypeCheck: true, functions: "hide", additionalProperties: true });
const outs = [`${here}schema`, `${here}../src/physical_analysis/schema`];
let stale = 0;
for (const t of TYPES) {
  const text = JSON.stringify(gen.createSchema(t), null, 1) + "\n";
  for (const dir of outs) {
    const p = `${dir}/${t}.json`;
    if (check) {
      let old = "";
      try { old = readFileSync(p, "utf8"); } catch {}
      if (old !== text) { console.error(`stale: ${p} (run npm run schema)`); stale++; }
    } else { mkdirSync(dir, { recursive: true }); writeFileSync(p, text); }
  }
}
if (stale) process.exit(1);
console.log(check ? "schemas match src/schema.ts" : `wrote ${TYPES.length} schemas to ${outs.join(", ")}`);

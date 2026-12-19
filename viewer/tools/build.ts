// Builds dist/: physical-analysis.js (one <script>, three.js included, window.PhysicalAnalysis), physical-analysis.mjs (an ES module,
// three.js left to the page's import map or bundler) and types/ (the .d.ts files, schema.ts among them).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const banner = { js: `/* physical-analysis ${pkg.version} | Apache-2.0 | github.com/squarerootminusone/physical-analysis | three.js (MIT), Zag (MIT), @mcap/core (MIT), fzstd (MIT) */` };
const common = { entryPoints: ["src/index.ts"], bundle: true, minify: true, sourcemap: true, target: "es2022", banner, legalComments: "none" as const };
await build({ ...common, format: "iife", globalName: "PhysicalAnalysis", outfile: "dist/physical-analysis.js" });
await build({ ...common, format: "esm", outfile: "dist/physical-analysis.mjs", external: ["three", "three/*"] });
execFileSync("npx", ["tsc", "-p", "."], { stdio: "inherit" });
console.log("built dist/physical-analysis.js, dist/physical-analysis.mjs, dist/types");

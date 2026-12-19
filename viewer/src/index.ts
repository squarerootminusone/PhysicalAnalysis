// physical-analysis: a viewer for clip folders (docs/format.md, README.md).
//   import { mount } from "physical-analysis";      or <script src="physical-analysis.js"> -> window.PhysicalAnalysis
//   mount(document.getElementById("clips"), { index: "clips/index.json" });
export { mount, type ClipsHandle, type FrameEvent, type Overlay } from "./viewer.ts";
/** The bundled three.js, for objectShader hooks that need its types (Vector3, Vector4 uniforms). */
export * as THREE from "three";
export { BoolFilter, ChoiceFilter, RangeFilter, defaultFilters, filterFrom, type Filter, type FilterHost } from "./filters.ts";
export { parseEpisode, type Episode, type ContactTrack, type ClipEvent } from "./format/episode.ts";
export { fill } from "./template.ts";
export { DEFAULT_KEYS } from "./keys.ts";
export type * from "./schema.ts";
export const version = "1.0.0";

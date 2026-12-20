/**
 * The data and configuration types of physical-analysis. These interfaces are the only definition: `npm run schema`
 * generates JSON Schema from them (viewer/schema/*.json, copied to physical_analysis/schema for
 * `python -m physical_analysis validate`), and dist/*.d.ts ships them for editors and agents.
 *
 * A clip folder: index.json (ClipIndex), scenes/<hash>.glb (glTF with SceneExtras), and one MCAP file per episode
 * (ClipHeader in its "clip" metadata). See docs/format.md.
 */

/** A value of an episode field: what filters and caption templates read. */
export type FieldValue = string | number | boolean | null;

/** index.json: the recordings of a clip folder. */
export interface ClipIndex {
  format: "nabla.clips.index";
  version: 1;
  recordings: Recording[];
}

/** One recording: a set of episodes of one setup (policy, scene, engine), shown as one tab. */
export interface Recording {
  /** Unique within the index; also the folder of its episode files. */
  id: string;
  /** The tab's text. */
  label: string;
  /** Tabs with the same group sit together under the group's name. */
  group?: string;
  /** Text shown above the grid. */
  desc?: string;
  /** Text and labels that depend on the value of one episode field, e.g. a different description per episode set. */
  descBy?: DescBy;
  /** The scene .glb, relative to index.json. */
  scene: string;
  /** Per series name: label, colour, hide, formula and help for this recording's episodes (over ClipsConfig.series). */
  series?: Record<string, SeriesInfo>;
  episodes: EpisodeEntry[];
}

/** Descriptions that depend on the value an exclusive ChoiceFilter has chosen for one field. */
export interface DescBy {
  field: string;
  /** Description per field value. */
  texts: Record<string, string>;
  /** Label per field value (used by a ChoiceFilter on this field when it has no labels of its own). */
  labels?: Record<string, string>;
}

/** An episode as the index lists it: enough to filter and caption it without opening its file. */
export interface EpisodeEntry {
  /** Unique within the index ("<recording>/<name>"). */
  id: string;
  /** The MCAP file, relative to index.json. */
  file: string;
  /** File size in bytes (shown while loading). */
  bytes?: number;
  frames?: number;
  /** Seconds between frames. */
  dt?: number;
  /** One-line description (the default caption). */
  label?: string;
  /** Whether the episode succeeded (the default caption colours its tag by it). */
  ok?: boolean;
  /** A short tag before the caption, e.g. "6 goals" (default: "Success" or "Failure" from ok). */
  tag?: string;
  /** The fields filters and templates read: tool, set, goals, seed, ... Free-form. */
  meta: Record<string, FieldValue>;
}

/** The "clip" metadata record of an episode file (JSON in its "json" key). */
export interface ClipHeader {
  format: "nabla.clips";
  version: 1;
  frames: number;
  dt: number;
  /** Bodies per pose; the scene's bodies in order. */
  nbody: number;
  scene: string;
  /** Names of the scalar series, in the order of the /clip/scalars blocks. Dotted names group: "terms.reach". */
  series: string[];
  meta: Record<string, FieldValue>;
  ncontacts: number;
  napplied?: number;
  /** Where the contacts come from; null when the episode has none. */
  contacts: ContactInfo | null;
  /** Points in the object body's frame, drawn on the object and on the goal. */
  keypoints?: number[][];
  /** Index of the body the task is about. */
  objectBody?: number;
  /** "bodies": body poses stored (/clip/poses); "qpos": generalized positions (/clip/qpos), posed with the
   *  scene's kinematics. Absent means "bodies". */
  poses?: "bodies" | "qpos";
}

export interface ContactInfo {
  /** "nablaengine", "mujoco", "physx", ... */
  source: string | null;
  /** Solver settings, free text. */
  solver: string | null;
  convention: string;
}

/** scenes[0].extras.nablaClips of a scene .glb. */
export interface SceneExtras {
  version: 1;
  /** Body names, in pose order. Body nodes carry extras.body = their index. */
  bodies: string[];
  /** Names of the geoms that contacts refer to (the physics model's geom ids). */
  contactGeoms: string[];
  /** Contact-geom ids that belong to the object (the "object contacts only" overlay). */
  objectGeoms: number[];
  objectBody: number | null;
  keypoints?: number[][];
  /** Names of negative contact-geom ids (groups of an engine that merges contacts, e.g. PhysX: -5 "object"). */
  virtualGeoms?: Record<string, string>;
  /** The body tree for qpos-mode episodes (MuJoCo's mj_kinematics rules). */
  kinematics?: Kinematics;
  /** Named groups of contact geoms (finger pads, sensor patches): the object view labels, colours and draws their
   *  contacts per group. Without groups each contact geom is its own group, named by contactGeoms. */
  contactGroups?: ContactGroup[];
}

/** A named set of contact geoms, e.g. one fingertip pad. */
export interface ContactGroup {
  name: string;
  /** CSS colour; default from a palette. */
  color?: string;
  /** Contact-geom ids (indices of contactGeoms) in the group. */
  geoms: number[];
  /** Scene geoms (their extras.geom names) the object view draws, see-through, where the group touches. */
  nodes?: string[];
}

export interface Kinematics {
  nq: number;
  /** The model's reference qpos (hinge and slide angles count from it). */
  qpos0: number[];
  /** Per body, in pose order; body 0 is the world. */
  bodies: KinematicBody[];
}

export interface KinematicBody {
  parent: number;
  /** Position and orientation (w x y z) in the parent's frame. */
  pos: number[];
  quat: number[];
  joints: KinematicJoint[];
}

export interface KinematicJoint {
  /** 0 free, 1 ball, 2 slide, 3 hinge (MuJoCo's mjtJoint). */
  type: 0 | 1 | 2 | 3;
  qposadr: number;
  /** Anchor and axis in the body's frame. */
  pos: number[];
  axis: number[];
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Embed configuration                                                                                          */
/* ------------------------------------------------------------------------------------------------------------ */

/**
 * A text template: a string with fields in braces, or a function of the context.
 * `{label}`, `{meta.tool}`, `{t|1}` (1 decimal), `{s.reward|3}` (series value at the frame), `{stats.ncon}`.
 * `{?s.goals} · goals {s.goals}{/}` shows its inside only when the field has a value (not null, not false, not "").
 * Fields: see TemplateContext.
 */
export type Template = string | ((ctx: TemplateContext) => string);

/** What templates can read. */
export interface TemplateContext {
  rec: Recording;
  ep: EpisodeEntry;
  /** ep.meta, plus the header's meta once the file is loaded. */
  meta: Record<string, FieldValue>;
  label: string;
  /** ep.tag, or Success / Failure. */
  tag: string;
  ok: boolean;
  frame: number;
  frames: number;
  /** frames - 1. */
  lastFrame: number;
  /** Time at the frame, seconds. */
  t: number;
  duration: number;
  /** Scalar series values at the frame (null where none). */
  s: Record<string, number | null>;
  stats: FrameStats;
  /** The contact source ("nablaengine", "mujoco", "physx") or "". */
  source: string;
}

/** Contact numbers of one frame (also available as series "contacts.count", "contacts.object", "contacts.fn"). */
export interface FrameStats {
  /** Contacts in the frame. */
  ncon: number;
  /** Contacts that touch the object. */
  nobj: number;
  /** Sum of the normal force on the object, N. */
  fn: number;
}

/** Built-in filters described as data (an embed can also pass Filter objects, see filters.ts). */
export type FilterSpec = ChoiceFilterSpec | RangeFilterSpec | BoolFilterSpec;

/** One button per value of a field, with counts. */
export interface ChoiceFilterSpec {
  kind: "choice";
  field: string;
  label?: string;
  /** Text per value (default: the value with a capital letter). */
  labels?: Record<string, string>;
  /** The values in this order; others after them. Values listed here show even with no episodes (disabled). */
  order?: string[];
  /** Several values at once (OR); default true. With false one value is always chosen (exclusive). */
  multiple?: boolean;
  /** An "All" button that clears the filter; default true when multiple. */
  all?: boolean;
  /** The value(s) chosen at the start. */
  default?: string | string[];
}

/** A two-thumb slider over a numeric field. */
export interface RangeFilterSpec {
  kind: "range";
  field: string;
  label?: string;
  /** Default: the smallest and largest value in the recording. */
  min?: number;
  max?: number;
  step?: number;
  /** Unit after the values. */
  unit?: string;
}

/** Yes / no / either over a boolean field. */
export interface BoolFilterSpec {
  kind: "bool";
  field: string;
  label?: string;
  trueLabel?: string;
  falseLabel?: string;
}

/** A plot under the 3D view. Click or drag on it to seek. */
export interface TimeSeriesPanel {
  kind: "timeseries";
  title?: string;
  /** Series names (from the header's series, or contacts.count / contacts.object / contacts.fn); "terms.*" takes
   *  every series with that prefix, except one that is zero the whole episode. Missing series are skipped; a panel
   *  with none hides. */
  series: (string | SeriesSpec)[];
  /** Default "linear". symlog: logarithmic on both sides of zero, linear within linthresh. */
  scale?: "linear" | "log" | "symlog";
  linthresh?: number;
  /** Fixed y range; default from the data. */
  y?: { min?: number; max?: number };
  /** Horizontal reference lines. */
  thresholds?: { y: number; label?: string }[];
  /** Marks from a series: "ticks" where it increases (goals reached), "span" where it is above zero (success). */
  marks?: { series: string; mode: "ticks" | "span"; color?: string }[];
  /** Pixels; default 130. */
  height?: number;
  /** Show each series' value at the frame in the legend; default true. */
  legendValues?: boolean;
  /** The time span shown: "all" (default), or the frames where `series` is above `above` (default 0), widened by
   *  `pad` seconds on both sides, e.g. 1.5 s around the contacts. */
  window?: "all" | { series: string; above?: number; pad?: number };
}

export interface SeriesSpec {
  name: string;
  label?: string;
  color?: string;
  width?: number;
  /** Line dash pattern in pixels, e.g. [6, 3]. */
  dash?: number[];
  /** Leave the series out of every panel (e.g. a reward term whose weight is zero in this run). */
  hide?: boolean;
  /** The series' formula in LaTeX, shown when the pointer is on its legend entry (rendered with KaTeX when the page
   *  loads it as window.katex, else shown as source). */
  tex?: string;
  /** What the series is or does, in plain text, shown under the formula. */
  help?: string;
}

/** Settings of a series wherever it is drawn: SeriesSpec without the name. */
export type SeriesInfo = Omit<SeriesSpec, "name">;

/** Overlay settings of the 3D views. */
export interface OverlayConfig {
  contacts?: boolean;
  /** Force arrows: the whole contact force (orange) and its normal part (blue). */
  forces?: boolean;
  objectOnly?: boolean;
  goal?: boolean;
  keypoints?: boolean;
  /** Arrow length per newton, metres; default 0.001 (0.01 for PhysX contacts). */
  forceScale?: number;
  /** Choices offered for forceScale. */
  forceScales?: number[];
  /** Longest arrow, metres; default 0.25. */
  maxArrow?: number;
}

/** A switch under the inspector: an overlay, the force scale, or an object-view layer. */
export type ToggleName = "contacts" | "forces" | "objectOnly" | "goal" | "keypoints" | "forceScale" | "map" | "touch" | "pads";

/** Actions keys can be bound to. */
export type KeyAction =
  | "play" | "frameNext" | "framePrev" | "secondNext" | "secondPrev" | "start" | "end" | "faster" | "slower"
  | "center" | "fullscreen" | "help" | "gridPlay" | "gridRestart" | "nextEpisode" | "prevEpisode"
  | "toggleContacts" | "toggleForces" | "copyId";

export interface GridConfig {
  /** Tiles at most; default 8. Episodes past it are counted, not shown. */
  tiles?: number;
  /** Columns; default 4 (2 on narrow screens). */
  columns?: number;
  caption?: Template;
  /** Text on each tile, updated as it plays. */
  hud?: Template;
  /** Overlays on the tiles (default: goal only). */
  overlays?: OverlayConfig;
  /** Play the tiles together; default true. */
  autoplay?: boolean;
}

/** The object view: a second 3D view beside the inspector that holds the object body still, in its own frame, and
 *  paints the contact force on its surface, with a sphere and a label per touching contact group and the touching
 *  geoms (the group's nodes) placed where they are relative to the object. Needs an object body (objectBody). */
export interface ObjectViewConfig {
  /** Label at the view's top right; default "Object, fixed". */
  title?: string;
  /** The force map: each contact's normal force spread as a Gaussian over the surface, per pixel; default true. */
  map?: boolean;
  /** Standard deviation of the Gaussian, metres; default 0.005. Its peak F/(2πσ²) integrates to F on a flat surface. */
  sigma?: number;
  /** Contacts below this normal force (N) are left out; default 0.5. */
  minForce?: number;
  /** A see-through sphere per touching group at its force-weighted contact point; default true. */
  touch?: boolean;
  /** The touching groups' nodes, see-through; default true. */
  pads?: boolean;
  /** A label per touching group with its normal force; default true. */
  labels?: boolean;
  /** The colour bar of the force map; default true. */
  colorbar?: boolean;
  /** Lines of the box on the view (templates). */
  hud?: Template[];
  /** Switches for map, touch points and pads under the views; default true. */
  toggles?: boolean;
}

/** One contact group touching the object at a frame, in the object body's frame (ClipsHandle.on("frame")). */
export interface GroupContact {
  name: string;
  color: string;
  /** Force-weighted contact point and mean surface normal (pointing out of the object), object frame. */
  point: number[];
  normal: number[];
  /** Sum of the contacts' normal forces on the object, N. */
  force: number;
  /** Smallest contact distance (negative: penetration), metres. */
  dist: number;
}

/** Where the 3D view's camera starts: on the object's mean position over the episode (or over the frames where
 *  `during` is above zero), at distance clamp(perExtent × extent of its path + plus, min, max), raised by `raise`. */
export interface CameraConfig {
  min?: number;
  max?: number;
  perExtent?: number;
  plus?: number;
  /** Metres added to the target's height. */
  raise?: number;
  /** A series: only frames where it is above zero count, e.g. "held". */
  during?: string;
  /** Degrees: azimuth (default 300) and elevation (default 22). */
  azimuth?: number;
  elevation?: number;
}

export interface InspectorConfig {
  /** Line above the view (escaped; <b> kept). false or "": none. */
  header?: Template | false;
  /** The line above the view as HTML from the page's own code (links allowed), instead of header. */
  headerHTML?: (ctx: TemplateContext) => string;
  /** Label at the 3D view's top right, e.g. "Simulator view". */
  title?: string;
  /** A grid on the ground plane (z = 0), 1.2 m across. */
  ground?: boolean;
  camera?: CameraConfig;
  /** Height over width of the 3D view; default 0.58 (between 260 and 540 px; 620 with the object view). */
  aspect?: number;
  /** The object view beside the 3D view (true: defaults). */
  objectView?: ObjectViewConfig | boolean;
  /** Change the object's materials (three.js onBeforeCompile): called with each one's shader, where "scene" for the
   *  3D view and "object" for the object view. For effects a page computes itself, e.g. dents under the pads. */
  objectShader?: (shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }, where: "scene" | "object") => void;
  /** Lines of the box on the view. */
  hud?: Template[];
  overlays?: OverlayConfig;
  /** The switches under the view: true (default) for all, false for none, or which ones, in order. */
  toggles?: boolean | ToggleName[];
  /** Play the inspected episode as soon as it is shown; default false. */
  autoplay?: boolean;
  /** Start again at the end instead of stopping; default false. */
  loop?: boolean;
  /** Plots under the view; default: the error and reward panels when the episode has those series. */
  panels?: TimeSeriesPanel[];
}

/** Everything an embed can set. Only `index` is required. */
export interface ClipsConfig {
  /** URL of index.json, or the index itself. */
  index: string | ClipIndex;
  /** Colours: "light" (default), "dark", or "auto" to follow the reader's system setting when the viewer mounts. */
  theme?: "light" | "dark" | "auto";
  /** Base URL of the files the index names; default the index's folder. */
  base?: string;
  /** Recording id to open first; default the first. */
  recording?: string;
  /** Recording ids to offer (default all). */
  recordings?: string[];
  /** Show the recording tabs; default true when there is more than one. */
  tabs?: boolean;
  /** Filters over the episodes' meta, in order: specs or Filter objects. false: none. Default: a ChoiceFilter on
   *  "set" if any episode has one, and on "tool" if any has one. */
  filters?: (FilterSpec | import("./filters.js").Filter)[] | false;
  /** Text above the grid; default the recording's desc (descBy when it applies). */
  description?: Template | false;
  /** The coloured tag before captions and the inspector's header (green when ep.ok, orange when not); default
   *  "{tag}". false: no tag. */
  tag?: Template | false;
  /** Playback speeds offered; default [0.25, 0.5, 1, 2, 4]. */
  speeds?: number[];
  grid?: GridConfig | false;
  inspector?: InspectorConfig | false;
  /** Key bindings: action -> keys (KeyboardEvent.key values). false: no keys. Merged over the defaults. */
  keys?: Partial<Record<KeyAction, string[]>> | false;
  /** Called when the inspected episode changes. */
  onInspect?: (ep: EpisodeEntry, rec: Recording) => void;
  /** What the copy-id buttons (on each tile and by the inspector's title) and the i key put on the clipboard, never on
   *  the page: the clip's id for an agent or the CLI (python -m physical_analysis inspect DIR ID). A template over the
   *  clip; default "{ep.id}", e.g. "nl10_noisy/ep2". false: no buttons. */
  clipId?: Template | false;
  /** Per series name, for every recording: label, colour, hide, formula and help (a recording's own series win). */
  series?: Record<string, SeriesInfo>;
}

# Physical Analysis

Physical Analysis records simulated episodes (NablaEngine, MuJoCo, PhysX) and shows them in a page: tabs for recordings, filters over their episodes, a grid of 3D replays
playing together, and an inspector for the episode clicked, with contact points, force arrows, the goal, keypoints
and plots (distance to the goal, reward and its terms, normal force, or any series you name). Every caption, plot,
filter and key can be set per embed.

![The grid: recordings as tabs, a tool filter with counts, and 24 clips replaying together](docs/images/grid.webp)

![The inspector: one clip with its contact points and force arrows, the goal, and plots of keypoint distance, reward terms and normal force](docs/images/inspector.webp)

<sub>Screenshots of the Play2Perfect benchmark page, which embeds the viewer: a robot hand moving tools to goal poses.</sub>

The data format and the Python writer are in [docs/format.md](docs/format.md); the skill for agents is
[skill/SKILL.md](skill/SKILL.md).

```
viewer/                 the TypeScript viewer (bundles in viewer/dist/)
src/physical_analysis/  the Python writer, validator and converters (pip install .)
docs/format.md          the episode, scene and index formats
skill/SKILL.md          how an agent records and embeds clips
scripts/check.py        the Python checks (codecs, read-back, kinematics against MuJoCo, validate)
```

## Embedding

One script, three.js included:

```html
<div id="clips"></div>
<script src="physical-analysis.js"></script>
<script>
  PhysicalAnalysis.mount(document.getElementById("clips"), { index: "clips/index.json" });
</script>
```

Or as a module, with three.js from your bundler or import map:

```ts
import { mount } from "physical-analysis";
mount(el, { index: "clips/index.json" });
```

Build it in `viewer/`: `npm ci && npm run build` writes `dist/physical-analysis.js` (214 kB gzipped, three.js included),
`dist/physical-analysis.mjs` (53 kB, three.js external) and `dist/types/`. For a claude.ai artifact, which serves no
binary types, convert the folder first (`python -m physical_analysis text DIR OUT`: episodes as base64 in
`.mcap.json`, scenes as glTF JSON) and copy `physical-analysis.js` and that folder into the artifact's files.

## Configuration

`mount(el, config)` takes a `ClipsConfig` (`src/schema.ts`, with a comment on every field). Only `index` is
required. A fuller example:

```ts
mount(el, {
  index: "clips/index.json",
  recording: "h10_def",                              // first tab
  recordings: ["h10_def", "is_type"],                // tabs offered
  tag: "{tag}",                                      // coloured by ep.ok
  grid: { tiles: 8, columns: 4, caption: "{meta.tool}, seed {meta.seed}", hud: "{t|1} s · goals {s.goals}" },
  filters: [
    { kind: "choice", field: "set", label: "Episodes", multiple: false, default: "" },
    { kind: "choice", field: "tool", order: ["hammer", "screwdriver", "marker", "spatula", "eraser", "brush"] },
    { kind: "range", field: "goals", label: "Goals" },
    { kind: "bool", field: "lifted", trueLabel: "Lifted", falseLabel: "Never lifted" },
  ],
  inspector: {
    header: "{label}",
    hud: ["<b>t {t|2} s</b> · frame {frame}/{lastFrame}", "reward {s.reward|3}"],
    overlays: { contacts: true, forces: true, forceScale: 0.001 },
    panels: [
      { kind: "timeseries", title: "keypoint distance (cm)", series: ["kp_cm"], y: { min: 0 },
        thresholds: [{ y: 2, label: "2 cm" }], marks: [{ series: "goals", mode: "ticks" }] },
      { kind: "timeseries", title: "reward, symlog", series: ["reward", "terms.*"], scale: "symlog" },
    ],
  },
  keys: { play: [" "], nextEpisode: ["n"] },          // merged over the defaults; false turns keys off
});
```

Templates are strings with fields in braces (`{label}`, `{meta.tool}`, `{t|1}`, `{s.reward|3}`,
`{stats.ncon}`), with `{?field}...{/}` shown only when the field has a value; or functions of the context
(`TemplateContext`). Their text is escaped, except `<b>`.

Without `inspector.panels` the viewer shows the panels the episode has data for: distance to the goal (`kp_cm` or
`pos_cm`, with goal ticks or the success span), the reward with its `terms.*`, and the normal force on the object.
Every scalar series of the episode can be plotted, and so can `contacts.count`, `contacts.object` and `contacts.fn`,
which the viewer derives from the contacts.

## The object view

`inspector.objectView` (true, or an `ObjectViewConfig`) adds a second 3D view beside the inspector that holds the
object body still in its own frame. On it:
- the force map: each contact's normal force as a Gaussian (σ = `sigma`, default 5 mm) over the surface, per pixel,
  scaled to the episode's strongest contact, with a colour bar;
- a see-through sphere and a label (name, newtons) per touching contact group;
- the group's geoms (finger pads) where they are relative to the object.

Groups come from the scene's `contactGroups` (name, colour, contact-geom ids, the scene geoms to draw); without them
each contact geom is its own group. Contacts below `minForce` (0.5 N) are left out. The camera aims at the
force-weighted centre of the contacts, from outside the object. Switches "force map", "touch points" and "touching
pads" join the inspector's (`inspector.toggles` picks and orders them).

For effects a page computes itself, `inspector.objectShader(shader, where)` changes the object's materials in both
views (three.js `onBeforeCompile`; `PhysicalAnalysis.THREE` is the bundled three.js), and `handle.on("frame", e)`
hands it the touching groups in the object's frame (`e.touching`: point, normal, force, dist). Write the object's
mesh with `add_mesh(..., quantize=False)` so the shader's `position` is in metres. The tactile grasp page uses this for
its ball dents.

Other inspector settings: `aspect` (height over width), `title` (label on the view), `ground` (a grid at z = 0),
`camera` (distance range, raise, frames to frame), `headerHTML` (the line above, with links), `autoplay`, `loop`.
Episodes with a series `t` play and label at those times (recordings with uneven frames); plots take `window`
(e.g. 1.5 s around the contacts), dashed series (`dash`) and a time axis in seconds.

## Filters

Filters read the episodes' `meta` in index.json, so filtering never loads an episode file. Within a filter the chosen
values combine with OR, across filters with AND, and each choice shows how many episodes it would leave given the
other filters. The built-in ones use Zag's accessible toggle group and range slider:

- `ChoiceFilter` (`kind: "choice"`): a button per value; `multiple: false` makes it exclusive, which is what
  `descBy` descriptions follow.
- `RangeFilter` (`kind: "range"`): a two-thumb slider over a number.
- `BoolFilter` (`kind: "bool"`): yes or no over a boolean.

Write your own with the `Filter` interface (`src/filters.ts`), and pass the object in `filters`:

```ts
import { mount, type Filter, type FilterHost } from "physical-analysis";
class Failures implements Filter {
  id = "failures"; private on = false;
  mount(el: HTMLElement, host: FilterHost) {
    el.innerHTML = `<label><input type="checkbox"> failures only</label>`;
    el.querySelector("input")!.onchange = e => { this.on = (e.target as HTMLInputElement).checked; host.changed(); };
  }
  test(ep) { return !this.on || ep.ok === false; }
  update() {}
}
mount(el, { index: "clips/index.json", filters: [{ kind: "choice", field: "tool" }, new Failures()] });
```

Without `filters`, the viewer offers a ChoiceFilter on `set` (exclusive) and on `tool` when episodes have them.

## Keys and accessibility

Keys go to one viewer only: the one with focus inside it, else the one last clicked, else the only one on screen.
So two viewers on one page never both react. `?` lists the keys.

| key | action |
| --- | --- |
| Space, K | play or pause the inspected clip |
| → ←, . , | a frame ahead or back |
| L J, Shift → ← | a second ahead or back |
| Home 0, End | first, last frame |
| > < | faster, slower |
| ] [ (n p) | inspect the next or previous clip |
| G, R | play or pause the grid, restart it |
| X, V | contact points, force arrows on or off |
| C, F | center on the object, full screen |

The recording tabs are a tablist and the filters are toggle groups with roving focus (arrows move, Space chooses).
The grid is a listbox: arrows move between clips, Enter inspects one. The views are labelled, plots have a text
label, a live region announces the inspected clip and play state, reduced motion turns off the animations, and no
control changes size when its numbers change.

## For scripts and agents

`mount` returns a handle: `ready` (a promise), `setRecording(id)`, `inspect(k)`, `seek(frame)`, `play(on?)`,
`episodes()` (those that pass the filters), `current()` (the inspected episode's data: poses, contacts, series),
`on("frame" | "inspect", cb)`, `refresh()`, and `overlay({series, objectPoints, ghost})`, which adds a page's own data
to the inspected episode: extra series for the panels, points on the object, and a see-through copy of the object at
other poses (a simulator rollout against a recording). `parseEpisode(bytes)`
decodes an episode file without a page. Load errors show in the viewer and in the console with the file named.

## Development

```
npm ci
npm run check      # tsc
npm test           # the decoders against the Python writer's fixtures (test/fixtures/make.py)
npm run schema     # JSON Schema from src/schema.ts (CI checks it is current)
npm run build
```

`skill/SKILL.md` is the skill for agents: how to record, pack, embed and check a clip folder.

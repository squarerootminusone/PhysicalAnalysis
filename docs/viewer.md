# Physical Analysis: viewer reference

Every option of `mount(el, config)`; the types, with a comment on each field, are in `viewer/src/schema.ts`.

## Configuration

`mount(el, config)` takes a `ClipsConfig` (`viewer/src/schema.ts`, with a comment on every field). Only `index` is
required. A fuller example:

```ts
mount(el, {
  index: "clips/index.json",
  theme: "dark",                                     // "light" (default), "dark" or "auto"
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
  clipId: "{ep.id}",                                   // what the copy-id buttons copy (default); false: no buttons
});
```

Templates are strings with fields in braces (`{label}`, `{meta.tool}`, `{t|1}`, `{s.reward|3}`,
`{stats.ncon}`), with `{?field}...{/}` shown only when the field has a value; or functions of the context
(`TemplateContext`). Their text is escaped, except `<b>`.

Without `inspector.panels` the viewer shows the panels the episode has data for: distance to the goal (`kp_cm` or
`pos_cm`, with goal ticks or the success span), the reward with its `terms.*`, and the normal force on the object.
A wildcard such as `terms.*` leaves out a series that is zero the whole episode (a term whose weight is 0 in that
run); a series named outright is drawn even then. `hide`, `tex` and `help` per series, from the embed's `series` or a
recording's own, hide a series or explain it in a tooltip on its legend entry.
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

Write your own with the `Filter` interface (`viewer/src/filters.ts`), and pass the object in `filters`:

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
| I | copy the clip's id: the focused tile's, else the inspected one |

The recording tabs are a tablist and the filters are toggle groups with roving focus (arrows move, Space chooses).
The grid is a listbox: arrows move between clips, Enter inspects one. The views are labelled, plots have a text
label, a live region announces the inspected clip and play state, reduced motion turns off the animations, and no
control changes size when its numbers change.

## For scripts and agents

Each tile and the inspector's title have a copy button (and `I` a key) that puts the clip's id on the clipboard
without showing it on the page: by default the episode id, e.g. `nl10_noisy/ep2`, which
`python -m physical_analysis inspect DIR nl10_noisy/ep2` and an agent reading `index.json` resolve to the episode.
`clipId` (a template) changes what is copied, e.g. `"p2p-bench {ep.id} frame {frame}"`.

`mount` returns a handle: `ready` (a promise), `setRecording(id)`, `inspect(k)`, `seek(frame)`, `play(on?)`,
`episodes()` (those that pass the filters), `current()` (the inspected episode's data: poses, contacts, series),
`on("frame" | "inspect", cb)`, `refresh()`, and `overlay({series, objectPoints, ghost})`, which adds a page's own data
to the inspected episode: extra series for the panels, points on the object, and a see-through copy of the object at
other poses (a simulator rollout against a recording). `parseEpisode(bytes)`
decodes an episode file without a page. Load errors show in the viewer and in the console with the file named.

# Physical Analysis

Records simulated episodes (NablaEngine, MuJoCo, PhysX) as MCAP + glTF and replays them in a web page.

## Components

- **Clip grid:** the filtered episodes replaying in sync, each with a live readout and a caption you write per embed.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/grid.svg">
    <img alt="Clip grid" src="docs/images/grid-light.svg">
  </picture>

- **Inspector:** the clicked clip in a larger view, with a readout, a scrubber and play controls.

  ![Inspector](docs/images/inspector.svg)

- **Contacts, forces and goals:** red contact points, a force arrow per contact, the goal pose as a green ghost, and the keypoints it is measured by.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/contacts.svg">
    <img alt="Contacts, forces and the goal, close up, with each marker labelled" src="docs/images/contacts-light.svg">
  </picture>

- **Plots:** any per-frame series against time, with thresholds, goal ticks and a cursor at the current frame.

  ![Plots](docs/images/plots.svg)

- **Object view (optional):** the object held still, with each finger's force painted on its surface and the touching pads labelled.

  ![Object view](docs/images/objview.svg)

- **Keys:** every control has a key, and `?` lists them.
- **Clip ids:** a copy button on each clip puts its id on the clipboard (not on the page), to hand the clip to an agent or the CLI.

<sub>From the Play2Perfect benchmark page (a robot hand moving tools to goal poses) and the tactile grasp page.</sub>

## Use

```html
<div id="clips"></div>
<script src="physical-analysis.js"></script>
<script>PhysicalAnalysis.mount(document.getElementById("clips"), { index: "clips/index.json" });</script>
```

```python
import physical_analysis as pa
from physical_analysis import sources

idx = pa.Index("clips")
b, ex = pa.scene_from_mujoco(model, object_body="obj")
rec = idx.recording("run", "Policy A", scene=idx.add_scene(b.glb(ex)))
w = rec.writer("ep0", dt=0.02, kinematics=ex["kinematics"])
for t in range(T):
    w.frame(qpos=qpos[t], contacts=sources.from_mujoco(model, data[t]), scalars={"reward": r[t]})
w.close(); idx.write()
```

- **Viewer options:** [docs/viewer.md](docs/viewer.md), with every field in `viewer/src/schema.ts`.
- **File format:** [docs/format.md](docs/format.md).
- **For agents:** [skill/SKILL.md](skill/SKILL.md) covers recording, checking and embedding a folder.
- **claude.ai artifacts:** run `python -m physical_analysis text DIR OUT` first, since artifacts serve no binary files.
- **Build:** `npm ci && npm run build` in `viewer/` writes `dist/physical-analysis.js` (214 kB gzipped, three.js included).
- **Checks:** `npm run check && npm test` in `viewer/`, and `python scripts/check.py`.

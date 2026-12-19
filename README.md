# Physical Analysis

Records simulated episodes (NablaEngine, MuJoCo, PhysX) as MCAP + glTF and replays them in a web page.

## Components

- **Recording tabs:** one tab per recording in the clip folder, such as one per policy.

  ![Recording tabs](docs/images/tabs.webp)

- **Filters:** buttons over the episodes' fields, with the count each choice would leave; range sliders, yes/no switches and your own filters also fit here.

  ![Filters](docs/images/filters.webp)

- **Grid controls:** play, restart and speed for all clips at once, the clip count, and `?` for the keys.

  ![Grid controls](docs/images/bar.webp)

- **Clip grid:** the filtered episodes replaying in sync, each with a live readout and a caption you write per embed.

  ![Clip grid](docs/images/grid.webp)

- **Inspector:** the clicked clip in a larger view, with contact points, force arrows, the goal, a readout and a scrubber.

  ![Inspector](docs/images/inspector.webp)

- **Overlay switches:** turn contacts, forces, the goal and keypoints on or off, and set the force arrows' scale.

  ![Overlay switches](docs/images/toggles.webp)

- **Plots:** any per-frame series against time, with thresholds, goal ticks and a cursor at the current frame.

  ![Keypoint distance](docs/images/plot0.webp)
  ![Reward terms on a symlog scale](docs/images/plot1.webp)
  ![Normal force on the object](docs/images/plot2.webp)

- **Object view (optional):** the object held still, with each finger's force painted on its surface and the touching pads labelled.

  ![Object view](docs/images/objview.webp)

- **Keys:** every control has a key, and `?` lists them.

  ![Keys](docs/images/help.webp)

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

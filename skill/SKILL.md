---
name: physical-analysis
description: Record simulated episodes (NablaEngine, MuJoCo, PhysX) as a clip folder and embed Physical Analysis (the clip viewer) in a page or claude.ai artifact - a grid of 3D replays with filters, an inspector with contacts, force arrows and plots. Use when asked to show rollouts, replays, clips, policy episodes or contact forces on a page, to add a clip viewer to a report, or to convert old replay JSON.
---

# Physical Analysis

The library lives in squarerootminusone/PhysicalAnalysis: the writer is `src/physical_analysis/`, the viewer `viewer/`,
the format `docs/format.md`, the types `viewer/src/schema.ts` (read it for every config field). Follow these steps
in order.

## 1. Choose what to store

- The recording has a MuJoCo model (NablaEngine, MuJoCo, MJX): use qpos mode (`kinematics=extras["kinematics"]`,
  `frame(qpos=...)`). It is about 4x smaller than body poses.
- No model (PhysX, old exports): store body poses (`frame(pos, quat)`, every scene body in scene order).
- Contacts: `sources.from_mujoco(m, d)`, `sources.from_table(contact_table(con), world, pair_geoms)` for
  NablaEngine, or `Contacts(...)` yourself. The convention is the world force on geom2 from geom1 in newtons, the
  normal from geom1 to geom2, and geom ids of the scene's `contactGeoms`. Those are the physics model's geoms: pass
  `contact_model=` when the drawing model differs.
- Per-frame numbers go in `scalars={...}`. Names with dots group (`terms.reach`), and `reward`, `kp_cm`, `pos_cm`,
  `goals`, `succ` get default plots and HUD lines. Goal moves go in `w.goal(pos, quat)`, pushes in `applied=`.
- Episode fields for filters and captions go in `meta=` (tool, set, seed, goals, ...). Keep one type per field.

## 2. Record on the cluster, not on the Mac

Write the folder where the rollout runs (the writer only needs numpy, mcap and zstandard), then copy it back:

```python
import physical_analysis as pa
from physical_analysis import sources
idx = pa.Index(OUT)
b, ex = pa.scene_from_mujoco(m, object_body="obj")
rec = idx.recording("run_id", "Tab label", scene=idx.add_scene(b.glb(ex)), group="Policy", desc="One line on what these are.")
w = rec.writer("ep0", dt=dt, label="caption text", ok=True, tag="6 goals", meta=dict(tool="brush", seed=1),
               kinematics=ex["kinematics"], contact_source="mujoco")
for t in range(T):
    w.frame(qpos=qpos[t], contacts=sources.from_mujoco(m, d_t), scalars={"reward": r[t]})
w.close(); idx.write()
```

## 3. Check the folder

```
python -m physical_analysis validate OUT       # exit 1 with a PROBLEM line per issue and how to fix it
python -m physical_analysis inspect OUT/run_id/ep0.mcap   # bytes per channel
python -m physical_analysis inspect OUT run_id/ep0        # the same by episode id, with its label and meta
```

Budget: about 150 kB per 20 s episode at 50 Hz in qpos mode with contacts, about 300 kB with body poses. If an
episode is much larger, `inspect` shows which channel; contacts usually dominate (lower the frame rate with a
stride, or use `scalar_dtype="f16"`).

## 4. Embed

Copy `physical-analysis.js` (from `viewer/dist/` after `npm ci && npm run build` in `viewer/`) and the clip folder next to the page:

```html
<div id="clips"></div>
<script src="physical-analysis.js"></script>
<script>
PhysicalAnalysis.mount(document.getElementById("clips"), {
  index: "clips/index.json",
  grid: { tiles: 8, caption: "{label}" },
  filters: [{ kind: "choice", field: "tool" }, { kind: "range", field: "goals" }],
  inspector: { panels: [{ kind: "timeseries", series: ["reward", "terms.*"], scale: "symlog" }] },
});
</script>
```

For contacts on one object (grasps, tactile recordings), add `inspector: { objectView: true }`: a view beside
the inspector with the object held still, the force painted on it, and the touching pads. Name the pads with the
scene's `contactGroups` (name, colour, contact-geom ids, the scene geom names to draw). A page's own effects go
through `inspector.objectShader` and `handle.on("frame", e => e.touching)`; extra data (a rollout to compare)
through `handle.overlay({series, objectPoints, ghost})`. Recordings with uneven frames: write a series `t`.

What appears under each clip is the embed's choice: `grid.caption`, `grid.hud`, `tag`, `inspector.header`,
`inspector.hud` (templates such as `"{meta.tool}, seed {meta.seed}"`, or functions). Leave a key out to get the
default; set `grid: false`, `inspector: false`, `filters: false` or `keys: false` to drop a part. Two viewers on one
page are fine (keys go to the one in use).

For a claude.ai artifact: artifacts serve no .mcap or .glb (and assets take no such files either), so first run
`python -m physical_analysis text OUT OUT_TEXT`, which writes episodes as `.mcap.json` (base64 MCAP) and scenes as
glTF JSON (`.gltf.json`), 33% larger. Do not rename binary files to a served type; convert them this way. When you check the page locally, give it the
artifact's policy (`<meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline'; connect-src 'self'">`):
without it a page can work locally and show empty tiles on claude.ai. Then
publish the page, `physical-analysis.js` and the text folder's files with `publish_files`. A call takes at most 256 files
and 64 MiB, so split a large folder over several calls.

## 5. Look at it

Render it before you hand it over: serve the folder on a free port (never a fixed one), open it in headless Chrome
with `--enable-unsafe-swiftshader --use-angle=swiftshader`, wait for `handle.ready`, screenshot it, then kill the
server and Chrome by PID. The handle (`mount`'s return value) has `episodes()`, `inspect(k)`, `seek(f)` and
`current()` for scripted checks.

A user may hand you a clip id such as `nl10_noisy/ep2`: the viewer's copy button on each tile (and the `i` key) copies
it, and it is not shown on the page. It is `episodes[].id` in the folder's `index.json` (`<recording>/<name>`), so
`index.json` gives its file, label and meta, and `inspect DIR ID` prints the episode. On a claude.ai artifact, read the
file with `read_file` at `clips/<id>.mcap.json` (or the path the index gives).

## Traps

- Poses must list every scene body, in the scene's order. `validate` reports a mismatch.
- A qpos-mode episode needs the scene made from the same model (`scene_from_mujoco` adds `kinematics`).
- Contact geom ids index `contactGeoms`, not the drawn geoms. PhysX-style groups need `virtualGeoms`.
- JSON has no NaN; the writer turns NaN meta into null. Series keep NaN for "no value".
- Old bench-page replay folders convert with `python -m physical_analysis legacy OLD NEW`.
- Do not base64 arrays into JSON for a page again: that is what this format replaces (7x larger).
- Per-episode meshes (scanned objects) go in `episode_glb`; the writer compresses them (2-4x). Vertex colours:
  `add_mesh(v, f, colors=rgb)` with display colours, the geom's rgba white.
- Episode fields (meta) are scalars only: flatten a model's parameters into `deform_kind`, `deform_r_m`, ...

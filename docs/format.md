# Physical Analysis: recording and viewing episodes

Physical Analysis (`viewer/`) shows a clip folder: a grid of episodes replayed in 3D, filters over them, and an
inspector with contact points, force arrows and plots. `physical_analysis` writes these folders; the viewer reads
them. The types are defined once, in `viewer/src/schema.ts`; the JSON Schemas under `viewer/schema/` (and
`src/physical_analysis/schema/`) are generated from them.

```
clips/
  index.json                 the recordings and their episodes' fields (ClipIndex)
  scenes/<hash>.glb          the scene: glTF 2.0, one node per body, shared by recordings
  <recording>/<episode>.mcap one MCAP file per episode
```

Install the writer's dependencies with `pip install "physical-analysis @ git+https://github.com/squarerootminusone/Physical-Analysis"` (mcap, zstandard, jsonschema).
Importing `physical_analysis` needs neither MuJoCo nor JAX.

## Writing a folder

```python
import physical_analysis as pa
from physical_analysis import sources

idx = pa.Index("site/clips")
builder, extras = pa.scene_from_mujoco(m_vis, contact_model=m, object_body="obj", keypoints=kpts)
scene = idx.add_scene(builder.glb(extras))
rec = idx.recording("h10_def", "Ours, 10 h default", scene=scene, group="Policy", desc="What these clips show.")

w = rec.writer("ep0", dt=0.02, label="brush, first goal after 1.6 s", ok=True, tag="6 goals",
               meta=dict(tool="brush", goals=6, seed=1),             # what filters and captions read
               kinematics=extras["kinematics"],                      # qpos mode; leave out to store body poses
               contact_source="mujoco", solver="mj_forward at the recorded state",
               force_check=dict(body=obj_id, mass=m.body_mass[obj_id], geoms=obj_geoms))
for t in range(T):
    w.frame(qpos=qpos[t], contacts=sources.from_mujoco(m, d_at(t)),
            scalars={"reward": r[t], "kp_cm": kp[t], "goals": goals[t], "terms.reach": reach[t]})
    if goal_changed(t):
        w.goal(goal_pos[t], goal_quat[t])
w.close()
idx.write()
```

Then check it: `python -m physical_analysis validate site/clips`. `python -m physical_analysis inspect FILE.mcap`
prints an episode's header and its bytes per channel.

Contacts can come from any engine. They all use the same convention: the point, the normal from geom1 to geom2,
the geom pair as ids of the scene's `contactGeoms`, the distance (negative: penetration), and the world force on
geom2 from geom1, in newtons.

- `sources.from_mujoco(m, d)` reads MuJoCo data, with `mj_contactForce` turned into the world frame.
- `sources.from_table(table, world, pair_geoms)` reads NablaEngine's `contact_table` (jax_ffi or torch_ffi, built
  with `contact_forces`), averaged over the substeps, or one substep.
- `Contacts(pos, normal, geoms, dist, force)` takes anything else. PhysX's merged contacts use negative virtual
  geom ids, named in the scene's `virtualGeoms`; a missing normal is stored as missing.

Applied forces such as pushes go in `frame(applied=[(body, point, force), ...])`; the viewer draws them in purple.
`force_check` adds the series `check.force_residual`: |the sum of the contact forces on the body − m (a − g)|, with
a taken from the poses. It is a check that the forces you recorded are the ones that moved the body.

## Sizes

These were measured on the bench page's recordings (Play2Perfect hand, 34 bodies, about 6 contacts per frame,
50 Hz), compressed with zstd:

| per 20 s episode | old JSON | body poses | qpos |
| --- | --- | --- | --- |
| poses | 1.27 MB (base64 float32) | 187 kB | about 44 kB (37 values per frame) |
| contacts with forces | 0.41 MB | 84 kB | 84 kB |
| scalar series (14) | 0.11 MB as JSON text | 12 kB (float16) | 12 kB |
| goal | 0.12 MB (pose per frame) | 1 kB (events at changes) | 1 kB |
| whole file | 1.90 MB | 298 kB | about 140 kB |

Converting the page's 119 episodes took 138 MB of JSON down to 18.6 MB, and its two scenes from 10.6 MB to 5.4 MB.
The qpos column comes from a real 10 s P2P rollout (22 kB of qpos), doubled. Use qpos mode for anything
NablaEngine or MuJoCo records: the viewer poses the bodies with the scene's kinematics, using MuJoCo's
`mj_kinematics` rules (checked to 1e-15 against MuJoCo, `scripts/check.py`). Body poses are for recordings
without a MuJoCo model (PhysX, old exports).

Precision: body positions to 1/65534 of the episode's extent (about 15 µm), orientations to 3e-5 rad, contact
points to 0.1 mm, contact forces and float16 series to 3 significant digits, qpos to 1/65534 of each coordinate's
range (`qpos_dtype="f32"` and `scalar_dtype="f32"` make them lossless).

## Episode file

An MCAP file, zstd chunks. The metadata record `clip` holds the header as JSON in its `json` key (`ClipHeader`:
frames, dt, nbody, series, meta, contact source and convention, keypoints, object body, `poses`: `bodies` or
`qpos`). The channel `/clip/glb` (one message, so zstd compresses it with the chunks; older files used the attachment `episode.glb`, which readers still take) holds the episode's own geoms: its object on a scene body (nodes with
`extras.body`), and the goal's ghost under a node `goal`.

| topic | schema | content |
| --- | --- | --- |
| `/clip/poses` | `nabla.clips.PoseBlock` | body poses, blocks of up to 64 frames |
| `/clip/qpos` | `nabla.clips.QposBlock` | or the generalized positions (qpos mode) |
| `/clip/contacts` | `nabla.clips.ContactBlock` | every contact of every frame |
| `/clip/applied` | `nabla.clips.ContactBlock` | applied forces; geoms = (body, −1) |
| `/clip/scalars` | `nabla.clips.ScalarBlock` | the series; names in the channel's metadata `series` |
| `/clip/events` | JSON | `{frame, kind, ...}`; kind `goal` with `pos`, `quat` moves the goal |
| `/tf`, `/scalars` | JSON | with `foxglove=True`: `foxglove.FrameTransforms` and plain values, for Foxglove |

The files open in Foxglove as they are. The custom blocks show there as raw messages; write with `foxglove=True` to
get Foxglove's 3D panel and plots too, at the cost of a larger file.

## Blocks

All little-endian. Arrays are planar (one component after the other) and byte-split (the low bytes of every
element, then the high bytes), which is what lets zstd compress them. "q" is an int16 in [−32767, 32767] for a
value in [lo, lo + ext]: `lo + (q + 32767) / 65534 * ext`. `codec.py` writes them and `viewer/src/format/blocks.ts`
reads them.

| block | header | then |
| --- | --- | --- |
| PoseBlock | `<IHH3f3f`: frame0, F, nbody, lo, ext | q positions [body][xyz][F] and smallest-three quaternions [body][3][F], each delta-coded along F (int16, wrapping); uint8 index of the dropped component [body][F] |
| ContactBlock | `<IHI3f3f`: frame0, F, n, lo, ext | uint16 counts[F], q points [3][n], octahedral int16 normals [2][n] (−32768, −32768: none), int16 geoms [2][n], float16 dist[n], float16 force [3][n] |
| ScalarBlock | `<IHHB`: frame0, F, nseries, bytes | float16 (bytes 2) or float32 (bytes 4) [series][F], NaN = none |
| QposBlock | `<IHHB`: frame0, F, nq, bytes | bytes 2: float32 lo[nq], ext[nq], then q [nq][F] delta-coded; bytes 4: float32 [nq][F] |

## Scene

glTF 2.0 binary, z up under a root node `world` that turns it to glTF's y up (other glTF viewers show it upright;
Physical Analysis undoes the turn). Every body is a node with `extras.body` = its index in the poses; its geoms are
child nodes, MuJoCo's primitives tessellated, with positions as int16 and normals as int8 (`KHR_mesh_quantization`).
Colours are MuJoCo's rgba turned linear, as glTF wants. `scenes[0].extras.nablaClips` is `SceneExtras`: the body
names, `contactGeoms` (the physics model's geom names, which contact ids index), `objectGeoms`, `objectBody`,
`keypoints`, `virtualGeoms`, `kinematics` for qpos mode, and `contactGroups` (named sets of contact geoms with a
colour and the scene geoms that draw them, for the object view). A mesh may carry per-vertex colours (`COLOR_0`,
linear, 16 bit) and may keep float32 positions (`add_mesh(..., quantize=False)`). Quantized meshes record their
accessors' min and max in raw int16 units, as glTF requires; files written before 19 Dec 2026 have ±1 there, and the
viewer recomputes bounds from the vertices so they are not culled.

## index.json

`ClipIndex`: recordings, each with an id (also the folder of its files), a label (the tab), a group, a description
(`descBy` switches it with the value an exclusive filter has chosen, e.g. per episode set), the scene, and its
episodes. An episode entry has its file, label, ok, tag and `meta`, the free-form fields filters and captions read.
The viewer filters on `meta` without opening any episode file, so put every field a filter needs there.

## Uneven frames

A recording whose frames are not evenly spaced (camera frames, sensor streams) keeps them as they are: write the
frame times as the series `t` (seconds). The viewer plays, labels and plots by those times; `dt` in the header is
then their mean step.

## Hosts that serve only text

claude.ai artifacts serve neither .mcap nor .glb. `python -m physical_analysis text DIR OUT` writes the same folder
in text types: each episode as `<name>.mcap.json` (`{"format": "nabla.clips.b64", "data": <base64 of the MCAP
file>}`) and each scene as standard glTF JSON with its buffer as a data URI (`<hash>.gltf.json`), index.json
pointing at them. The viewer turns such a scene back into a .glb in memory instead of letting three.js fetch the
`data:` URI, which artifact pages (connect-src 'self') refuse. It is 33% larger (the bench page: 38 MB against 29 MB, and 150 MB before). The viewer, `validate`
and `read_episode` read both forms.

## Converting the bench page's old folders

`python -m physical_analysis legacy OLD_REPLAY_DIR NEW_DIR [RECORDING ...]` reads the old `index.json`,
`scenes/*.json` and `ep<k>.json` files (base64 arrays, from play2perfect-timing's `pack_replay.py`) and writes a
clip folder. Old episode sets become the field `set` and the recording's `descBy`; the goal per frame becomes goal
events; every per-frame list becomes a series.

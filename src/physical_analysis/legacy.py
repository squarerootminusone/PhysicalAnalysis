"""Convert the bench page's old replay folders (index.json, scenes/*.json, <dir>/ep<k>.json with base64 arrays, made
by play2perfect-timing timing/bench/pack_replay.py) into a clip folder.

    python -m physical_analysis legacy OLD_REPLAY_DIR NEW_DIR

Old recordings keep what they had: body poses (no qpos), contacts and forces as exported (MuJoCo C or PhysX), the
goal per frame (now goal events at each change), every per-frame list as a scalar series, the episode's object as
episode.glb. Old index "sets" become the episode field "set" ("" for the main set) and the recording's descBy.
"""
import base64
import json
from pathlib import Path

import numpy as np

from physical_analysis import gltf
from physical_analysis.episode import Contacts
from physical_analysis.index import Index

TOOLS = ("screwdriver", "hammer", "marker", "spatula", "eraser", "brush")
SERIES_SKIP = {"goal_pos", "goal_R", "kpts", "extra_geoms", "goal_geoms"}
HAND_RGBA = (0xc8 / 255, 0x93 / 255, 0x5f / 255, 1.0)
PHYSX_GEOMS = {-1: "robot", -5: "object", -6: "table"}       # play2perfect-abs p2prender.py's PhysX contact groups


def _b64(s, dtype):
    return np.frombuffer(base64.b64decode(s), dtype)


def scene_builder(sc):
    """A gltf.Builder and extras from an old scene json."""
    b = gltf.Builder()
    for n in sc["bodies"]:
        b.add_body(n)
    mesh_ix = {}
    for g in sc["geoms"]:
        mi = None
        if g["type"] == gltf.MESH:
            if g["mesh"] not in mesh_ix:
                m = sc["meshes"][g["mesh"]]
                mesh_ix[g["mesh"]] = b.add_mesh(_b64(m["v"], np.float32), _b64(m["f"], np.uint32))
            mi = mesh_ix[g["mesh"]]
        hand = any(w in sc["bodies"][g["body"]].lower() for w in ("left_", "right_", "hand", "finger", "thumb"))
        rgba = HAND_RGBA if hand else g["rgba"]          # the bench viewer drew the hand in this colour
        b.add_geom(g["body"], g["type"], g["size"], g["pos"], g["quat"], rgba, g.get("name", ""), mesh=mi)
    names = sc["bodies"]
    ob = sc.get("obj_body", "obj")
    extras = dict(version=1, bodies=names, contactGeoms=sc.get("geom_names", []),
                  objectBody=names.index(ob) if ob in names else None, objectGeoms=sc.get("obj_geoms", []),
                  keypoints=sc.get("kpts") or [], virtualGeoms={str(k): v for k, v in PHYSX_GEOMS.items()})
    return b, extras


def _mat2quat(R):
    R = np.asarray(R, np.float64).reshape(3, 3)
    t = np.trace(R)
    if t > 0:
        s = np.sqrt(t + 1) * 2
        q = [0.25 * s, (R[2, 1] - R[1, 2]) / s, (R[0, 2] - R[2, 0]) / s, (R[1, 0] - R[0, 1]) / s]
    else:
        i = int(np.argmax(np.diag(R)))
        j, k = (i + 1) % 3, (i + 2) % 3
        s = np.sqrt(1 + R[i, i] - R[j, j] - R[k, k]) * 2
        q = [0.0] * 4
        q[0] = (R[k, j] - R[j, k]) / s
        q[1 + i] = 0.25 * s
        q[1 + j] = (R[j, i] + R[i, j]) / s
        q[1 + k] = (R[k, i] + R[i, k]) / s
    q = np.array(q)
    return q / np.linalg.norm(q)


def episode_glb(ep, sc):
    """The episode's own geoms (extra_geoms on their bodies, goal_geoms as the goal's ghost), or None."""
    eg, gg = ep.get("extra_geoms") or [], ep.get("goal_geoms")
    if not gg and not eg and sc.get("obj_size"):
        gg = [dict(type=gltf.BOX, size=sc["obj_size"], pos=[0, 0, 0], quat=[1, 0, 0, 0], rgba=[1, 1, 1, 0.35])]
    if not eg and not gg:
        return None
    b = gltf.Builder()
    ids = sorted({g["body"] for g in eg})
    slot = {bid: b.add_body(sc["bodies"][bid]) for bid in ids}
    for g in eg:
        b.add_geom(slot[g["body"]], g["type"], g["size"], g["pos"], g["quat"], g["rgba"], g.get("name", ""))
    for g in gg or []:
        b.add_geom(-1, g["type"], g["size"], g["pos"], g["quat"], [1, 1, 1, 0.35], g.get("name", ""), ghost=True)
    return b.glb(dict(version=1), body_ids=ids)


def write_episode(rec, name, ep, sc, entry, block=64):
    F, dt = int(ep["frames"]), float(ep["dt"])
    nb = len(sc["bodies"])
    poses = _b64(ep["poses"], np.float32).reshape(F, nb, 7)
    if ep.get("contacts") and ep.get("ncontacts"):
        C = _b64(ep["contacts"], np.float32).reshape(-1, 10)
        G = _b64(ep["cgeoms"], np.int32).reshape(-1, 2)
        S = _b64(ep["cstart"], np.int32)
    else:
        C = G = S = None
    series = []
    for k, v in ep.items():
        if k in SERIES_SKIP:
            continue
        if isinstance(v, list) and len(v) == F and all(x is None or isinstance(x, (int, float, bool)) for x in v):
            series.append(k)
    terms = sorted((ep.get("terms") or {}).keys())
    series += [f"terms.{t}" for t in terms]
    label = entry.get("label") or ep.get("caption", "")
    tag = ep.get("tag") or entry.get("tag")
    if tag and label.startswith(f"{tag}: "):             # old labels repeat the tag the viewer puts in front
        label = label[len(tag) + 2:]
    tool = entry.get("type") or next((t for t in TOOLS if t in (label + " " + str(ep.get("tool", ""))).lower()), "")
    goals = ep.get("goals")
    meta = dict(tool=tool, set=entry.get("set", ""), ok=bool(entry.get("ok", ep.get("ok", False))),
                goals=int(goals[-1]) if goals else (1 if ep.get("success") else 0),
                duration=round((F - 1) * dt, 2), physx=bool(ep.get("physx")))
    for k, v in ep.items():
        if k not in meta and isinstance(v, (int, float, bool, str)) and k not in ("poses", "contacts", "cgeoms",
                                                                                   "cstart", "caption", "tag", "frames", "dt",
                                                                                   "every", "ncontacts", "positions_only"):
            meta[k] = v
    src = "physx" if ep.get("physx") else "mujoco"
    w = rec.writer(name, dt=dt, meta=meta, label=label, ok=meta["ok"], tag=tag, series=series, block=block, scalar_dtype="f16",
                   contact_source=src if C is not None else None,
                   solver=("PhysX, each pair merged to one point, averaged over the control step's substeps" if src ==
                           "physx" else "MuJoCo C mj_forward at the recorded state, converged solver")
                   if C is not None else None,
                   episode_glb=episode_glb(ep, sc), keypoints=ep.get("kpts") or sc.get("kpts"),
                   object_body=sc["bodies"].index(sc.get("obj_body", "obj")) if sc.get("obj_body", "obj") in
                   sc["bodies"] else None)
    last = None
    for f in range(F):
        con = None
        if C is not None:
            s = slice(S[f], S[f + 1])
            c = C[s]
            con = Contacts(c[:, 0:3], c[:, 3:6], G[s], c[:, 9], c[:, 6:9])
        vals = [_val(ep[k][f]) for k in series if not k.startswith("terms.")]
        vals += [_val(ep["terms"][t][f]) for t in terms]
        w.frame(poses[f, :, :3], poses[f, :, 3:], con, vals)
        if ep.get("goal_pos") is not None:
            g = (tuple(np.round(ep["goal_pos"][f], 6)), tuple(np.round(ep["goal_R"][f], 6)))
            if g != last:
                w.goal(ep["goal_pos"][f], _mat2quat(ep["goal_R"][f]), frame=f)
                last = g
    return w.close()


def _val(v):
    return None if v is None else float(v)


def convert(old, new, recordings=None, block=64, log=print):
    """Convert old replay folder `old` into clip folder `new`; recordings: ids to take (default all)."""
    old, new = Path(old), Path(new)
    oi = json.loads((old / "index.json").read_text())
    idx = Index(new)
    scenes = {}
    for r in oi["recordings"]:
        if recordings and r["id"] not in recordings:
            continue
        sp = r["scene"]
        if sp not in scenes:
            sc = json.loads((old.parent / sp).read_text() if (old.parent / sp).exists() else
                            (old / Path(sp).relative_to(Path(sp).parts[0])).read_text())
            b, ex = scene_builder(sc)
            scenes[sp] = (sc, idx.add_scene(b.glb(ex)))
        sc, scene = scenes[sp]
        sets = r.get("sets") or {}
        desc_by = None
        if sets:
            desc_by = dict(field="set", texts={"": r.get("desc", ""), **{k: v.get("desc", "") for k, v in sets.items()}},
                           labels={"": r.get("setLabel", "Clips"), **{k: v.get("label", k) for k, v in sets.items()}})
        rec = idx.recording(r["id"], r["label"], scene=scene, group=r.get("group"), desc=r.get("desc"),
                            desc_by=desc_by)
        for e in r["episodes"]:
            d = e.get("dir") or r["dir"]
            p = old.parent / d / f"ep{e['k']}.json"
            if not p.exists():
                p = old / Path(d).name / f"ep{e['k']}.json"
            ep = json.loads(p.read_text())
            name = f"{Path(d).name}_ep{e['k']}" if e.get("dir") else f"ep{e['k']}"
            st = write_episode(rec, name, ep, sc, e, block)
            log(f"{r['id']}/{name}: {p.stat().st_size / 1e6:.2f} MB -> {st['bytes'] / 1e6:.3f} MB")
    return idx.write()

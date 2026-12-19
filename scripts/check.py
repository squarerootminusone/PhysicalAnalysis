"""Checks of Physical Analysis (physical_analysis, docs/format.md), on the CPU in seconds:

  - every block codec round-trips within its stated precision (poses, contacts with missing normals, scalars in
    float16 and float32, qpos in int16 and float32);
  - an episode written in both pose modes reads back as written, contacts, series, events and attachment included;
  - kinematics.fk equals MuJoCo's mj_kinematics on the G1 and on a model with every joint type, offsets and refs;
  - a scene from MuJoCo is valid glTF with one node per body, and a clip folder passes `validate`;
  - force_check's residual is zero for a body held by a contact force equal to m (a - g).

    PYTHONPATH=src python scripts/check.py          (needs mujoco, mcap, zstandard, jsonschema)
"""
import json
import sys
import tempfile
from pathlib import Path

import mujoco
import numpy as np

from physical_analysis import Contacts, Index, codec, gltf, read_episode, scene_from_mujoco
from physical_analysis import kinematics as K
from physical_analysis.__main__ import validate

ROOT = Path(__file__).resolve().parents[1]
fails = []


def check(name, ok, detail=""):
    print(f"{'ok  ' if ok else 'FAIL'} {name}{': ' + detail if detail else ''}")
    if not ok:
        fails.append(name)


rng = np.random.default_rng(0)

# ---- codecs
F, B = 70, 9
pos = np.cumsum(rng.normal(0, 0.01, (F, B, 3)), 0) + rng.normal(0, 0.5, (1, B, 3))
quat = rng.normal(size=(F, B, 4))
quat /= np.linalg.norm(quat, axis=-1, keepdims=True)
f0, p, q = codec.decode_poses(codec.encode_poses(5, pos, quat))
lo, ext = codec.box(pos)
qerr = np.minimum(np.abs(q - quat).max(-1), np.abs(q + quat).max(-1)).max()
check("poses round-trip", f0 == 5 and np.abs(p - pos).max() <= ext.max() / 65534 * 0.51 + 1e-9 and qerr < 3e-5,
      f"pos {np.abs(p - pos).max():.2e} m, quat {qerr:.2e}")
n = [3, 0, 5, 1]
N = sum(n)
nrm = rng.normal(size=(N, 3))
nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
nrm[2] = 0
frc = rng.normal(0, 30, (N, 3))
c = codec.decode_contacts(codec.encode_contacts(0, n, rng.normal(0, 0.4, (N, 3)), nrm, rng.integers(-6, 40, (N, 2)),
                                                -rng.uniform(0, 1e-3, N), frc))
check("contacts round-trip", list(c["counts"]) == n and np.abs(c["normal"] - nrm).max() < 1e-4
      and not c["normal"][2].any() and np.abs(c["force"] - frc).max() < 0.05,
      f"normal {np.abs(c['normal'] - nrm).max():.1e}, force {np.abs(c['force'] - frc).max():.1e} N")
v = rng.normal(0, 3, (4, 50))
v[1, 7] = np.nan
for dt, tol in (("f32", 1e-6), ("f16", 4e-3)):
    _, d = codec.decode_scalars(codec.encode_scalars(0, v, dt))
    ok = np.isnan(d[1, 7]) and np.nanmax(np.abs(d - v)) < tol * np.nanmax(np.abs(v))
    check(f"scalars {dt} round-trip", ok, f"{np.nanmax(np.abs(d - v)):.1e}")
qp = np.cumsum(rng.normal(0, 0.02, (60, 12)), 0)
for dt, tol in (("f32", 1e-6), ("i16", 2e-5)):
    _, d = codec.decode_qpos(codec.encode_qpos(0, qp, dt))
    check(f"qpos {dt} round-trip", np.abs(d - qp).max() <= tol * np.ptp(qp, 0).max() + 1e-7, f"{np.abs(d - qp).max():.1e}")

# ---- kinematics against MuJoCo
xml = """<mujoco><worldbody>
 <body pos="0.1 0.2 0.3" quat="0.9 0.1 0.3 0.2"><joint type="slide" axis="0.3 0.4 0.5" pos="0.05 0 0.02" ref="0.1"/>
  <geom size="0.1"/><body pos="0 0.1 0" euler="10 20 30"><joint type="ball" pos="0.02 0.03 0"/><geom size="0.05"/>
   <body pos="0.1 0 0.1"><joint type="hinge" axis="1 1 0" pos="0 0.04 0.01" ref="0.5"/><joint type="slide" axis="0 0 1"/>
    <geom type="capsule" size="0.03 0.05"/></body></body></body>
 <body pos="1 0 0"><freejoint/><geom type="box" size="0.1 0.05 0.02"/></body></worldbody></mujoco>"""
for name, m in (("G1", mujoco.MjModel.from_binary_path(str(ROOT / "fixtures/g1_train.mjb"))),
                ("every joint type", mujoco.MjModel.from_xml_string(xml))):
    d, kin, err = mujoco.MjData(m), K.from_mujoco(m), 0.0
    Q = m.qpos0 + rng.normal(0, 0.7, (50, m.nq))
    for j in range(m.njnt):
        a = m.jnt_qposadr[j]
        if m.jnt_type[j] == K.FREE:
            Q[:, a + 3:a + 7] /= np.linalg.norm(Q[:, a + 3:a + 7], axis=1, keepdims=True)
        elif m.jnt_type[j] == K.BALL:
            Q[:, a:a + 4] /= np.linalg.norm(Q[:, a:a + 4], axis=1, keepdims=True)
    P, R = K.fk(kin, Q)
    for i, qq in enumerate(Q):
        d.qpos[:] = qq
        mujoco.mj_kinematics(m, d)
        err = max(err, np.abs(P[i] - d.xpos).max(), np.minimum(np.abs(R[i] - d.xquat), np.abs(R[i] + d.xquat)).max())
    check(f"fk equals mj_kinematics ({name})", err < 1e-12, f"{err:.1e}")

# ---- episode files, scene, folder
m = mujoco.MjModel.from_xml_string(xml)
d = mujoco.MjData(m)
with tempfile.TemporaryDirectory() as tmp:
    b, extras = scene_from_mujoco(m, object_body=4)
    glb = b.glb(extras)
    js, _ = gltf.read_glb(glb)
    nodes = [n for n in js["nodes"] if "body" in n.get("extras", {})]
    check("scene glb", len(nodes) == m.nbody and js["scenes"][0]["extras"]["nablaClips"]["kinematics"]["nq"] == m.nq,
          f"{len(glb)} bytes, {len(nodes)} body nodes")
    idx = Index(tmp)
    scene = idx.add_scene(glb)
    rec = idx.recording("r", "Check", scene=scene)
    T, dt, mass, g = 40, 0.02, float(m.body_mass[4]), np.array([0, 0, -9.81])
    qs = []
    for mode in ("qpos", "bodies"):
        w = rec.writer(mode, dt=dt, meta=dict(mode=mode, n=3), label=mode, ok=True,
                       kinematics=extras["kinematics"] if mode == "qpos" else None, contact_source="check",
                       force_check=dict(body=4, mass=mass, geoms=[int(x) for x in np.where(m.geom_bodyid == 4)[0]]))
        for t in range(T):
            qq = m.qpos0.copy()
            z = 0.5 + 0.1 * np.sin(t * dt * 3)
            fa = m.jnt_qposadr[m.body_jntadr[4]]                  # the free body's joint
            qq[fa:fa + 3] = [1, 0, z]
            acc = np.array([0, 0, -0.1 * 9 * np.sin(t * dt * 3)])
            d.qpos[:] = qq
            mujoco.mj_kinematics(m, d)
            gg = int(np.where(m.geom_bodyid == 4)[0][0])
            con = Contacts([[1, 0, z - 0.02]], [[0, 0, 1]], [[0, gg]], [-1e-4], [mass * (acc - g)])
            if mode == "qpos":
                w.frame(qpos=qq, contacts=con, scalars={"z": z})
            else:
                w.frame(d.xpos.copy(), d.xquat.copy(), contacts=con, scalars={"z": z})
            if t == 10:
                w.goal([0, 0, 1], [1, 0, 0, 0])
        w.close()
        r = read_episode(Path(tmp) / "r" / f"{mode}.mcap", kinematics=extras["kinematics"])
        qs.append(r)
        res = r["scalars"]["check.force_residual"]
        check(f"episode read-back ({mode})", r["header"]["frames"] == T and len(r["events"]) == 1
              and np.nanmax(np.abs(r["scalars"]["z"] - (0.5 + 0.1 * np.sin(np.arange(T) * dt * 3)))) < 1e-6,
              f"{(Path(tmp) / 'r' / f'{mode}.mcap').stat().st_size} bytes")
        check(f"force residual ~0 ({mode})", np.nanmax(res[1:-1]) < 0.05 * mass * 9.81, f"max {np.nanmax(res[1:-1]):.2e} N")
    check("qpos and body modes agree", np.abs(qs[0]["pos"] - qs[1]["pos"]).max() < 1e-4,
          f"{np.abs(qs[0]['pos'] - qs[1]['pos']).max():.1e} m")
    idx.write()
    problems, notes = validate(tmp)
    check("validate passes", not problems, "; ".join(problems[:3]))
    from physical_analysis.transport import to_text
    to_text(tmp, Path(tmp) / "text")
    problems, _ = validate(Path(tmp) / "text")
    rt = read_episode(Path(tmp) / "text" / "r" / "qpos.mcap.json", kinematics=extras["kinematics"])
    check("text transport validates and reads back", not problems and np.array_equal(rt["pos"], qs[0]["pos"]),
          "; ".join(problems[:3]))
    # an episode's own mesh with vertex colours and float positions, carried in /clip/glb
    ob = gltf.Builder()
    ob.add_body("thing")
    V = np.array([[0, 0, 0], [0.1, 0, 0], [0, 0.1, 0], [0, 0, 0.1]])
    Fc = np.array([[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]])
    ob.add_geom(0, gltf.MESH, rgba=(1, 1, 1, 1), name="thing", mesh=ob.add_mesh(V, Fc, np.array([[255, 0, 0]] * 4, np.uint8), quantize=False))
    w = rec.writer("mesh", dt=dt, meta=dict(mode="mesh"), episode_glb=ob.glb(body_ids=[4]))
    for t in range(3):
        d.qpos[:] = m.qpos0
        mujoco.mj_kinematics(m, d)
        w.frame(d.xpos.copy(), d.xquat.copy())
    w.close()
    att = read_episode(Path(tmp) / "r" / "mesh.mcap")["attachments"].get("episode.glb")
    gj, gb = gltf.read_glb(att) if att else ({}, b"")
    prim = gj.get("meshes", [{}])[0].get("primitives", [{}])[0] if att else {}
    pos = gj["accessors"][prim["attributes"]["POSITION"]] if prim else {}
    check("episode mesh: colours, float positions, in /clip/glb", bool(att) and "COLOR_0" in prim.get("attributes", {})
          and pos.get("componentType") == 5126 and abs(pos["max"][0] - 0.1) < 1e-6)
    a2 = gj["accessors"][prim["attributes"]["COLOR_0"]] if prim else {}
    q = np.frombuffer(gb, "<u2", 4, gj["bufferViews"][a2["bufferView"]]["byteOffset"]) if prim else np.zeros(4)
    check("vertex colours are linear 16 bit", q[0] == 65535 and q[1] == 0 and q[3] == 65535, str(q))
    bad = json.loads((Path(tmp) / "index.json").read_text())
    bad["recordings"][0]["episodes"][0]["file"] = "r/missing.mcap"
    (Path(tmp) / "index.json").write_text(json.dumps(bad))
    problems, _ = validate(tmp)
    check("validate reports a missing file", any("missing" in p for p in problems))

print("all Physical Analysis checks pass" if not fails else f"{len(fails)} failed: {fails}")
sys.exit(1 if fails else 0)

"""Writes the viewer test's fixtures: a qpos-mode and a pose-mode episode of the G1 (smooth random motion, made-up
contacts and series) and expected.json, what the Python reader decodes. Run from the repo root:
    PYTHONPATH=src python3 viewer/test/fixtures/make.py
"""
import json
from pathlib import Path

import numpy as np

from physical_analysis import Contacts, EpisodeWriter, read_episode
from physical_analysis.kinematics import fk

here = Path(__file__).parent
kin = json.loads((here / "g1_kinematics.json").read_text())
rng = np.random.default_rng(0)
F, nq = 90, kin["nq"]
t = np.linspace(0, 3, F)[:, None]
q = np.array(kin["qpos0"]) + 0.4 * np.sin(t * rng.uniform(0.5, 3, nq) + rng.uniform(0, 6, nq))
q[:, 3:7] /= np.linalg.norm(q[:, 3:7], axis=1, keepdims=True)
pos, quat = fk(kin, q)
out = {}
for mode in ("qpos", "bodies"):
    w = EpisodeWriter(here / f"{mode}.mcap", dt=1 / 30, scene="g1.glb", meta=dict(tool="none", seed=1), block=32,
                      series=["reward", "dist"], contact_source="synthetic", kinematics=kin if mode == "qpos" else None)
    for f in range(F):
        n = f % 4
        c = Contacts(rng.normal(0, 0.3, (n, 3)), np.tile([0, 0, 1.0], (n, 1)) if n != 2 else np.zeros((n, 3)),
                     rng.integers(0, 30, (n, 2)), -rng.uniform(0, 1e-3, n), rng.normal(0, 20, (n, 3)))
        sc = [float(np.sin(f / 10)), None if f % 7 == 0 else f * 0.01]
        if mode == "qpos":
            w.frame(qpos=q[f], contacts=c, scalars=sc)
        else:
            w.frame(pos[f], quat[f], contacts=c, scalars=sc)
        if f in (0, 40):
            w.goal([0.1 * f, 0, 1], [1, 0, 0, 0], frame=f)
    w.close()
    r = read_episode(here / f"{mode}.mcap", kinematics=kin)
    c5 = r["contacts"][5]
    out[mode] = dict(pos=r["pos"][[0, 17, 89]].tolist(), quat=r["quat"][[0, 17, 89]].tolist(),
                     contacts5={k: np.asarray(v).tolist() for k, v in c5.items()},
                     reward=r["scalars"]["reward"].tolist(), dist=[None if np.isnan(x) else x for x in r["scalars"]["dist"]],
                     events=r["events"], bytes=(here / f"{mode}.mcap").stat().st_size)
out["exact"] = dict(pos=pos[[0, 17, 89]].tolist(), quat=quat[[0, 17, 89]].tolist())
(here / "expected.json").write_text(json.dumps(out))
print({m: out[m]["bytes"] for m in ("qpos", "bodies")})

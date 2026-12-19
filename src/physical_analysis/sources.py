"""Contacts for EpisodeWriter.frame from the engines a clip can come from. All give the same convention: the world
force on geom2 from geom1 in newtons, the normal from geom1 to geom2, geom ids of the scene's contactGeoms."""
import numpy as np

from physical_analysis.episode import Contacts


def from_mujoco(m, d, zero_forces=False):
    """The contacts of MuJoCo data d (after mj_forward or mj_step) with their forces (mj_contactForce, turned from
    the contact frame into the world frame). Contacts without constraint rows (excluded, margin only) are left out.
    zero_forces: keep the points, forces 0 (a frame whose control is unknown)."""
    import mujoco
    f6 = np.zeros(6)
    pos, nrm, geo, dist, frc = [], [], [], [], []
    for c in range(d.ncon):
        con = d.contact[c]
        if con.efc_address < 0:
            continue
        fr = np.asarray(con.frame).reshape(3, 3)
        if zero_forces:
            f6[:] = 0
        else:
            mujoco.mj_contactForce(m, d, c, f6)
        pos.append(np.array(con.pos))
        nrm.append(fr[0].copy())
        geo.append([con.geom1, con.geom2])
        dist.append(con.dist)
        frc.append(fr.T @ f6[:3])
    return Contacts(pos, nrm, geo, dist, frc)


def from_table(table, world, pair_geoms, substep=None):
    """The contacts of one world of NablaEngine's contact_table (jax_ffi / torch_ffi contact_table(con), built with
    contact_forces): table: the dict it returns (arrays (B, maxcon[, ...]) or (B, substeps, maxcon) with
    contact_forces="substeps"); world: the world's index; pair_geoms: (npair, 2) the scene geom ids of each contact
    pair (the engine's pair list); substep: which substep of a "substeps" table (None: the average over them)."""
    t = {k: np.asarray(v)[world] for k, v in table.items()}
    if t["pair"].ndim == 2:                                   # (substeps, maxcon)
        if substep is not None:
            t = {k: v[substep] for k, v in t.items()}
        else:
            t = {k: (v[0] if k in ("pair", "valid") else v.mean(0)) for k, v in t.items()}
    ok = t["pair"] >= 0
    pg = np.asarray(pair_geoms, np.int64)
    pair = t["pair"][ok].astype(np.int64)
    geoms = np.where(pair[:, None] < len(pg), pg[np.minimum(pair, len(pg) - 1)], -1)
    force = t["force"][ok] if "force" in t else np.zeros((ok.sum(), 3))
    return Contacts(t["pos"][ok], t["normal"][ok], geoms, t["dist"][ok], force)

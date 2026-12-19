"""Forward kinematics for qpos-mode clips: body world poses from qpos with the body tree stored in the scene
(SceneExtras.kinematics), the rules of MuJoCo's mj_kinematics. viewer/src/format/fk.ts does the same in the
browser; keep the two in step. Mocap bodies are not supported (they stay at their model pose)."""
import numpy as np

FREE, BALL, SLIDE, HINGE = 0, 1, 2, 3


def from_mujoco(m):
    """SceneExtras.kinematics of MuJoCo model m: nq, qpos0 and per body its parent, pose in the parent and joints."""
    bodies = []
    for b in range(m.nbody):
        joints = [dict(type=int(m.jnt_type[j]), qposadr=int(m.jnt_qposadr[j]), pos=[float(x) for x in m.jnt_pos[j]],
                       axis=[float(x) for x in m.jnt_axis[j]])
                  for j in range(m.body_jntadr[b], m.body_jntadr[b] + m.body_jntnum[b])] if m.body_jntnum[b] else []
        bodies.append(dict(parent=int(m.body_parentid[b]), pos=[float(x) for x in m.body_pos[b]],
                           quat=[float(x) for x in m.body_quat[b]], joints=joints))
    return dict(nq=int(m.nq), qpos0=[float(x) for x in m.qpos0], bodies=bodies)


def _qmul(a, b):
    aw, ax, ay, az = np.moveaxis(a, -1, 0)
    bw, bx, by, bz = np.moveaxis(b, -1, 0)
    return np.stack([aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by,
                     aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw], -1)


def _rot(q, v):
    """Rotate v (..., 3) by unit quaternions q (..., 4, w x y z)."""
    w, u = q[..., :1], q[..., 1:]
    t = 2 * np.cross(u, v)
    return v + w * t + np.cross(u, t)


def _norm(q):
    return q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-12)


def fk(kin, qpos):
    """Body world poses of qpos (F, nq): (pos (F, B, 3), quat (F, B, 4, w x y z))."""
    q = np.atleast_2d(np.asarray(qpos, np.float64))
    F, B = len(q), len(kin["bodies"])
    if q.shape[1] != kin["nq"]:
        raise ValueError(f"qpos has {q.shape[1]} values, the scene's kinematics nq {kin['nq']}")
    q0 = np.asarray(kin["qpos0"], np.float64)
    pos, quat = np.zeros((F, B, 3)), np.zeros((F, B, 4))
    quat[:, 0, 0] = 1
    for i in range(1, B):
        b = kin["bodies"][i]
        p = b["parent"]
        xp = pos[:, p] + _rot(quat[:, p], np.asarray(b["pos"], np.float64))
        xq = _qmul(quat[:, p], np.broadcast_to(np.asarray(b["quat"], np.float64), (F, 4)))
        for j in b["joints"]:
            a, t = j["qposadr"], j["type"]
            if t == FREE:
                xp = q[:, a:a + 3].copy()
                xq = _norm(q[:, a + 3:a + 7])
                continue
            jp, ax = np.asarray(j["pos"], np.float64), np.asarray(j["axis"], np.float64)
            anchor = xp + _rot(xq, jp)
            if t == BALL:
                xq = _qmul(xq, _norm(q[:, a:a + 4]))
            elif t == HINGE:
                ang = (q[:, a] - q0[a])[:, None]
                xq = _qmul(xq, np.concatenate([np.cos(ang / 2), np.sin(ang / 2) * ax], -1))
            elif t == SLIDE:
                xp = xp + _rot(xq, ax) * (q[:, a] - q0[a])[:, None]
                anchor = xp + _rot(xq, jp)
            xq = _norm(xq)
            xp = anchor - _rot(xq, jp)
        pos[:, i], quat[:, i] = xp, _norm(xq)
    return pos, quat

"""One episode of a clip as an MCAP file (docs/format.md "Episode file").

Channels (all optional but poses):
  /clip/poses     nabla.clips.PoseBlock     world pose of every scene body, per frame (codec.encode_poses)
  /clip/qpos      nabla.clips.QposBlock     or (qpos mode) the generalized positions; the viewer poses the bodies with
                                            the scene's kinematics (kinematics.fk), 4x smaller than poses
  /clip/contacts  nabla.clips.ContactBlock  every contact: point, normal, geom pair, distance, world force on geom2
  /clip/applied   nabla.clips.ContactBlock  applied forces (pushes): geoms = (body, -1), dist 0
  /clip/scalars   nabla.clips.ScalarBlock   named series (reward, errors, goals, ...), channel metadata "series"
  /clip/events    json                      {frame, kind, ...}: goal changes ({pos, quat}), marks
  /clip/glb       gltf-binary               one message: the episode's own geoms (its object on a scene body, the
                                            goal's ghost under node "goal"), gltf.Builder with body_ids; compressed
                                            with the chunks (files before 19 Dec 2026: attachment "episode.glb")
  /tf, /scalars   json (foxglove=True)      foxglove.FrameTransforms and plain scalars, for Foxglove's own panels
Metadata "clip" {"json": header} (schema.ts ClipHeader).
"""
import json
from pathlib import Path

import numpy as np

from physical_analysis import codec

FORMAT, VERSION = "nabla.clips", 1
LAYOUT = {
    "nabla.clips.PoseBlock": "header <IHH3f3f frame0 nframes nbody lo ext; int16 pos [nbody][3][F] and smallest-three "
                             "quat [nbody][3][F], each delta-coded along F and byte-split; uint8 dropped index [nbody][F]",
    "nabla.clips.ContactBlock": "header <IHI3f3f frame0 nframes n lo ext; byte-split: uint16 counts[F], int16 pos[3][n], "
                                "int16 octahedral normal[2][n], int16 geoms[2][n], float16 dist[n], float16 force[3][n] "
                                "(world force on geom2 from geom1, N)",
    "nabla.clips.QposBlock": "header <IHHB frame0 nframes nq bytes; bytes 2: float32 lo[nq], ext[nq], int16 [nq][F] "
                             "delta-coded, byte-split; bytes 4: float32 [nq][F] byte-split",
    "nabla.clips.ScalarBlock": "header <IHHB frame0 nframes nseries bytes; float16 or float32 values [nseries][F] "
                               "byte-split, NaN = none",
}


class Contacts:
    """The contacts of one frame. pos (n, 3), normal (n, 3) from geom1 to geom2, geoms (n, 2) contact-geom ids of
    the scene, dist (n,) (negative: penetration), force (n, 3): the world force on geom2 from geom1, newtons."""

    def __init__(self, pos=(), normal=(), geoms=(), dist=(), force=()):
        self.pos = np.asarray(pos, np.float64).reshape(-1, 3)
        n = len(self.pos)
        self.normal = np.asarray(normal, np.float64).reshape(n, 3)
        self.geoms = np.asarray(geoms, np.int64).reshape(n, 2)
        self.dist = np.asarray(dist, np.float64).reshape(n) if len(np.atleast_1d(dist)) else np.zeros(n)
        self.force = np.asarray(force, np.float64).reshape(n, 3)

    def __len__(self):
        return len(self.pos)


class EpisodeWriter:
    """Writes one episode. Call frame() once per frame, then close() (or use it as a context manager).

    dt: seconds between frames; scene: the scene file's URL relative to the index (or the scene's hash);
    meta: the episode's fields (caption material, filter fields); series: names of the scalar series in the order
    of frame(scalars=...) lists, or None to take them from the first frame's dict; contact_source: who solved the
    contacts ("nablaengine", "mujoco", "physx", ...) and solver: its settings, both shown by the viewer;
    episode_glb: bytes of the episode's own geoms; force_check: dict(body, mass, geoms[, gravity]) adds the series
    "check.force_residual" (N): |sum of contact forces on those geoms - mass (a - g)|, a from the poses;
    foxglove: also write /tf and /scalars for Foxglove's panels (larger file); scalar_dtype: "f32" or "f16";
    kinematics: the scene's SceneExtras.kinematics (kinematics.from_mujoco): frames then take qpos= instead of pos and
    quat (qpos mode); qpos_dtype "i16" (about 1e-5 of each coordinate's range) or "f32" (lossless)."""

    def __init__(self, path, *, dt, scene, meta=None, series=None, block=64, scalar_dtype="f32", contact_source=None,
                 solver=None,
                 episode_glb=None, keypoints=None, object_body=None, force_check=None, foxglove=False,
                 body_names=None, kinematics=None, qpos_dtype="i16"):
        self.path, self.dt, self.scene, self.meta = Path(path), float(dt), scene, dict(meta or {})
        self.series, self.block = (list(series) if series is not None else None), int(block)
        self.scalar_dtype = scalar_dtype
        self.contact_source, self.solver, self.episode_glb = contact_source, solver, episode_glb
        self.keypoints, self.object_body, self.force_check = keypoints, object_body, force_check
        self.foxglove, self.body_names = foxglove, body_names
        self.kinematics, self.qpos_dtype = kinematics, qpos_dtype
        self.pos, self.quat, self.cons, self.app, self.vals, self.events = [], [], [], [], [], []
        self.qpos = []

    def frame(self, pos=None, quat=None, contacts=None, scalars=None, applied=None, qpos=None):
        """pos (B, 3) and quat (B, 4, w x y z) of every scene body, or qpos (nq,) in qpos mode; contacts: Contacts;
        scalars: dict name -> value (or a list in series order), None or NaN for none; applied: list of
        (body, point (3), force (3))."""
        if self.kinematics is not None:
            if qpos is None:
                raise ValueError("qpos mode (kinematics= given): pass qpos=")
            q = np.asarray(qpos, np.float64).reshape(-1)
            if len(q) != self.kinematics["nq"]:
                raise ValueError(f"qpos has {len(q)} values, the kinematics nq {self.kinematics['nq']}")
            self.qpos.append(q)
            pos = quat = None
        elif pos is None or quat is None:
            raise ValueError("pass pos and quat of every body (or give the writer kinematics= and pass qpos=)")
        else:
            self.pos.append(np.asarray(pos, np.float64).reshape(-1, 3))
            self.quat.append(np.asarray(quat, np.float64).reshape(-1, 4))
        self.cons.append(contacts if contacts is not None else Contacts())
        self.app.append(list(applied or []))
        if isinstance(scalars, dict):
            if self.series is None:
                self.series = list(scalars)
            for k in scalars:
                if k not in self.series:
                    raise ValueError(f"scalar {k!r} is not in the series {self.series} (pass series= to the writer)")
            self.vals.append([np.nan if scalars.get(k) is None else float(scalars[k]) for k in self.series])
        else:
            self.vals.append([np.nan if v is None else float(v) for v in (scalars or [])])

    def event(self, kind, frame=None, **data):
        """A mark at frame (default: the last frame written): kind "goal" with pos and quat moves the goal."""
        f = len(self.pos) - 1 if frame is None else int(frame)
        self.events.append(dict(frame=max(f, 0), kind=kind, **{k: _plain(v) for k, v in data.items()}))

    def goal(self, pos, quat, frame=None):
        self.event("goal", frame, pos=list(map(float, pos)), quat=list(map(float, quat)))

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        if exc[0] is None:
            self.close()

    def _residual(self):
        fc = self.force_check
        b, mass, geoms = int(fc["body"]), float(fc["mass"]), set(int(g) for g in fc["geoms"])
        g = np.asarray(fc.get("gravity", (0, 0, -9.81)), np.float64)
        p = np.stack(self.pos)[:, b]
        a = np.full_like(p, np.nan)
        a[1:-1] = (p[2:] - 2 * p[1:-1] + p[:-2]) / self.dt ** 2
        out = []
        for i, c in enumerate(self.cons):
            f = np.zeros(3)
            for k in range(len(c)):
                g1, g2 = c.geoms[k]
                if g2 in geoms and g1 not in geoms:
                    f += c.force[k]
                elif g1 in geoms and g2 not in geoms:
                    f -= c.force[k]
            out.append(float(np.linalg.norm(f - mass * (a[i] - g))) if np.isfinite(a[i]).all() else np.nan)
        return out

    def close(self):
        from mcap.writer import CompressionType, Writer
        if self.kinematics is not None and self.qpos:
            from physical_analysis.kinematics import fk
            P, Qt = fk(self.kinematics, np.stack(self.qpos))
            self.pos, self.quat = list(P), list(Qt)
        F = len(self.pos)
        if not F:
            raise ValueError("no frames")
        series = list(self.series or [])
        vals = np.array([v + [np.nan] * (len(series) - len(v)) for v in self.vals], np.float64).reshape(F, len(series))
        if self.force_check:
            series.append("check.force_residual")
            vals = np.concatenate([vals, np.array(self._residual())[:, None]], 1)
        ncon = sum(len(c) for c in self.cons)
        header = dict(format=FORMAT, version=VERSION, frames=F, dt=self.dt, nbody=int(self.pos[0].shape[0]),
                      scene=self.scene, series=series, meta=self.meta, ncontacts=int(ncon),
                      contacts=dict(source=self.contact_source, solver=self.solver,
                                    convention="force: world frame, on geom2 from geom1, N; normal from geom1 to geom2")
                      if ncon or self.contact_source else None,
                      napplied=int(sum(len(a) for a in self.app)),
                      poses="qpos" if self.kinematics is not None else "bodies")
        if self.keypoints is not None:
            header["keypoints"] = [list(map(float, k)) for k in self.keypoints]
        if self.object_body is not None:
            header["objectBody"] = int(self.object_body)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        ns = lambda f: int(round(f * self.dt * 1e9))                  # noqa: E731
        with open(self.path, "wb") as fh:
            w = Writer(fh, compression=CompressionType.ZSTD, chunk_size=1 << 20)
            w.start(profile="", library=f"physical_analysis {VERSION}")
            w.add_metadata("clip", {"json": json.dumps(_clean(header), allow_nan=False)})
            if self.episode_glb:            # a message, not an attachment: chunks are zstd-compressed (meshes 2-4x)
                ch_g = w.register_channel("/clip/glb", "gltf-binary", 0)
                w.add_message(ch_g, 0, self.episode_glb, 0, 0)
            sid = {k: w.register_schema(k, FORMAT, v.encode()) for k, v in LAYOUT.items()}
            ev_s = w.register_schema("nabla.clips.Event", "jsonschema", json.dumps(dict(
                type="object", properties=dict(frame=dict(type="integer"), kind=dict(type="string")))).encode())
            ch_p = (w.register_channel("/clip/qpos", FORMAT, sid["nabla.clips.QposBlock"]) if self.kinematics is not None
                    else w.register_channel("/clip/poses", FORMAT, sid["nabla.clips.PoseBlock"]))
            ch_c = w.register_channel("/clip/contacts", FORMAT, sid["nabla.clips.ContactBlock"]) if ncon else None
            ch_a = (w.register_channel("/clip/applied", FORMAT, sid["nabla.clips.ContactBlock"])
                    if header["napplied"] else None)
            ch_s = (w.register_channel("/clip/scalars", FORMAT, sid["nabla.clips.ScalarBlock"],
                                       {"series": json.dumps(series)}) if series else None)
            ch_e = w.register_channel("/clip/events", "json", ev_s) if self.events else None
            P, Qt = np.stack(self.pos), np.stack(self.quat)
            for seq, f0 in enumerate(range(0, F, self.block)):
                f1 = min(F, f0 + self.block)
                w.add_message(ch_p, ns(f0), codec.encode_qpos(f0, np.stack(self.qpos[f0:f1]), self.qpos_dtype)
                              if self.kinematics is not None else codec.encode_poses(f0, P[f0:f1], Qt[f0:f1]), ns(f0), seq)
                if ch_c is not None:
                    cs = self.cons[f0:f1]
                    cat = lambda a: np.concatenate([getattr(c, a) for c in cs]) if any(len(c) for c in cs) else []  # noqa: E731
                    w.add_message(ch_c, ns(f0), codec.encode_contacts(
                        f0, [len(c) for c in cs], cat("pos"), cat("normal"), cat("geoms"), cat("dist"), cat("force")),
                        ns(f0), seq)
                if ch_a is not None:
                    rows = [r for a in self.app[f0:f1] for r in a]
                    w.add_message(ch_a, ns(f0), codec.encode_contacts(
                        f0, [len(a) for a in self.app[f0:f1]], [r[1] for r in rows],
                        [_unit(r[2]) for r in rows], [[r[0], -1] for r in rows], [0.0] * len(rows),
                        [r[2] for r in rows]), ns(f0), seq)
                if ch_s is not None:
                    w.add_message(ch_s, ns(f0), codec.encode_scalars(f0, vals[f0:f1].T, self.scalar_dtype), ns(f0), seq)
            if ch_e is not None:
                for i, e in enumerate(sorted(self.events, key=lambda e: e["frame"])):
                    w.add_message(ch_e, ns(e["frame"]), json.dumps(_clean(e), allow_nan=False).encode(), ns(e["frame"]), i)
            if self.foxglove:
                self._foxglove(w, P, Qt, series, vals, ns)
            w.finish()
        return dict(path=str(self.path), bytes=self.path.stat().st_size, frames=F, contacts=int(ncon))

    def _foxglove(self, w, P, Qt, series, vals, ns):
        names = self.body_names or [f"body{i}" for i in range(P.shape[1])]
        tf_s = w.register_schema("foxglove.FrameTransforms", "jsonschema", json.dumps(dict(type="object")).encode())
        sc_s = w.register_schema("nabla.clips.Scalars", "jsonschema", json.dumps(dict(type="object")).encode())
        ch_t, ch_v = w.register_channel("/tf", "json", tf_s), w.register_channel("/scalars", "json", sc_s)
        for f in range(P.shape[0]):
            sec, nsec = divmod(ns(f), 10 ** 9)
            ts = dict(sec=sec, nsec=nsec)
            tr = [dict(timestamp=ts, parent_frame_id="world", child_frame_id=names[b],
                       translation=dict(x=P[f, b, 0], y=P[f, b, 1], z=P[f, b, 2]),
                       rotation=dict(x=Qt[f, b, 1], y=Qt[f, b, 2], z=Qt[f, b, 3], w=Qt[f, b, 0]))
                  for b in range(P.shape[1])]
            w.add_message(ch_t, ns(f), json.dumps(dict(transforms=tr), default=_plain).encode(), ns(f), f)
            row = {k: (None if not np.isfinite(v) else float(v)) for k, v in zip(series, vals[f])}
            w.add_message(ch_v, ns(f), json.dumps(dict(timestamp=ts, **row)).encode(), ns(f), f)


def read_episode(path, kinematics=None):
    """The episode at path as numpy arrays: dict(header, pos (F, B, 3), quat (F, B, 4), contacts (list per frame of
    dicts of arrays, or None), applied, scalars {name: (F,)}, events, attachments {name: bytes}, qpos (F, nq) or
    None). A qpos-mode episode needs its scene's kinematics for pos and quat (else they stay zero)."""
    import io
    from mcap.reader import make_reader
    from physical_analysis.transport import read_bytes
    with io.BytesIO(read_bytes(path)) as fh:
        r = make_reader(fh)
        header = None
        for m in r.iter_metadata():
            if m.name == "clip":
                header = json.loads(m.metadata["json"])
        if header is None:
            raise ValueError(f"{path}: no clip metadata (not a nabla.clips episode)")
        atts = {a.name: a.data for a in r.iter_attachments()}
        F, B = header["frames"], header["nbody"]
        pos, quat = np.zeros((F, B, 3)), np.zeros((F, B, 4))
        cons, app = ([None] * F if header.get("ncontacts") else None), ([None] * F if header.get("napplied") else None)
        scal, events = {k: np.full(F, np.nan) for k in header.get("series", [])}, []
        qpos = None
        for _, ch, msg in r.iter_messages():
            if ch.topic == "/clip/qpos":
                f0, q = codec.decode_qpos(msg.data)
                if qpos is None:
                    qpos = np.zeros((F, q.shape[1]))
                qpos[f0:f0 + len(q)] = q
            elif ch.topic == "/clip/poses":
                f0, p, q = codec.decode_poses(msg.data)
                pos[f0:f0 + len(p)], quat[f0:f0 + len(q)] = p, q
            elif ch.topic in ("/clip/contacts", "/clip/applied"):
                c = codec.decode_contacts(msg.data)
                off = np.concatenate([[0], np.cumsum(c["counts"])]).astype(np.int64)
                tgt = cons if ch.topic == "/clip/contacts" else app
                for i in range(len(c["counts"])):
                    s = slice(int(off[i]), int(off[i + 1]))
                    tgt[c["frame0"] + i] = {k: c[k][s] for k in ("pos", "normal", "geoms", "dist", "force")}
            elif ch.topic == "/clip/scalars":
                f0, v = codec.decode_scalars(msg.data)
                names = json.loads(ch.metadata["series"])
                for k, row in zip(names, v):
                    scal[k][f0:f0 + len(row)] = row
            elif ch.topic == "/clip/events":
                events.append(json.loads(msg.data))
            elif ch.topic == "/clip/glb":
                atts["episode.glb"] = msg.data
    if qpos is not None and kinematics is not None:
        from physical_analysis.kinematics import fk
        pos, quat = fk(kinematics, qpos)
    return dict(header=header, pos=pos, quat=quat, contacts=cons, applied=app, scalars=scal, events=events,
                attachments=atts, qpos=qpos)


def _unit(v):
    v = np.asarray(v, np.float64)
    n = np.linalg.norm(v)
    return v / n if n > 0 else np.array([0.0, 0.0, 1.0])


def _clean(v):
    """v with numpy values as Python ones and NaN / inf as None (JSON has no NaN)."""
    v = _plain(v)
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    if isinstance(v, float) and not np.isfinite(v):
        return None
    return v


def _plain(v):
    if isinstance(v, np.ndarray):
        return v.tolist()
    if isinstance(v, np.generic):
        return v.item()
    return v

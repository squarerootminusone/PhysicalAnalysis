"""The scene of a clip as glTF 2.0 binary (.glb): one node per body, the body's geoms as child nodes, z up.

glTF is y up, so the root node "world" turns the z-up world into y up (other viewers show it upright); the viewer
undoes that turn. MuJoCo's primitive geoms are tessellated, so any glTF viewer can show the scene. Positions are
int16 and normals int8 (KHR_mesh_quantization), which halves the file. The clip metadata is in
scenes[0].extras.nablaClips (viewer/src/schema.ts SceneExtras). docs/format.md "Scene".
"""
import json
import struct

import numpy as np

PLANE, HFIELD, SPHERE, CAPSULE, ELLIPSOID, CYLINDER, BOX, MESH = 0, 1, 2, 3, 4, 5, 6, 7
NAMES = {PLANE: "plane", SPHERE: "sphere", CAPSULE: "capsule", ELLIPSOID: "ellipsoid", CYLINDER: "cylinder",
         BOX: "box", MESH: "mesh"}


def _sphere(r=1.0, nu=20, nv=14):
    u = np.linspace(0, 2 * np.pi, nu + 1)
    v = np.linspace(0, np.pi, nv + 1)
    uu, vv = np.meshgrid(u, v)
    n = np.stack([np.sin(vv) * np.cos(uu), np.sin(vv) * np.sin(uu), np.cos(vv)], -1).reshape(-1, 3)
    f = []
    for j in range(nv):
        for i in range(nu):
            a, b = j * (nu + 1) + i, (j + 1) * (nu + 1) + i
            f += [[a, b, a + 1], [a + 1, b, b + 1]]
    return n * r, n.copy(), np.array(f)


def _capsule(r, h, nu=16, nv=6):
    """A capsule along z: half length h, radius r."""
    u = np.linspace(0, 2 * np.pi, nu + 1)
    rows = []                                      # (polar angle, z offset)
    for k in range(nv + 1):
        rows.append((np.pi / 2 * k / nv, h))
    for k in range(nv + 1):
        rows.append((np.pi / 2 + np.pi / 2 * k / nv, -h))
    v, n = [], []
    for th, zo in rows:
        for a in u:
            d = np.array([np.sin(th) * np.cos(a), np.sin(th) * np.sin(a), np.cos(th)])
            v.append(d * r + [0, 0, zo])
            n.append(d)
    f = []
    for j in range(len(rows) - 1):
        for i in range(nu):
            a, b = j * (nu + 1) + i, (j + 1) * (nu + 1) + i
            f += [[a, b, a + 1], [a + 1, b, b + 1]]
    return np.array(v), np.array(n), np.array(f)


def _cylinder(r, h, nu=24):
    u = np.linspace(0, 2 * np.pi, nu + 1)
    c, s = np.cos(u), np.sin(u)
    v, n, f = [], [], []
    for z in (h, -h):                                # the side
        for i in range(nu + 1):
            v.append([r * c[i], r * s[i], z])
            n.append([c[i], s[i], 0])
    for i in range(nu):
        a, b = i, nu + 1 + i
        f += [[a, b, a + 1], [a + 1, b, b + 1]]
    for z, sg in ((h, 1), (-h, -1)):                 # the caps
        o = len(v)
        v.append([0, 0, z])
        n.append([0, 0, sg])
        for i in range(nu + 1):
            v.append([r * c[i], r * s[i], z])
            n.append([0, 0, sg])
        for i in range(nu):
            f.append([o, o + 1 + i, o + 2 + i] if sg > 0 else [o, o + 2 + i, o + 1 + i])
    return np.array(v), np.array(n), np.array(f)


def _box(sx, sy, sz):
    v, n, f = [], [], []
    for ax in range(3):
        for sg in (1, -1):
            d = np.zeros(3)
            d[ax] = sg
            u, w = np.roll(np.eye(3), -1, 0)[ax], np.roll(np.eye(3), -2, 0)[ax]
            if sg < 0:
                u, w = w, u
            o = len(v)
            for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                v.append((d + a * u + b * w) * [sx, sy, sz])
                n.append(d)
            f += [[o, o + 1, o + 2], [o, o + 2, o + 3]]
    return np.array(v), np.array(n), np.array(f)


def _vertex_normals(v, f):
    n = np.zeros_like(v)
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    for k in range(3):
        np.add.at(n, f[:, k], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def primitive(gtype, size):
    """(vertices, normals, faces) of a MuJoCo primitive geom of this size, in the geom frame."""
    s = list(size) + [0, 0, 0]
    if gtype == PLANE:
        a, b = (s[0] or 1.0), (s[1] or 1.0)
        return (np.array([[-a, -b, 0], [a, -b, 0], [a, b, 0], [-a, b, 0]]), np.tile([0, 0, 1.0], (4, 1)),
                np.array([[0, 1, 2], [0, 2, 3]]))
    if gtype == SPHERE:
        return _sphere(s[0])
    if gtype == ELLIPSOID:
        v, _, f = _sphere(1.0)
        v = v * s[:3]
        return v, _vertex_normals(v, f), f
    if gtype == CAPSULE:
        return _capsule(s[0], s[1])
    if gtype == CYLINDER:
        return _cylinder(s[0], s[1])
    if gtype == BOX:
        return _box(*s[:3])
    raise ValueError(f"geom type {gtype}: no tessellation")


class Builder:
    """Collects bodies and geoms and writes a .glb. Bodies are indexed as the poses are (the order of add_body)."""

    def __init__(self):
        self.bodies, self.geoms, self.meshes, self.extras = [], [], [], {}
        self.float_meshes = set()

    def add_body(self, name):
        self.bodies.append(dict(name=name, geoms=[]))
        return len(self.bodies) - 1

    def add_mesh(self, vertices, faces, colors=None, quantize=True):
        """A mesh shared by geoms (mesh=index in add_geom). colors: per-vertex display (sRGB) colours, (n, 3) in 0..1
        or 0..255 integers; written as glTF's linear COLOR_0 (16 bit). Give such geoms rgba white: glTF multiplies.
        quantize=False keeps float32 positions in the geom's frame (no node scale), for shaders that read them in
        metres (objectShader hooks); the default int16 is a third smaller."""
        v, f = np.asarray(vertices, np.float64).reshape(-1, 3), np.asarray(faces, np.int64).reshape(-1, 3)
        c = None
        if colors is not None:
            c = np.asarray(colors).reshape(-1, 3)
            c = c.astype(np.float64) / 255.0 if np.issubdtype(c.dtype, np.integer) else c.astype(np.float64)
            if len(c) != len(v):
                raise ValueError(f"{len(c)} colours for {len(v)} vertices")
        self.meshes.append((v, _vertex_normals(v, f), f, c))
        if not quantize:
            self.float_meshes.add(len(self.meshes) - 1)
        return len(self.meshes) - 1

    def add_geom(self, body, gtype, size=(0, 0, 0), pos=(0, 0, 0), quat=(1, 0, 0, 0), rgba=(0.7, 0.7, 0.7, 1),
                 name="", mesh=None, **extras):
        """A geom on body (an index of add_body; -1: the goal frame of an episode file). quat: w x y z."""
        if gtype not in NAMES:
            return None
        if gtype == MESH:
            if mesh is None:
                raise ValueError("a mesh geom needs mesh=<add_mesh index>")
            key = ("mesh", mesh)
        else:
            key = (gtype, tuple(round(float(x), 7) for x in size[:3]))
        g = dict(key=key, gtype=gtype, size=[float(x) for x in size[:3]], pos=[float(x) for x in pos],
                 quat=[float(x) for x in quat], rgba=[float(x) for x in rgba], name=name,
                 extras={k: v for k, v in extras.items() if v is not None})
        if body == -1:
            self.extras.setdefault("_goal", []).append(g)
        else:
            self.bodies[body]["geoms"].append(g)
        return g

    def glb(self, extras=None, body_ids=None):
        """The .glb bytes. extras: scenes[0].extras.nablaClips; body_ids: the pose index of each body node (default
        0, 1, ...; episode files give the scene's indices of the bodies they add geoms to)."""
        buf, views, accessors, meshes, materials, nodes = bytearray(), [], [], [], [], []
        mat_ix, mesh_ix, geo_ix = {}, {}, {}

        def view(data, target=None, stride=None):
            while len(buf) % 4:
                buf.append(0)
            v = dict(buffer=0, byteOffset=len(buf), byteLength=len(data))
            if target:
                v["target"] = target
            if stride:
                v["byteStride"] = stride
            buf.extend(data)
            views.append(v)
            return len(views) - 1

        def material(rgba, double):
            k = (tuple(round(x, 4) for x in rgba), double)
            if k not in mat_ix:
                # glTF colours are linear; MuJoCo's rgba are display (sRGB) colours
                lin = [((c / 12.92) if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4) for c in k[0][:3]] + [k[0][3]]
                m = dict(pbrMetallicRoughness=dict(baseColorFactor=[round(c, 5) for c in lin], metallicFactor=0.05,
                                                   roughnessFactor=0.6), doubleSided=double)
                if rgba[3] < 1:
                    m["alphaMode"] = "BLEND"
                mat_ix[k] = len(materials)
                materials.append(m)
            return mat_ix[k]

        def geometry(g):
            """(first accessor, translation, scale) of the quantized geometry of geom g, shared by equal geoms."""
            if g["key"] in geo_ix:
                return geo_ix[g["key"]]
            v, n, f, col = (self.meshes[g["key"][1]] if g["gtype"] == MESH else (*primitive(g["gtype"], g["size"]), None))
            lo, hi = v.min(0), v.max(0)
            c, half = (lo + hi) / 2, np.maximum((hi - lo) / 2, 1e-9)
            flt = g["gtype"] == MESH and g["key"][1] in self.float_meshes
            qv = np.clip(np.rint((v - c) / half * 32767), -32767, 32767).astype("<i2")
            qv = np.concatenate([qv, np.zeros((len(qv), 1), "<i2")], 1)                # stride 8
            qn = np.clip(np.rint(n * 127), -127, 127).astype("i1")
            qn = np.concatenate([qn, np.zeros((len(qn), 1), "i1")], 1)                 # stride 4
            idx = f.astype("<u2" if len(v) < 65536 else "<u4")
            a0 = len(accessors)
            if flt:
                fv = v.astype("<f4")
                accessors.append(dict(bufferView=view(fv.tobytes(), 34962), componentType=5126, count=len(v), type="VEC3",
                                      min=fv.min(0).tolist(), max=fv.max(0).tolist()))
                c, half = [0.0, 0.0, 0.0], [1.0, 1.0, 1.0]
            else:
                accessors.append(dict(bufferView=view(qv.tobytes(), 34962, 8), componentType=5122, normalized=True,
                                      count=len(v), type="VEC3", min=qv.min(0).tolist(), max=qv.max(0).tolist()))  # raw int16
            c = c.tolist() if hasattr(c, "tolist") else c
            half = half.tolist() if hasattr(half, "tolist") else half
            accessors.append(dict(bufferView=view(qn.tobytes(), 34962, 4), componentType=5120, normalized=True,
                                  count=len(v), type="VEC3"))
            accessors.append(dict(bufferView=view(idx.tobytes(), 34963), componentType=5123 if idx.itemsize == 2
                                  else 5125, count=int(idx.size), type="SCALAR"))
            if col is not None:
                lin = np.where(col <= 0.04045, col / 12.92, ((col + 0.055) / 1.055) ** 2.4)
                qc = np.concatenate([np.rint(np.clip(lin, 0, 1) * 65535), np.full((len(lin), 1), 65535)], 1).astype("<u2")
                accessors.append(dict(bufferView=view(qc.tobytes(), 34962, 8), componentType=5123, normalized=True,
                                      count=len(v), type="VEC4"))
            geo_ix[g["key"]] = (a0, c, half, col is not None)
            return geo_ix[g["key"]]

        def geom_node(g):
            a0, c, half, colored = geometry(g)
            mat = material(g["rgba"], g["gtype"] == PLANE)
            if (g["key"], mat) not in mesh_ix:
                attrs = dict(POSITION=a0, NORMAL=a0 + 1, **(dict(COLOR_0=a0 + 3) if colored else {}))
                meshes.append(dict(primitives=[dict(attributes=attrs, indices=a0 + 2, material=mat)]))
                mesh_ix[(g["key"], mat)] = len(meshes) - 1
            w, x, y, z = g["quat"]
            nodes.append(dict(mesh=mesh_ix[(g["key"], mat)], translation=c, scale=half))
            ex = dict(geom=g["name"], type=NAMES[g["gtype"]], size=g["size"], **g["extras"])
            nodes.append(dict(name=g["name"] or NAMES[g["gtype"]], translation=g["pos"], rotation=[x, y, z, w],
                              children=[len(nodes) - 1], extras=ex))
            return len(nodes) - 1

        kids = []
        ids = body_ids if body_ids is not None else list(range(len(self.bodies)))
        for b, bid in zip(self.bodies, ids):
            ch = [geom_node(g) for g in b["geoms"]]
            nodes.append(dict(name=b["name"], children=ch, extras=dict(body=int(bid))) if ch else
                         dict(name=b["name"], extras=dict(body=int(bid))))
            kids.append(len(nodes) - 1)
        if self.extras.get("_goal"):
            ch = [geom_node(g) for g in self.extras["_goal"]]
            nodes.append(dict(name="goal", children=ch, extras=dict(goal=True)))
            kids.append(len(nodes) - 1)
        nodes.append(dict(name="world", children=kids, rotation=[-0.7071067811865476, 0, 0, 0.7071067811865476],
                          extras=dict(zUpRoot=True)))
        doc = dict(asset=dict(version="2.0", generator="physical_analysis"), scene=0,
                   scenes=[dict(nodes=[len(nodes) - 1], extras=dict(nablaClips=extras or {}))], nodes=nodes,
                   meshes=meshes, materials=materials or [dict()], accessors=accessors, bufferViews=views,
                   buffers=[dict(byteLength=len(buf))], extensionsUsed=["KHR_mesh_quantization"],
                   extensionsRequired=["KHR_mesh_quantization"])
        for k in ("meshes", "accessors", "bufferViews"):           # glTF arrays may not be empty
            if not doc[k]:
                del doc[k]
        if not buf:
            del doc["buffers"]
        js = json.dumps(doc, separators=(",", ":")).encode()
        js += b" " * (-len(js) % 4)
        while len(buf) % 4:
            buf.append(0)
        out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(buf))
        out += struct.pack("<II", len(js), 0x4E4F534A) + js
        if buf:
            out += struct.pack("<II", len(buf), 0x004E4942) + bytes(buf)
        else:
            out = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js)) + out[12:]
        return out


def read_glb(data):
    """(json, bin) of a .glb (for checks and tests)."""
    magic, ver, n = struct.unpack_from("<III", data)
    if magic != 0x46546C67:
        raise ValueError("not a glb")
    jl, _ = struct.unpack_from("<II", data, 12)
    js = json.loads(data[20:20 + jl])
    bl, _ = struct.unpack_from("<II", data, 20 + jl)
    return js, data[28 + jl:28 + jl + bl]


def from_mujoco(m, groups=(0, 1, 2), keep=None, contact_model=None, object_body=None, keypoints=None):
    """A Builder and its extras for MuJoCo model m (the drawing: geoms of the given groups that are not invisible).
    contact_model: the model whose geom ids the contacts use (default m); object_body: the body the task is about
    (its geoms are the "object" ones for the viewer's object-contacts filter); keypoints: points in the object frame."""
    import mujoco
    b = Builder()
    for i in range(m.nbody):
        b.add_body(mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_BODY, i) or f"body{i}")
    mesh_ix = {}
    for g in range(m.ngeom):
        rgba = np.array(m.geom_rgba[g], np.float64)
        if m.geom_matid[g] >= 0 and np.allclose(rgba, [0.5, 0.5, 0.5, 1]):
            rgba = np.array(m.mat_rgba[m.geom_matid[g]], np.float64)
        if m.geom_group[g] not in groups or rgba[3] <= 0 or (keep is not None and not keep(g)):
            continue
        mi = None
        if m.geom_type[g] == MESH:
            d = int(m.geom_dataid[g])
            if d not in mesh_ix:
                va, vn = m.mesh_vertadr[d], m.mesh_vertnum[d]
                fa, fn = m.mesh_faceadr[d], m.mesh_facenum[d]
                mesh_ix[d] = b.add_mesh(m.mesh_vert[va:va + vn], m.mesh_face[fa:fa + fn])
            mi = mesh_ix[d]
        b.add_geom(int(m.geom_bodyid[g]), int(m.geom_type[g]), m.geom_size[g], m.geom_pos[g], m.geom_quat[g], rgba,
                   mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_GEOM, g) or "", mesh=mi)
    cm = contact_model if contact_model is not None else m
    ob = None if object_body is None else (object_body if isinstance(object_body, int) else
                                           mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, object_body))
    ob_c = None if object_body is None else (object_body if isinstance(object_body, int) else
                                             mujoco.mj_name2id(cm, mujoco.mjtObj.mjOBJ_BODY, object_body))
    extras = dict(version=1, bodies=[x["name"] for x in b.bodies],
                  contactGeoms=[mujoco.mj_id2name(cm, mujoco.mjtObj.mjOBJ_GEOM, g) or f"geom{g}" for g in range(cm.ngeom)],
                  objectBody=ob, objectGeoms=[g for g in range(cm.ngeom) if ob_c is not None and cm.geom_bodyid[g] == ob_c],
                  keypoints=[list(map(float, k)) for k in (keypoints or [])])
    from physical_analysis.kinematics import from_mujoco as kin
    extras["kinematics"] = kin(m)                         # for qpos-mode episodes (EpisodeWriter(kinematics=))
    return b, extras

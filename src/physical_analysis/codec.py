"""Binary blocks of the clip format (docs/format.md "Blocks"): poses, contacts and scalar series of a run of frames.

Every block is little-endian and starts with a fixed header. Arrays are planar (one component after the other) and
byte-split (all low bytes, then all high bytes), which is what lets zstd compress them; poses are also delta-coded
along time. viewer/src/format/blocks.ts decodes the same layout; keep the two in step.
"""
import struct

import numpy as np

POSE_HEADER = struct.Struct("<IHH3f3f")      # frame0, nframes, nbody, lo[3], ext[3]
CONTACT_HEADER = struct.Struct("<IHI3f3f")   # frame0, nframes, ncontact, lo[3], ext[3]
SCALAR_HEADER = struct.Struct("<IHHB")       # frame0, nframes, nseries, bytes per value (2: float16, 4: float32)
Q = 32767                                    # int16 quantization: q in [-Q, Q]
SQRT1_2 = 0.7071067811865476
CONTACT_STEP = 1e-4                          # contact points on a 0.1 mm grid (at least)


def split_bytes(a):
    """Bytes of array a (little-endian), byte-split: byte 0 of every element, then byte 1, and so on."""
    a = np.ascontiguousarray(a, a.dtype.newbyteorder("<"))
    return a.view(np.uint8).reshape(-1, a.itemsize).T.tobytes()


def join_bytes(buf, dtype, n):
    """Inverse of split_bytes: n elements of dtype from buf."""
    dt = np.dtype(dtype).newbyteorder("<")
    b = np.frombuffer(buf, np.uint8, n * dt.itemsize).reshape(dt.itemsize, n)
    return np.ascontiguousarray(b.T).view(dt).reshape(n)


def box(points):
    """(lo, ext) of the points' bounding box (..., 3); ext at least 1e-6 on every axis."""
    p = np.asarray(points, np.float64).reshape(-1, 3)
    p = p[np.isfinite(p).all(1)]
    if not len(p):
        return np.zeros(3), np.ones(3)
    lo, hi = p.min(0), p.max(0)
    return lo, np.maximum(hi - lo, 1e-6)


def quantize(x, lo, ext):
    """int16 in [-Q, Q] of x in [lo, lo + ext] (per axis, the last axis)."""
    return np.clip(np.rint((np.asarray(x, np.float64) - lo) / ext * (2 * Q) - Q), -Q, Q).astype(np.int16)


def dequantize(q, lo, ext):
    return lo + (q.astype(np.float64) + Q) / (2 * Q) * ext


def smallest_three(quat):
    """Quaternions (..., 4), w x y z, as (index of the dropped largest component (uint8), the other three as int16
    scaled by 1 / sqrt(1/2)). The sign is chosen so that the dropped component is positive."""
    q = np.asarray(quat, np.float64)
    q = q / np.maximum(np.linalg.norm(q, axis=-1, keepdims=True), 1e-12)
    i = np.abs(q).argmax(-1)
    s = np.where(np.take_along_axis(q, i[..., None], -1) < 0, -1.0, 1.0)
    q = q * s
    keep = np.array([[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]])[i]
    rest = np.take_along_axis(q, keep, -1)
    return i.astype(np.uint8), np.clip(np.rint(rest / SQRT1_2 * Q), -Q, Q).astype(np.int16)


def from_smallest_three(i, v):
    rest = v.astype(np.float64) / Q * SQRT1_2
    big = np.sqrt(np.maximum(0.0, 1.0 - (rest ** 2).sum(-1)))
    out = np.empty(i.shape + (4,))
    keep = np.array([[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]])[i]
    np.put_along_axis(out, keep, rest, -1)
    np.put_along_axis(out, i[..., None].astype(np.int64), big[..., None], -1)
    return out


NO_NORMAL = -32768                           # octahedral code of a missing (zero) normal: PhysX's merged contacts


def octahedral(n):
    """Unit vectors (..., 3) as int16 (..., 2), octahedral mapping; zero vectors as (NO_NORMAL, NO_NORMAL)."""
    n = np.asarray(n, np.float64)
    l1 = np.abs(n).sum(-1, keepdims=True)
    zero = l1[..., 0] < 1e-9
    n = n / np.maximum(l1, 1e-12)
    x, y, z = n[..., 0], n[..., 1], n[..., 2]
    sx, sy = np.where(x >= 0, 1.0, -1.0), np.where(y >= 0, 1.0, -1.0)
    u = np.where(z >= 0, x, (1 - np.abs(y)) * sx)
    v = np.where(z >= 0, y, (1 - np.abs(x)) * sy)
    e = np.clip(np.rint(np.stack([u, v], -1) * Q), -Q, Q).astype(np.int16)
    e[zero] = NO_NORMAL
    return e


def from_octahedral(e):
    u, v = e[..., 0].astype(np.float64) / Q, e[..., 1].astype(np.float64) / Q
    z = 1 - np.abs(u) - np.abs(v)
    t = np.maximum(-z, 0)
    x = u - np.where(u >= 0, t, -t)
    y = v - np.where(v >= 0, t, -t)
    n = np.stack([x, y, z], -1)
    n = n / np.linalg.norm(n, axis=-1, keepdims=True)
    n[(e[..., 0] == NO_NORMAL) & (e[..., 1] == NO_NORMAL)] = 0
    return n


def delta(q):
    """Wrapping int16 differences along the last axis (the first value as it is)."""
    d = np.diff(q.astype(np.int32), axis=-1, prepend=0)
    return d.astype(np.int16)        # wraps modulo 2**16, undone by a wrapping cumulative sum


def undelta(d):
    return np.cumsum(d.astype(np.int64), axis=-1).astype(np.int16)    # exact: int64 sum, then modulo 2**16


def encode_poses(frame0, pos, quat):
    """A pose block: pos (F, B, 3) and quat (F, B, 4, w x y z), world frame, F frames of B bodies."""
    pos, quat = np.asarray(pos, np.float64), np.asarray(quat, np.float64)
    F, B = pos.shape[:2]
    lo, ext = box(pos)
    qp = quantize(pos, lo, ext).transpose(1, 2, 0)          # (B, 3, F)
    qi, qv = smallest_three(quat)                           # (F, B), (F, B, 3)
    qv = qv.transpose(1, 2, 0)
    return (POSE_HEADER.pack(frame0, F, B, *lo, *ext) + split_bytes(delta(qp)) + split_bytes(delta(qv))
            + qi.T.astype(np.uint8).tobytes())


def decode_poses(buf):
    """(frame0, pos (F, B, 3), quat (F, B, 4)) of a pose block."""
    frame0, F, B, *r = POSE_HEADER.unpack_from(buf)
    lo, ext = np.array(r[:3]), np.array(r[3:])
    o, n = POSE_HEADER.size, B * 3 * F
    qp = undelta(join_bytes(buf[o:o + 2 * n], np.int16, n).reshape(B, 3, F))
    o += 2 * n
    qv = undelta(join_bytes(buf[o:o + 2 * n], np.int16, n).reshape(B, 3, F))
    o += 2 * n
    qi = np.frombuffer(buf[o:o + B * F], np.uint8).reshape(B, F)
    return frame0, dequantize(qp.transpose(2, 0, 1), lo, ext), from_smallest_three(qi.T, qv.transpose(2, 0, 1))


def encode_contacts(frame0, counts, pos, normal, geoms, dist, force):
    """A contact block of len(counts) frames: counts (F,) contacts per frame, then per contact pos (N, 3), normal
    (N, 3, from geom1 to geom2), geoms (N, 2, scene contact-geom ids, negative = virtual groups), dist (N,) and
    force (N, 3): the world force on geom2 from geom1, newtons."""
    counts = np.asarray(counts, np.int64)
    N = int(counts.sum())
    pos = np.asarray(pos, np.float64).reshape(N, 3)
    lo, ext = box(pos)
    ext = np.maximum(ext, 2 * Q * CONTACT_STEP)       # points no finer than CONTACT_STEP: smaller numbers, smaller file
    return (CONTACT_HEADER.pack(frame0, len(counts), N, *lo, *ext) + split_bytes(counts.astype(np.uint16))
            + split_bytes(quantize(pos, lo, ext).T) + split_bytes(octahedral(np.asarray(normal).reshape(N, 3)).T)
            + split_bytes(np.asarray(geoms, np.int16).reshape(N, 2).T)
            + split_bytes(np.asarray(dist, np.float16).reshape(N))
            + split_bytes(np.asarray(force, np.float16).reshape(N, 3).T))


def decode_contacts(buf):
    frame0, F, N, *r = CONTACT_HEADER.unpack_from(buf)
    lo, ext = np.array(r[:3]), np.array(r[3:])
    o = CONTACT_HEADER.size

    def take(dtype, n):
        nonlocal o
        a = join_bytes(buf[o:o + np.dtype(dtype).itemsize * n], dtype, n)
        o += np.dtype(dtype).itemsize * n
        return a
    counts = take(np.uint16, F)
    pos = dequantize(take(np.int16, 3 * N).reshape(3, N).T, lo, ext)
    normal = from_octahedral(take(np.int16, 2 * N).reshape(2, N).T)
    geoms = take(np.int16, 2 * N).reshape(2, N).T
    dist = take(np.float16, N).astype(np.float64)
    force = take(np.float16, 3 * N).reshape(3, N).T.astype(np.float64)
    return dict(frame0=frame0, counts=counts, pos=pos, normal=normal, geoms=geoms, dist=dist, force=force)


def encode_scalars(frame0, values, dtype="f32"):
    """A scalar block: values (S, F), NaN where a series has no value; dtype "f16" halves it (about 3 significant
    digits; float32 anyway when a value is beyond float16's range)."""
    v = np.asarray(values, np.float64)
    S, F = v.shape
    if dtype == "f16" and np.nanmax(np.abs(v), initial=0) < 6e4:
        return SCALAR_HEADER.pack(frame0, F, S, 2) + split_bytes(v.astype(np.float16))
    return SCALAR_HEADER.pack(frame0, F, S, 4) + split_bytes(v.astype(np.float32))


def decode_scalars(buf):
    frame0, F, S, nb = SCALAR_HEADER.unpack_from(buf)
    dt = np.float16 if nb == 2 else np.float32
    return frame0, join_bytes(buf[SCALAR_HEADER.size:], dt, S * F).reshape(S, F).astype(np.float64)


QPOS_HEADER = struct.Struct("<IHHB")         # frame0, nframes, nq, bytes per value (2: int16 in a range, 4: float32)


def encode_qpos(frame0, qpos, dtype="i16"):
    """A qpos block: qpos (F, nq). "i16": each coordinate as int16 in its range over the block (lo[nq], ext[nq]
    float32 after the header), delta-coded; about 1e-5 of the range. "f32": lossless float32."""
    q = np.asarray(qpos, np.float64)
    F, nq = q.shape
    if dtype == "f32":
        return QPOS_HEADER.pack(frame0, F, nq, 4) + split_bytes(q.T.astype(np.float32))
    lo = q.min(0)
    ext = np.maximum(q.max(0) - lo, 1e-9)
    lo32, ext32 = lo.astype(np.float32), ext.astype(np.float32)
    v = quantize(q, lo32.astype(np.float64), ext32.astype(np.float64)).T          # (nq, F)
    return (QPOS_HEADER.pack(frame0, F, nq, 2) + lo32.astype("<f4").tobytes() + ext32.astype("<f4").tobytes()
            + split_bytes(delta(v)))


def decode_qpos(buf):
    """(frame0, qpos (F, nq))."""
    frame0, F, nq, nb = QPOS_HEADER.unpack_from(buf)
    o = QPOS_HEADER.size
    if nb == 4:
        return frame0, join_bytes(buf[o:], np.float32, nq * F).reshape(nq, F).T.astype(np.float64)
    lo = np.frombuffer(buf, "<f4", nq, o).astype(np.float64)
    ext = np.frombuffer(buf, "<f4", nq, o + 4 * nq).astype(np.float64)
    v = undelta(join_bytes(buf[o + 8 * nq:], np.int16, nq * F).reshape(nq, F))
    return frame0, dequantize(v.T, lo, ext)

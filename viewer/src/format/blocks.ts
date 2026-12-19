// Decoders of the binary blocks in an episode file. The layout is defined by src/physical_analysis/codec.py (the
// writer); keep the two in step. Little-endian, planar, byte-split arrays; poses delta-coded along time.

const Q = 32767;
const SQRT1_2 = Math.SQRT1_2;
const NO_NORMAL = -32768;

/** Reads n elements of `bytes` bytes each from byte-split data at offset o: element i's byte k is at o + k * n + i. */
function joinBytes(u8: Uint8Array, o: number, n: number, bytes: number): Uint8Array {
  const out = new Uint8Array(n * bytes);
  for (let k = 0; k < bytes; k++) {
    const src = o + k * n;
    for (let i = 0; i < n; i++) out[i * bytes + k] = u8[src + i]!;
  }
  return out;
}

const int16s = (u8: Uint8Array, o: number, n: number) => new Int16Array(joinBytes(u8, o, n, 2).buffer);
const uint16s = (u8: Uint8Array, o: number, n: number) => new Uint16Array(joinBytes(u8, o, n, 2).buffer);
const float32s = (u8: Uint8Array, o: number, n: number) => new Float32Array(joinBytes(u8, o, n, 4).buffer);

/** float16 bits to number. */
function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}
function float16s(u8: Uint8Array, o: number, n: number): Float32Array {
  const h = uint16s(u8, o, n), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = half(h[i]!);
  return out;
}

/** Undo the wrapping int16 delta coding of rows of length F, in place. */
function undelta(a: Int16Array, F: number): void {
  for (let r = 0; r < a.length; r += F) {
    let acc = 0;
    for (let i = 0; i < F; i++) { acc = ((acc + a[r + i]!) << 16) >> 16; a[r + i] = acc; }
  }
}

export interface PoseBlock {
  frame0: number;
  nframes: number;
  nbody: number;
  /** [frame][body][xyz] */
  pos: Float32Array;
  /** [frame][body][xyzw] (three.js order) */
  quat: Float32Array;
}

export function decodePoses(u8: Uint8Array): PoseBlock {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const frame0 = dv.getUint32(0, true), F = dv.getUint16(4, true), B = dv.getUint16(6, true);
  const lo = [0, 1, 2].map(i => dv.getFloat32(8 + 4 * i, true));
  const ext = [0, 1, 2].map(i => dv.getFloat32(20 + 4 * i, true));
  let o = 32;
  const n = B * 3 * F;
  const qp = int16s(u8, o, n); o += 2 * n; undelta(qp, F);
  const qv = int16s(u8, o, n); o += 2 * n; undelta(qv, F);
  const qi = u8.subarray(o, o + B * F);
  const pos = new Float32Array(F * B * 3), quat = new Float32Array(F * B * 4);
  const keep = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];
  const w = [0, 0, 0, 0];
  for (let b = 0; b < B; b++) {
    for (let f = 0; f < F; f++) {
      const pi = (f * B + b) * 3;
      for (let k = 0; k < 3; k++) pos[pi + k] = lo[k]! + (qp[(b * 3 + k) * F + f]! + Q) / (2 * Q) * ext[k]!;
      const idx = qi[b * F + f]!, ks = keep[idx]!;
      let ss = 0;
      for (let k = 0; k < 3; k++) { const c = qv[(b * 3 + k) * F + f]! / Q * SQRT1_2; w[ks[k]!] = c; ss += c * c; }
      w[idx] = Math.sqrt(Math.max(0, 1 - ss));
      const qo = (f * B + b) * 4;                 // stored w x y z -> three.js x y z w
      quat[qo] = w[1]!; quat[qo + 1] = w[2]!; quat[qo + 2] = w[3]!; quat[qo + 3] = w[0]!;
    }
  }
  return { frame0, nframes: F, nbody: B, pos, quat };
}

export interface ContactBlock {
  frame0: number;
  nframes: number;
  counts: Uint16Array;
  /** [contact][xyz] */
  pos: Float32Array;
  /** [contact][xyz]; zero where the engine gave none */
  normal: Float32Array;
  /** [contact][geom1, geom2] */
  geoms: Int16Array;
  dist: Float32Array;
  /** [contact][xyz]: world force on geom2 from geom1, N */
  force: Float32Array;
}

export function decodeContacts(u8: Uint8Array): ContactBlock {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const frame0 = dv.getUint32(0, true), F = dv.getUint16(4, true), N = dv.getUint32(6, true);
  const lo = [0, 1, 2].map(i => dv.getFloat32(10 + 4 * i, true));
  const ext = [0, 1, 2].map(i => dv.getFloat32(22 + 4 * i, true));
  let o = 34;
  const counts = uint16s(u8, o, F); o += 2 * F;
  const qp = int16s(u8, o, 3 * N); o += 6 * N;
  const qn = int16s(u8, o, 2 * N); o += 4 * N;
  const gg = int16s(u8, o, 2 * N); o += 4 * N;
  const dist = float16s(u8, o, N); o += 2 * N;
  const fq = float16s(u8, o, 3 * N);
  const pos = new Float32Array(3 * N), normal = new Float32Array(3 * N), geoms = new Int16Array(2 * N), force = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) {
    for (let k = 0; k < 3; k++) {
      pos[3 * i + k] = lo[k]! + (qp[k * N + i]! + Q) / (2 * Q) * ext[k]!;
      force[3 * i + k] = fq[k * N + i]!;
    }
    geoms[2 * i] = gg[i]!; geoms[2 * i + 1] = gg[N + i]!;
    const a = qn[i]!, b = qn[N + i]!;
    if (a === NO_NORMAL && b === NO_NORMAL) continue;
    const u = a / Q, v = b / Q, z = 1 - Math.abs(u) - Math.abs(v), t = Math.max(-z, 0);
    const x = u - (u >= 0 ? t : -t), y = v - (v >= 0 ? t : -t), l = Math.hypot(x, y, z) || 1;
    normal[3 * i] = x / l; normal[3 * i + 1] = y / l; normal[3 * i + 2] = z / l;
  }
  return { frame0, nframes: F, counts, pos, normal, geoms, dist, force };
}

export interface ScalarBlock {
  frame0: number;
  nframes: number;
  nseries: number;
  /** [series][frame] */
  values: Float32Array;
}

export function decodeScalars(u8: Uint8Array): ScalarBlock {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const frame0 = dv.getUint32(0, true), F = dv.getUint16(4, true), S = dv.getUint16(6, true), nb = dv.getUint8(8);
  const values = nb === 2 ? float16s(u8, 9, S * F) : float32s(u8, 9, S * F);
  return { frame0, nframes: F, nseries: S, values };
}

export interface QposBlock {
  frame0: number;
  nframes: number;
  nq: number;
  /** [frame][nq] */
  qpos: Float64Array;
}

export function decodeQpos(u8: Uint8Array): QposBlock {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const frame0 = dv.getUint32(0, true), F = dv.getUint16(4, true), nq = dv.getUint16(6, true), nb = dv.getUint8(8);
  const qpos = new Float64Array(F * nq);
  if (nb === 4) {
    const v = float32s(u8, 9, nq * F);
    for (let j = 0; j < nq; j++) for (let f = 0; f < F; f++) qpos[f * nq + j] = v[j * F + f]!;
  } else {
    const lo = [], ext = [];
    for (let j = 0; j < nq; j++) { lo.push(dv.getFloat32(9 + 4 * j, true)); ext.push(dv.getFloat32(9 + 4 * (nq + j), true)); }
    const v = int16s(u8, 9 + 8 * nq, nq * F);
    undelta(v, F);
    for (let j = 0; j < nq; j++) for (let f = 0; f < F; f++) qpos[f * nq + j] = lo[j]! + (v[j * F + f]! + Q) / (2 * Q) * ext[j]!;
  }
  return { frame0, nframes: F, nq, qpos };
}

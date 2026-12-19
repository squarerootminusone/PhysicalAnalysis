// Forward kinematics for qpos-mode episodes: body world poses from qpos and the scene's body tree, the rules of
// MuJoCo's mj_kinematics (hinge and slide count from qpos0). Same as src/physical_analysis/kinematics.py.
import type { Kinematics } from "../schema.ts";

type V3 = [number, number, number];
type Qt = [number, number, number, number];          // w x y z

const qmul = (a: Qt, b: Qt): Qt => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
const norm = (q: Qt): Qt => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
function rot(q: Qt, v: V3): V3 {
  const [w, x, y, z] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** Poses of F frames of qpos ([frame][nq]): pos [frame][body][xyz], quat [frame][body][xyzw] (three.js order). */
export function forwardKinematics(kin: Kinematics, qpos: Float64Array, F: number): { pos: Float32Array; quat: Float32Array } {
  const B = kin.bodies.length, nq = kin.nq, q0 = kin.qpos0;
  const pos = new Float32Array(F * B * 3), quat = new Float32Array(F * B * 4);
  const xp: V3[] = new Array(B), xq: Qt[] = new Array(B);
  for (let f = 0; f < F; f++) {
    const q = (i: number) => qpos[f * nq + i]!;
    xp[0] = [0, 0, 0]; xq[0] = [1, 0, 0, 0];
    for (let i = 1; i < B; i++) {
      const b = kin.bodies[i]!, pp = xp[b.parent]!, pq = xq[b.parent]!;
      const o = rot(pq, b.pos as V3);
      let p: V3 = [pp[0] + o[0], pp[1] + o[1], pp[2] + o[2]];
      let r = qmul(pq, b.quat as Qt);
      for (const j of b.joints) {
        const a = j.qposadr;
        if (j.type === 0) { p = [q(a), q(a + 1), q(a + 2)]; r = norm([q(a + 3), q(a + 4), q(a + 5), q(a + 6)]); continue; }
        const ja = rot(r, j.pos as V3);
        let anchor: V3 = [p[0] + ja[0], p[1] + ja[1], p[2] + ja[2]];
        if (j.type === 1) r = qmul(r, norm([q(a), q(a + 1), q(a + 2), q(a + 3)]));
        else if (j.type === 3) {
          const h = (q(a) - q0[a]!) / 2, s = Math.sin(h);
          r = qmul(r, [Math.cos(h), s * j.axis[0]!, s * j.axis[1]!, s * j.axis[2]!]);
        } else {
          const ax = rot(r, j.axis as V3), d = q(a) - q0[a]!;
          p = [p[0] + ax[0] * d, p[1] + ax[1] * d, p[2] + ax[2] * d];
          anchor = [anchor[0] + ax[0] * d, anchor[1] + ax[1] * d, anchor[2] + ax[2] * d];
        }
        r = norm(r);
        const jb = rot(r, j.pos as V3);
        p = [anchor[0] - jb[0], anchor[1] - jb[1], anchor[2] - jb[2]];
      }
      r = norm(r);
      xp[i] = p; xq[i] = r;
      const po = (f * B + i) * 3, qo = (f * B + i) * 4;
      pos[po] = p[0]; pos[po + 1] = p[1]; pos[po + 2] = p[2];
      quat[qo] = r[1]; quat[qo + 1] = r[2]; quat[qo + 2] = r[3]; quat[qo + 3] = r[0];
    }
    quat[(f * B) * 4 + 3] = 1;
  }
  return { pos, quat };
}

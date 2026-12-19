// The TypeScript decoders and forward kinematics against what the Python writer and reader give for the same files
// (test/fixtures, made by fixtures/make.py), and the templates.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseEpisode, posedWith } from "../src/format/episode.ts";
import { fill } from "../src/template.ts";
import type { Kinematics, TemplateContext } from "../src/schema.ts";

const fx = (n: string) => new URL(`fixtures/${n}`, import.meta.url);
const exp = JSON.parse(readFileSync(fx("expected.json"), "utf8"));
const kin: Kinematics = JSON.parse(readFileSync(fx("g1_kinematics.json"), "utf8"));
const maxErr = (a: ArrayLike<number>, b: number[]) => b.reduce((m, v, i) => Math.max(m, Math.abs(a[i]! - v)), 0);

for (const mode of ["qpos", "bodies"] as const) {
  test(`${mode} episode decodes as Python does`, () => {
    const ep = posedWith(parseEpisode(new Uint8Array(readFileSync(fx(`${mode}.mcap`)))), kin);
    const B = ep.nbody;
    assert.equal(ep.frames, 90);
    assert.equal(ep.header.poses ?? "bodies", mode);
    [0, 17, 89].forEach((f, k) => {
      const p = Array.from(ep.pos.subarray(f * B * 3, (f + 1) * B * 3));
      assert.ok(maxErr(p, exp[mode].pos[k].flat()) < 2e-6, `pos frame ${f}`);
      assert.ok(maxErr(p, exp.exact.pos[k].flat()) < 5e-4, `pos frame ${f} against the exact poses`);
      // three.js order x y z w against w x y z, either sign
      const q = ep.quat.subarray(f * B * 4, (f + 1) * B * 4), e = exp[mode].quat[k] as number[][];
      for (let b = 0; b < B; b++) {
        const [w, x, y, z] = e[b]!, s = Math.sign(q[4 * b + 3]! * w + q[4 * b]! * x) || 1;
        const d = Math.max(Math.abs(q[4 * b]! - s * x), Math.abs(q[4 * b + 1]! - s * y), Math.abs(q[4 * b + 2]! - s * z), Math.abs(q[4 * b + 3]! - s * w));
        assert.ok(d < 1e-5, `quat frame ${f} body ${b}: ${d}`);
      }
    });
    const c = ep.contacts!, s = c.start[5]!, n = c.start[6]! - s, e = exp[mode].contacts5;
    assert.equal(n, e.pos.length);
    assert.ok(maxErr(c.pos.subarray(3 * s, 3 * (s + n)), e.pos.flat()) < 1e-6);
    assert.ok(maxErr(c.normal.subarray(3 * s, 3 * (s + n)), e.normal.flat()) < 1e-6);
    assert.ok(maxErr(c.force.subarray(3 * s, 3 * (s + n)), e.force.flat()) < 1e-6);
    assert.deepEqual(Array.from(c.geoms.subarray(2 * s, 2 * (s + n))), e.geoms.flat());
    assert.ok(maxErr(ep.series.get("reward")!, exp[mode].reward) < 1e-6);
    const dist = ep.series.get("dist")!;
    exp[mode].dist.forEach((v: number | null, i: number) => (v == null ? assert.ok(Number.isNaN(dist[i])) : assert.ok(Math.abs(dist[i]! - v) < 1e-6)));
    assert.deepEqual(ep.events.map(e => e.frame), [0, 40]);
    assert.ok(ep.goalPos && Math.abs(ep.goalPos[3 * 50]! - 4) < 1e-9, "goal from the event at frame 40");
  });
}

test("templates", () => {
  const ctx = { label: "L", tag: "6 goals", t: 1.23456, s: { goals: 3, none: null, zero: 0 }, meta: { tool: "brush", "a.b": 2 }, ok: true } as unknown as TemplateContext;
  assert.equal(fill("{tag}: {label}", ctx), "6 goals: L");
  assert.equal(fill("{t|1} s{?s.goals} · goals {s.goals}{/}", ctx), "1.2 s · goals 3");
  assert.equal(fill("{?s.none}x{/}{s.none}", ctx), "–");
  assert.equal(fill("{?s.zero}zero {s.zero}{/}", ctx), "zero 0");
  assert.equal(fill("{meta.tool} {meta.a.b}", ctx), "brush 2");
  assert.equal(fill(c => c.label + "!", ctx), "L!");
});

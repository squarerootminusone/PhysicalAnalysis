// Loads one episode file (MCAP) into flat arrays the views read per frame.
import { McapStreamReader } from "@mcap/core";
import { decompress } from "fzstd";
import type { ClipHeader, FrameStats } from "../schema.ts";
import { decodeContacts, decodePoses, decodeQpos, decodeScalars } from "./blocks.ts";
import { forwardKinematics } from "./fk.ts";
import type { Kinematics } from "../schema.ts";

/** Contacts (or applied forces) of a whole episode: frame f's are start[f] .. start[f + 1]. */
export interface ContactTrack {
  start: Uint32Array;
  pos: Float32Array;
  normal: Float32Array;
  geoms: Int16Array;
  dist: Float32Array;
  force: Float32Array;
}

export interface ClipEvent {
  frame: number;
  kind: string;
  [k: string]: unknown;
}

export interface Episode {
  header: ClipHeader;
  frames: number;
  dt: number;
  nbody: number;
  /** [frame][body][xyz] */
  pos: Float32Array;
  /** [frame][body][xyzw] */
  quat: Float32Array;
  contacts: ContactTrack | null;
  applied: ContactTrack | null;
  /** Series by name, one value per frame (NaN: none); includes the derived contacts.count / object / fn. */
  series: Map<string, Float32Array>;
  events: ClipEvent[];
  /** Goal pose per frame from the "goal" events: [frame][xyz] and [frame][xyzw], or null without goals. */
  goalPos: Float32Array | null;
  goalQuat: Float32Array | null;
  /** qpos-mode episodes: [frame][nq] (pos and quat are filled by posedWith once the scene is known). */
  qpos: Float64Array | null;
  /** The episode's own geoms (glTF), or null. */
  glb: Uint8Array | null;
  /** Time of each frame, seconds: the series "t" when the episode has one (recordings with uneven frames), else
   *  frame × dt. */
  times: Float64Array;
  bytes: number;
}

const zstd = (buf: Uint8Array, size: bigint) => decompress(buf, new Uint8Array(Number(size)));

export function parseEpisode(data: Uint8Array): Episode {
  const reader = new McapStreamReader({ decompressHandlers: { zstd } });
  reader.append(data);
  let header: ClipHeader | null = null, glb: Uint8Array | null = null;
  const topics = new Map<number, { topic: string; meta: Map<string, string> }>();
  const blocks: Record<string, Uint8Array[]> = {};
  const events: ClipEvent[] = [];
  for (let rec = reader.nextRecord(); rec; rec = reader.nextRecord()) {
    if (rec.type === "Metadata" && rec.name === "clip") header = JSON.parse(rec.metadata.get("json") ?? "null");
    else if (rec.type === "Attachment" && rec.name === "episode.glb") glb = rec.data;
    else if (rec.type === "Channel") topics.set(rec.id, { topic: rec.topic, meta: rec.metadata });
    else if (rec.type === "Message") {
      const ch = topics.get(rec.channelId);
      if (!ch) continue;
      if (ch.topic === "/clip/events") events.push(JSON.parse(new TextDecoder().decode(rec.data)));
      else if (ch.topic === "/clip/glb") glb = rec.data;
      else (blocks[ch.topic] ??= []).push(rec.data);
    }
  }
  if (!header || header.format !== "nabla.clips") throw new Error("not a nabla.clips episode (no clip metadata)");
  const F = header.frames, B = header.nbody;
  const pos = new Float32Array(F * B * 3), quat = new Float32Array(F * B * 4);
  for (const m of blocks["/clip/poses"] ?? []) {
    const b = decodePoses(m);
    pos.set(b.pos, b.frame0 * B * 3);
    quat.set(b.quat, b.frame0 * B * 4);
  }
  const track = (list: Uint8Array[] | undefined): ContactTrack | null => {
    if (!list?.length) return null;
    const bs = list.map(decodeContacts).sort((a, b) => a.frame0 - b.frame0);
    const N = bs.reduce((n, b) => n + b.pos.length / 3, 0);
    const t: ContactTrack = { start: new Uint32Array(F + 1), pos: new Float32Array(3 * N), normal: new Float32Array(3 * N),
      geoms: new Int16Array(2 * N), dist: new Float32Array(N), force: new Float32Array(3 * N) };
    let o = 0;
    for (const b of bs) {
      t.pos.set(b.pos, 3 * o); t.normal.set(b.normal, 3 * o); t.force.set(b.force, 3 * o);
      t.geoms.set(b.geoms, 2 * o); t.dist.set(b.dist, o);
      let c = o;
      for (let i = 0; i < b.nframes; i++) { t.start[b.frame0 + i] = c; c += b.counts[i]!; }
      o = c;
    }
    t.start[F] = o;
    for (let f = F - 1; f >= 0; f--) if (t.start[f]! > t.start[f + 1]!) t.start[f] = t.start[f + 1]!;
    return t;
  };
  const series = new Map<string, Float32Array>();
  for (const name of header.series) series.set(name, new Float32Array(F).fill(NaN));
  const sch = [...topics.values()].find(c => c.topic === "/clip/scalars");
  const names: string[] = sch ? JSON.parse(sch.meta.get("series") ?? "[]") : header.series;
  for (const m of blocks["/clip/scalars"] ?? []) {
    const b = decodeScalars(m);
    names.forEach((name, s) => series.get(name)?.set(b.values.subarray(s * b.nframes, (s + 1) * b.nframes), b.frame0));
  }
  events.sort((a, b) => a.frame - b.frame);
  let goalPos: Float32Array | null = null, goalQuat: Float32Array | null = null;
  const goals = events.filter(e => e.kind === "goal" && Array.isArray(e.pos));
  if (goals.length) {
    goalPos = new Float32Array(F * 3); goalQuat = new Float32Array(F * 4);
    let g = 0;
    for (let f = 0; f < F; f++) {
      while (g + 1 < goals.length && goals[g + 1]!.frame <= f) g++;
      const e = goals[g]!, p = e.pos as number[], q = e.quat as number[];
      goalPos.set(p, 3 * f);
      goalQuat[4 * f] = q[1]!; goalQuat[4 * f + 1] = q[2]!; goalQuat[4 * f + 2] = q[3]!; goalQuat[4 * f + 3] = q[0]!;
    }
  }
  let qpos: Float64Array | null = null;
  for (const m of blocks["/clip/qpos"] ?? []) {
    const b = decodeQpos(m);
    qpos ??= new Float64Array(F * b.nq);
    qpos.set(b.qpos, b.frame0 * b.nq);
  }
  const times = new Float64Array(F), ts = series.get("t");
  for (let f = 0; f < F; f++) times[f] = ts && !Number.isNaN(ts[f]!) ? ts[f]! : f * header.dt;
  const ep: Episode = { header, frames: F, dt: header.dt, nbody: B, pos, quat, contacts: track(blocks["/clip/contacts"]),
    applied: track(blocks["/clip/applied"]), series, events, goalPos, goalQuat, qpos, glb, times, bytes: data.byteLength };
  return ep;
}

/** The frame shown at time t (seconds): the last frame at or before t; fractional between frames (the grid
 *  interpolates). */
export function frameAt(ep: Episode, t: number): number {
  const T = ep.times, n = ep.frames;
  if (!(t > T[0]!)) return 0;
  if (t >= T[n - 1]!) return n - 1;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m]! <= t) lo = m; else hi = m; }
  return lo + (t - T[lo]!) / Math.max(1e-9, T[hi]! - T[lo]!);
}

/** Seconds from the first frame to the last. */
export const duration = (ep: Episode) => ep.times[ep.frames - 1]! - ep.times[0]!;

const posed = new WeakSet<Episode>();
/** Fills pos and quat of a qpos-mode episode from the scene's kinematics (once). */
export function posedWith(ep: Episode, kin: Kinematics | undefined): Episode {
  if (!ep.qpos || posed.has(ep)) return ep;
  if (!kin) throw new Error("a qpos-mode episode needs a scene with kinematics (SceneExtras.kinematics)");
  const r = forwardKinematics(kin, ep.qpos, ep.frames);
  ep.pos = r.pos; ep.quat = r.quat;
  posed.add(ep);
  return ep;
}

/** Adds the series contacts.count, contacts.object and contacts.fn (normal force on the object, N). */
export function addContactSeries(ep: Episode, objectGeoms: Set<number>): void {
  const c = ep.contacts;
  if (!c) return;
  const F = ep.frames, n = new Float32Array(F), no = new Float32Array(F), fn = new Float32Array(F);
  for (let f = 0; f < F; f++) {
    const s = frameStats(ep, f, objectGeoms);
    n[f] = s.ncon; no[f] = s.nobj; fn[f] = s.fn;
  }
  ep.series.set("contacts.count", n); ep.series.set("contacts.object", no); ep.series.set("contacts.fn", fn);
}

/** Contact numbers of frame f. objectGeoms: the object's contact-geom ids (and its virtual id, if any). */
export function frameStats(ep: Episode, f: number, objectGeoms: Set<number>): FrameStats {
  const c = ep.contacts;
  if (!c) return { ncon: 0, nobj: 0, fn: 0 };
  let nobj = 0, fn = 0;
  for (let i = c.start[f]!; i < c.start[f + 1]!; i++) {
    const g1 = c.geoms[2 * i]!, g2 = c.geoms[2 * i + 1]!, o1 = objectGeoms.has(g1), o2 = objectGeoms.has(g2);
    if (o1 === o2) continue;
    nobj++;
    fn += Math.abs(c.force[3 * i]! * c.normal[3 * i]! + c.force[3 * i + 1]! * c.normal[3 * i + 1]! + c.force[3 * i + 2]! * c.normal[3 * i + 2]!);
  }
  return { ncon: c.start[f + 1]! - c.start[f]!, nobj, fn };
}

/** An episode file's MCAP bytes: the file itself, or the base64 inside a text-transport wrapper (.mcap.json). */
export function unwrap(data: Uint8Array): Uint8Array {
  if (data[0] !== 0x7b) return data;                 // "{"
  const doc = JSON.parse(new TextDecoder().decode(data));
  if (doc?.format !== "nabla.clips.b64" || typeof doc.data !== "string") throw new Error("a .json episode must be a nabla.clips.b64 wrapper");
  const bin = atob(doc.data), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const cache = new Map<string, Promise<Episode>>();
let loadedBytes = 0;
/** Bytes fetched so far by every viewer on the page (the loading note). */
export const bytesLoaded = () => loadedBytes;

/** Fetches and parses an episode once per URL; onProgress is called as bytes arrive. */
export function loadEpisode(url: string, onProgress?: () => void): Promise<Episode> {
  let p = cache.get(url);
  if (!p) {
    p = fetchBytes(url, onProgress).then(b => parseEpisode(unwrap(b)));
    cache.set(url, p);
    p.catch(() => cache.delete(url));
  }
  return p;
}

export async function fetchBytes(url: string, onProgress?: () => void): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  if (!r.body) return new Uint8Array(await r.arrayBuffer());
  const reader = r.body.getReader(), parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); n += value.length; loadedBytes += value.length; onProgress?.();
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return all;
}

// Loads a scene .glb (and an episode's own geoms) with three.js's GLTFLoader.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { SceneExtras } from "../schema.ts";
import { fetchBytes } from "./episode.ts";

export interface SceneTemplate {
  /** The glTF scene, z up (the "world" node's turn to y up undone). Clone it per view. */
  root: THREE.Object3D;
  extras: SceneExtras;
}

const loader = new GLTFLoader();

/** glTF JSON (the text transport, its buffer a data: URI) as a .glb in memory: GLTFLoader would fetch the data: URI,
 *  which pages with a strict connect-src (claude.ai artifacts) refuse. A .glb passes through unchanged. */
export function toGlb(data: Uint8Array): Uint8Array {
  if (data[0] !== 0x7b) return data;                                 // not "{": already binary
  const doc = JSON.parse(new TextDecoder().decode(data));
  let bin = new Uint8Array(0);
  const uri: string | undefined = doc.buffers?.[0]?.uri;
  if (uri) {
    const m = /^data:[^,]*;base64,/.exec(uri);
    if (!m) throw new Error("glTF JSON scenes must embed their buffer as a base64 data: URI");
    const s = atob(uri.slice(m[0].length));
    bin = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bin[i] = s.charCodeAt(i);
    doc.buffers[0] = { byteLength: bin.length };
  }
  const pad = (n: number) => (4 - (n % 4)) % 4;
  let js = new TextEncoder().encode(JSON.stringify(doc));
  const jsLen = js.length + pad(js.length), binLen = bin.length + pad(bin.length);
  const out = new Uint8Array(12 + 8 + jsLen + (bin.length ? 8 + binLen : 0));
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
  dv.setUint32(12, jsLen, true); dv.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20); out.fill(0x20, 20 + js.length, 20 + jsLen);
  if (bin.length) { dv.setUint32(20 + jsLen, binLen, true); dv.setUint32(24 + jsLen, 0x004e4942, true); out.set(bin, 28 + jsLen); }
  js = new Uint8Array(0);
  return out;
}

export async function parseGlb(raw: Uint8Array): Promise<{ root: THREE.Object3D; extras: Record<string, unknown> }> {
  const data = toGlb(raw);
  const buf = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
    ? data.buffer as ArrayBuffer : data.slice().buffer as ArrayBuffer;
  const gltf = await loader.parseAsync(buf, "");
  const root = gltf.scene;
  root.traverse(o => {
    if (o.userData?.zUpRoot) { o.quaternion.identity(); o.updateMatrix(); }
    // bounds from the vertices: files written before 19 Dec 2026 store quantized min/max as ±1, not raw int16, and
    // GLTFLoader's bounds from them are 1/32767 of the mesh, so three.js culled meshes whose centre left the view
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (g?.attributes?.position) { g.computeBoundingBox(); g.computeBoundingSphere(); }
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (m && "transparent" in m && m.transparent) m.depthWrite = false;
  });
  return { root, extras: (gltf.scene.userData?.nablaClips ?? {}) as Record<string, unknown> };
}

const cache = new Map<string, Promise<SceneTemplate>>();

export function loadScene(url: string, onProgress?: () => void): Promise<SceneTemplate> {
  let p = cache.get(url);
  if (!p) {
    p = fetchBytes(url, onProgress).then(parseGlb).then(({ root, extras }) => {
      if (!Array.isArray(extras.bodies)) throw new Error(`${url}: no nablaClips extras (not a nabla.clips scene)`);
      return { root, extras: extras as unknown as SceneExtras };
    });
    cache.set(url, p);
    p.catch(() => cache.delete(url));
  }
  return p;
}

/** Body nodes of a scene copy by pose index (extras.body), and the goal node of an episode's geoms. */
export function bodyNodes(root: THREE.Object3D, n: number): (THREE.Object3D | null)[] {
  const out: (THREE.Object3D | null)[] = new Array(n).fill(null);
  root.traverse(o => { const b = o.userData?.body; if (typeof b === "number" && b < n && !out[b]) out[b] = o; });
  return out;
}

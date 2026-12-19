// The object view: the object body held still in its own frame, the contact force painted on its surface (a
// Gaussian per contact, per pixel), a see-through sphere and a label per touching contact group, and the group's geoms
// (finger pads) drawn where they are relative to the object. It sits beside the inspector and follows its frame.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Episode } from "./format/episode.ts";
import type { SceneTemplate } from "./format/scene.ts";
import type { ContactGroup, GroupContact, ObjectViewConfig, SceneExtras } from "./schema.ts";
import { isDark, stageColor } from "./util.ts";

const PALETTE = ["#ee7fac", "#6a4ce2", "#00b894", "#257de0", "#f47230", "#b0413e", "#8a6d3b", "#c99700", "#0b7285", "#d6336c"];
/** Contacts painted at once (the strongest of the frame). */
const MAXC = 16;

/** Called with each object material's shader before it compiles: "scene" in the inspector, "object" here. */
export type ObjectShaderHook = (shader: THREE.WebGLProgramParametersWithUniforms, where: "scene" | "object") => void;

export interface Groups {
  list: (Required<Pick<ContactGroup, "name" | "color" | "geoms">> & { nodes: string[] })[];
  /** Contact geom -> group index. */
  of: Map<number, number>;
}

/** The scene's contact groups, or one group per contact geom that touches the object in this episode. */
export function groupsOf(ex: SceneExtras, ep: Episode, objGeoms: Set<number>): Groups {
  const of = new Map<number, number>();
  let list: Groups["list"];
  if (ex.contactGroups?.length) {
    list = ex.contactGroups.map((g, i) => ({ name: g.name, color: g.color ?? PALETTE[i % PALETTE.length]!, geoms: g.geoms, nodes: g.nodes ?? [] }));
  } else {
    const seen = new Set<number>(), c = ep.contacts;
    if (c) for (let i = 0; i < c.dist.length; i++) {
      const g1 = c.geoms[2 * i]!, g2 = c.geoms[2 * i + 1]!;
      if (objGeoms.has(g1) !== objGeoms.has(g2)) seen.add(objGeoms.has(g1) ? g2 : g1);
    }
    list = [...seen].sort((a, b) => a - b).map((g, i) => ({ name: ex.contactGeoms?.[g] ?? ex.virtualGeoms?.[String(g)] ?? `geom ${g}`,
      color: PALETTE[i % PALETTE.length]!, geoms: [g], nodes: [] }));
  }
  list.forEach((g, i) => { for (const id of g.geoms) if (!of.has(id)) of.set(id, i); });
  return { list, of };
}

/** One contact on the object in the object's frame: point, normal force (N), group index. */
interface ObjContact { x: number; y: number; z: number; fn: number; g: number; nx: number; ny: number; nz: number; d: number }

/** The contacts on the object at frame f, in the frame `inv` maps world to. The normal force is f·n, which is the
 *  push into the object whichever side the object is on (the normal points from geom1 to geom2). */
export function objectContacts(ep: Episode, f: number, objGeoms: Set<number>, groups: Groups, inv: THREE.Matrix4): ObjContact[] {
  const c = ep.contacts, out: ObjContact[] = [];
  if (!c) return out;
  const v = new THREE.Vector3(), n = new THREE.Vector3(), rot = new THREE.Matrix3().setFromMatrix4(inv);
  for (let i = c.start[f]!; i < c.start[f + 1]!; i++) {
    const g1 = c.geoms[2 * i]!, g2 = c.geoms[2 * i + 1]!, o1 = objGeoms.has(g1), o2 = objGeoms.has(g2);
    if (o1 === o2) continue;
    const g = groups.of.get(o2 ? g1 : g2);
    if (g == null) continue;
    const fx = c.force[3 * i]!, fy = c.force[3 * i + 1]!, fz = c.force[3 * i + 2]!;
    n.set(c.normal[3 * i]!, c.normal[3 * i + 1]!, c.normal[3 * i + 2]!);
    const has = n.lengthSq() > 0, fn = has ? fx * n.x + fy * n.y + fz * n.z : Math.hypot(fx, fy, fz);
    if (o2) n.negate();                                         // outward normal of the object
    n.applyMatrix3(rot);
    v.set(c.pos[3 * i]!, c.pos[3 * i + 1]!, c.pos[3 * i + 2]!).applyMatrix4(inv);
    out.push({ x: v.x, y: v.y, z: v.z, fn: Math.abs(fn), g, nx: has ? n.x : 0, ny: has ? n.y : 0, nz: has ? n.z : 0, d: c.dist[i]! });
  }
  return out;
}

/** Per touching group: force-weighted point, mean normal, summed force, smallest distance. */
export function groupContacts(cs: ObjContact[], groups: Groups, minForce: number): GroupContact[] {
  const acc = new Map<number, { p: number[]; n: number[]; f: number; d: number }>();
  for (const c of cs) {
    if (c.fn < minForce) continue;
    const a = acc.get(c.g) ?? { p: [0, 0, 0], n: [0, 0, 0], f: 0, d: Infinity };
    a.p[0]! += c.x * c.fn; a.p[1]! += c.y * c.fn; a.p[2]! += c.z * c.fn;
    a.n[0]! += c.nx; a.n[1]! += c.ny; a.n[2]! += c.nz;
    a.f += c.fn; a.d = Math.min(a.d, c.d);
    acc.set(c.g, a);
  }
  return [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([g, a]) => {
    const l = Math.hypot(a.n[0]!, a.n[1]!, a.n[2]!) || 1, gr = groups.list[g]!;
    return { name: gr.name, color: gr.color, point: a.p.map(x => x / a.f), normal: a.n.map(x => x / l), force: a.f, dist: a.d };
  });
}

const HEAT_GLSL = `
uniform vec4 paC[${MAXC}]; uniform float paHmax; uniform float paSig; varying vec3 paObj;
vec3 paHeat(float a) {
  vec3 c0 = vec3(1.0, 0.961, 0.706), c1 = vec3(0.996, 0.769, 0.31), c2 = vec3(0.957, 0.427, 0.263), c3 = vec3(0.843, 0.188, 0.153), c4 = vec3(0.502, 0.0, 0.149);
  float x = clamp(a, 0.0, 1.0) * 4.0;
  if (x < 1.0) return mix(c0, c1, x); if (x < 2.0) return mix(c1, c2, x - 1.0); if (x < 3.0) return mix(c2, c3, x - 2.0); return mix(c3, c4, x - 3.0);
}`;

export const objectViewDefaults = (c: ObjectViewConfig | true): Required<Omit<ObjectViewConfig, "hud">> & Pick<ObjectViewConfig, "hud"> => {
  const o = c === true ? {} : c;
  return { title: "Object, fixed", map: true, sigma: 0.005, minForce: 0.5, touch: true, pads: true, labels: true, colorbar: true, toggles: true, ...o };
};

interface Pad { obj: THREE.Object3D; body: number; rel: THREE.Matrix4; groups: number[] }

export class ObjectView {
  readonly canvas: HTMLCanvasElement;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly cfg: ReturnType<typeof objectViewDefaults>;
  /** The touching groups at the current frame. */
  touching: GroupContact[] = [];
  /** Extra points to draw on the object (object frame), e.g. a simulator rollout's contacts. */
  extraPoints: ((frame: number) => number[][] | null) | null = null;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly s3 = new THREE.Scene();
  private readonly objRoot = new THREE.Group();
  private readonly padRoot = new THREE.Group();
  private readonly U = { paC: { value: Array.from({ length: MAXC }, () => new THREE.Vector4()) }, paHmax: { value: 1 }, paSig: { value: 0.005 } };
  private spheres: THREE.Mesh[] = [];
  private pads: Pad[] = [];
  private labels: HTMLElement[] = [];
  private readonly labelHost: HTMLElement;
  private readonly xGeo = new THREE.BufferGeometry();
  private readonly xPts: THREE.Points;
  private ep: Episode | null = null;
  private objBody = -1;
  private objGeoms = new Set<number>();
  private groups: Groups = { list: [], of: new Map() };
  private frame = 0;
  private dirty = true;
  private lastSize = "";
  private readonly ro: ResizeObserver;
  private readonly m1 = new THREE.Matrix4();

  constructor(private readonly stage: HTMLElement, cfg: ObjectViewConfig | true, private readonly hook: ObjectShaderHook | null,
              private readonly height: (w: number) => number) {
    this.cfg = objectViewDefaults(cfg);
    this.U.paSig.value = this.cfg.sigma;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "pa-gl";
    stage.prepend(this.canvas);
    this.labelHost = stage;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.s3.background = new THREE.Color(stageColor(stage));
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.001, 20);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.addEventListener("change", () => { this.dirty = true; });
    this.s3.add(new THREE.HemisphereLight(0xffffff, 0x9a9a9a, 1.5 * Math.PI));
    const sun = new THREE.DirectionalLight(0xffffff, 1.1 * Math.PI);
    sun.position.set(0.6, -0.8, 1.5);
    const head = new THREE.DirectionalLight(0xffffff, 0.55 * Math.PI);           // a light from the camera
    head.position.set(0.3, 0.5, 1);
    this.camera.add(head);
    this.s3.add(sun, this.camera, this.objRoot, this.padRoot);
    this.xPts = new THREE.Points(this.xGeo, new THREE.PointsMaterial({ color: isDark(stage) ? 0xf2f2f2 : 0x111111, size: 9, sizeAttenuation: false, depthTest: false, transparent: true, opacity: 0.8 }));
    this.xPts.frustumCulled = false; this.xPts.renderOrder = 4;
    this.s3.add(this.xPts);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(stage);
  }

  resize(): void {
    const w = this.stage.clientWidth || 300, key = `${w}:${document.fullscreenElement === this.stage}`;
    if (key === this.lastSize) return;
    this.lastSize = key;
    const h = document.fullscreenElement === this.stage ? (this.stage.clientHeight || innerHeight) : this.height(w);
    this.renderer.setSize(w, h, false);
    this.canvas.style.height = h + "px";
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** The object body's geoms: the scene's and the episode's own (both under nodes with extras.body = objBody). */
  load(scene: SceneTemplate, ep: Episode, own: THREE.Object3D | null, objBody: number, objGeoms: Set<number>): void {
    this.ep = ep; this.objBody = objBody; this.objGeoms = objGeoms;
    this.objRoot.clear(); this.padRoot.clear(); this.pads = [];
    for (const s of this.spheres) s.removeFromParent();
    this.spheres = [];
    this.groups = groupsOf(scene.extras, ep, objGeoms);
    for (const src of [scene.root, own]) {
      src?.traverse(o => { if (o.userData?.body === objBody) for (const c of o.children) this.objRoot.add(c.clone(true)); });
    }
    const U = this.U, hook = this.hook;
    this.objRoot.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = (m.material as THREE.MeshStandardMaterial).clone();
      mat.onBeforeCompile = sh => {
        Object.assign(sh.uniforms, U);
        sh.vertexShader = "varying vec3 paObj;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n paObj = (modelMatrix * vec4(position, 1.0)).xyz;");
        sh.fragmentShader = HEAT_GLSL + "\n" + sh.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
  float paD = 0.0;
  for (int k = 0; k < ${MAXC}; k++) { vec3 d = paObj - paC[k].xyz; paD += paC[k].w / (6.2831853 * paSig * paSig) * exp(-dot(d, d) / (2.0 * paSig * paSig)); }
  float paA = paD / paHmax;
  diffuseColor.rgb = diffuseColor.rgb * 0.55 + 0.3;
  if (paA > 0.01) diffuseColor.rgb = mix(diffuseColor.rgb, paHeat(paA), clamp(0.55 + paA, 0.0, 1.0));`);
        hook?.(sh, "object");
      };
      mat.customProgramCacheKey = () => "pa-objview";
      m.material = mat;
    });
    // the groups' geoms: their place on their body, found in the scene template
    scene.root.updateMatrixWorld(true);
    const byName = new Map<string, number[]>();
    this.groups.list.forEach((g, i) => { for (const n of g.nodes) byName.set(n, [...(byName.get(n) ?? []), i]); });
    if (byName.size) scene.root.traverse(o => {
      const gs = byName.get(o.userData?.geom as string);
      if (!gs) return;
      let b: THREE.Object3D | null = o.parent;
      while (b && typeof b.userData?.body !== "number") b = b.parent;
      if (!b) return;
      const rel = b.matrixWorld.clone().invert().multiply(o.matrixWorld);
      const copy = o.clone(true);
      copy.position.set(0, 0, 0); copy.quaternion.identity(); copy.scale.set(1, 1, 1);
      const holder = new THREE.Group();
      holder.matrixAutoUpdate = false; holder.visible = false;
      holder.add(copy);
      const col = this.groups.list[gs[0]!]!.color;
      copy.traverse(x => {
        const m = x as THREE.Mesh;
        if (m.isMesh) { m.material = new THREE.MeshStandardMaterial({ color: col, transparent: true, opacity: 0.13, depthWrite: false, roughness: 0.8 }); m.renderOrder = 1; }
      });
      this.padRoot.add(holder);
      this.pads.push({ obj: holder, body: b.userData.body as number, rel, groups: gs });
    });
    this.spheres = this.groups.list.map(g => {
      const s = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshBasicMaterial({ color: g.color, transparent: true, opacity: 0.3, depthWrite: false }));
      s.renderOrder = 2; s.visible = false; this.s3.add(s);
      return s;
    });
    this.scaleAndAim();
    this.frame = -1;
    this.setFrame(0);
  }

  /** Colour scale: the peak of one contact's Gaussian at the episode's largest contact force. Camera: on the
   *  force-weighted centre of the contacts, from outside the object, a little above, three-quarter on. */
  private scaleAndAim(): void {
    const ep = this.ep!, sig = this.cfg.sigma;
    let fmax = 1, wsum = 0, firstTouch = -1;
    const cc = new THREE.Vector3(), pts: THREE.Vector3[] = [];
    for (let f = 0; f < ep.frames; f++) {
      const cs = objectContacts(ep, f, this.objGeoms, this.groups, this.poseInv(f));
      for (const c of cs) {
        if (c.fn > fmax) fmax = c.fn;
        if (c.fn < this.cfg.minForce) continue;
        if (firstTouch < 0) firstTouch = f;
        cc.addScaledVector(new THREE.Vector3(c.x, c.y, c.z), c.fn); wsum += c.fn;
        if (pts.length < 4000) pts.push(new THREE.Vector3(c.x, c.y, c.z));
      }
    }
    this.U.paHmax.value = fmax / (2 * Math.PI * sig * sig);
    const cbar = this.stage.querySelector(".pa-cbar span");
    if (cbar) cbar.textContent = `${Math.round(this.U.paHmax.value / 1000)} kPa`;
    const bs = new THREE.Box3().setFromObject(this.objRoot).getBoundingSphere(new THREE.Sphere());
    const rad = Math.max(0.02, bs.radius || 0.05);
    let tgt = bs.center.clone(), dist = rad * 3.4, dir = new THREE.Vector3(1.6, -2.2, 1.4).normalize();
    const up = new THREE.Vector3(0, 0, 1);
    if (wsum > 0) {
      cc.divideScalar(wsum);
      let spread = 0;
      for (const p of pts) spread = Math.max(spread, cc.distanceTo(p));
      up.applyMatrix3(new THREE.Matrix3().setFromMatrix4(this.poseInv(firstTouch)));     // world up, seen from the object
      const out = cc.clone().sub(bs.center);
      if (out.length() < 0.3 * rad) out.copy(up);
      out.normalize();
      dir = out.clone().applyAxisAngle(up, 0.6).addScaledVector(up, 0.45).normalize();
      tgt = cc.clone().lerp(bs.center, 0.25);
      dist = Math.min(rad * 3.4, Math.max(0.09, 3.2 * spread + 0.05));
    }
    this.camera.up.copy(up);
    this.controls.target.copy(tgt);
    this.camera.position.copy(tgt).addScaledVector(dir, dist);
    this.camera.near = rad / 80;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.dirty = true;
  }

  /** World to object-frame matrix at frame f. */
  private poseInv(f: number): THREE.Matrix4 {
    const ep = this.ep!, B = ep.nbody, b = this.objBody, p = (f * B + b) * 3, q = (f * B + b) * 4;
    return new THREE.Matrix4().compose(new THREE.Vector3(ep.pos[p], ep.pos[p + 1], ep.pos[p + 2]),
      new THREE.Quaternion(ep.quat[q], ep.quat[q + 1], ep.quat[q + 2], ep.quat[q + 3]), new THREE.Vector3(1, 1, 1)).invert();
  }

  refresh(): void { const f = this.frame; this.frame = -1; this.setFrame(f); }

  setFrame(f: number): void {
    const ep = this.ep;
    if (!ep || f === this.frame) return;
    this.frame = f;
    const inv = this.poseInv(f), cfg = this.cfg;
    const cs = objectContacts(ep, f, this.objGeoms, this.groups, inv);
    const on = cs.filter(c => c.fn >= cfg.minForce).sort((a, b) => b.fn - a.fn);
    this.U.paC.value.forEach((v, k) => { const c = cfg.map ? on[k] : undefined; v.set(c?.x ?? 0, c?.y ?? 0, c?.z ?? 0, c?.fn ?? 0); });
    this.touching = groupContacts(cs, this.groups, cfg.minForce);
    const touched = new Set(this.touching.map(t => this.groups.list.findIndex(g => g.name === t.name)));
    this.spheres.forEach((s, i) => {
      const t = this.touching.find(x => x.name === this.groups.list[i]!.name);
      s.visible = cfg.touch && !!t;
      if (t) { s.position.set(t.point[0]!, t.point[1]!, t.point[2]!); s.scale.setScalar(0.002 + 0.001 * Math.sqrt(t.force)); }
    });
    const B = ep.nbody;
    for (const pd of this.pads) {
      pd.obj.visible = cfg.pads && pd.groups.some(g => touched.has(g));
      if (!pd.obj.visible) continue;
      const p = (f * B + pd.body) * 3, q = (f * B + pd.body) * 4;
      this.m1.compose(new THREE.Vector3(ep.pos[p], ep.pos[p + 1], ep.pos[p + 2]),
        new THREE.Quaternion(ep.quat[q], ep.quat[q + 1], ep.quat[q + 2], ep.quat[q + 3]), new THREE.Vector3(1, 1, 1));
      pd.obj.matrix.copy(inv).multiply(this.m1).multiply(pd.rel);
    }
    const xp = this.extraPoints?.(f) ?? null;
    this.xGeo.setAttribute("position", new THREE.Float32BufferAttribute(xp ? xp.flat() : [], 3));
    this.xPts.visible = !!xp && xp.length > 0;
    this.dirty = true;
  }

  private placeLabels(): void {
    for (const l of this.labels) l.remove();
    this.labels = [];
    if (!this.cfg.labels) return;
    const W = this.stage.clientWidth, H = this.canvas.clientHeight, items: { t: GroupContact; x: number; y: number }[] = [];
    for (const t of this.touching) {
      const v = new THREE.Vector3(t.point[0], t.point[1], t.point[2]).project(this.camera);
      if (v.z > 1) continue;
      items.push({ t, x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H });
    }
    items.sort((a, b) => a.y - b.y);
    let lastY = -1e9;
    for (const it of items) {                                 // at least 18 px apart
      const y = Math.max(it.y, lastY + 18);
      lastY = y;
      const d = document.createElement("div");
      d.className = "pa-label";
      d.style.left = `${Math.round(Math.min(W - 110, it.x))}px`; d.style.top = `${Math.round(y)}px`; d.style.borderColor = it.t.color;
      d.textContent = `${it.t.name.replace(/_/g, " ")} ${it.t.force.toFixed(1)} N`;
      this.labelHost.appendChild(d);
      this.labels.push(d);
    }
  }

  draw(force = false): void {
    if (!this.dirty && !force) return;
    this.dirty = false;
    this.renderer.render(this.s3, this.camera);
    this.placeLabels();
  }

  dispose(): void {
    this.ro.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    for (const l of this.labels) l.remove();
    this.canvas.remove();
  }
}

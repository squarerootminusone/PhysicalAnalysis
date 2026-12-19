// One 3D view of an episode at a frame: the scene's bodies posed, the episode's own geoms, the goal's ghost,
// keypoints, contact points and force arrows. Grid tiles share one WebGL renderer (browsers keep about 16 contexts)
// and copy its picture into a 2D canvas; the inspector has its own.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Episode } from "./format/episode.ts";
import { frameStats } from "./format/episode.ts";
import { bodyNodes, parseGlb, type SceneTemplate } from "./format/scene.ts";
import type { ObjectShaderHook } from "./objview.ts";
import type { CameraConfig, FrameStats, OverlayConfig } from "./schema.ts";
import { isDark, stageColor } from "./util.ts";

/** Options of a large view: height over width and its largest height, the object materials' shader hook. */
export interface ViewOptions { aspect?: number; maxHeight?: number; hook?: ObjectShaderHook | null; camera?: CameraConfig; ground?: boolean }

const KPC = [0xe6194b, 0x3cb44b, 0x4363d8, 0xf58231];

export type Overlays = Required<Omit<OverlayConfig, "forceScales">>;

export const overlayDefaults = (small: boolean): Overlays => ({
  contacts: !small, forces: !small, objectOnly: false, goal: true, keypoints: !small, forceScale: 0.001, maxArrow: 0.25,
});

let shared: THREE.WebGLRenderer | null = null;
const sharedGL = () => (shared ??= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }));

/** The episode's own geoms, parsed once per episode. */
const epGeoms = new WeakMap<Episode, Promise<THREE.Object3D | null>>();
export function episodeGeoms(ep: Episode): Promise<THREE.Object3D | null> {
  let p = epGeoms.get(ep);
  if (!p) {
    p = ep.glb ? parseGlb(ep.glb).then(r => r.root) : Promise.resolve(null);
    epGeoms.set(ep, p);
  }
  return p;
}

const ghost = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false });

export class View {
  readonly canvas: HTMLCanvasElement;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  show: Overlays;
  frame = 0;
  stats: FrameStats = { ncon: 0, nobj: 0, fn: 0 };
  ep: Episode | null = null;
  scene: SceneTemplate | null = null;
  private part = 0;
  private dirty = true;
  private stale = true;
  private ctx: CanvasRenderingContext2D | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly s3 = new THREE.Scene();
  private readonly world = new THREE.Group();
  private readonly over = new THREE.Group();
  private readonly goal = new THREE.Group();
  private bodies: (THREE.Object3D | null)[] = [];
  private objBody = -1;
  private objGeoms = new Set<number>();
  private kpts: number[][] = [];
  private kpObj: THREE.Mesh[] = [];
  private kpGoal: THREE.Mesh[] = [];
  private readonly ptsGeo = new THREE.BufferGeometry();
  private readonly lineGeo = new THREE.BufferGeometry();
  private readonly pts: THREE.Points;
  private readonly lines: THREE.LineSegments;
  private readonly ro: ResizeObserver;
  private readonly v1 = new THREE.Vector3();
  private readonly q1 = new THREE.Quaternion();

  /** A see-through copy of the object at a pose per frame (x y z qw qx qy qz), e.g. where a simulator put it. */
  ghostPose: ((frame: number) => number[] | null) | null = null;
  private ghostObj: THREE.Object3D | null = null;

  constructor(private readonly stage: HTMLElement, private readonly small: boolean, overlays: Overlays,
              private readonly opts: ViewOptions = {}) {
    this.show = { ...overlays };
    this.canvas = document.createElement("canvas");
    this.canvas.className = "pa-gl";
    stage.prepend(this.canvas);
    if (small) this.ctx = this.canvas.getContext("2d");
    else {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
      this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    }
    this.s3.background = new THREE.Color(stageColor(stage));
    this.camera = new THREE.PerspectiveCamera(small ? 38 : 40, 1, 0.01, 50);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = false;
    this.controls.addEventListener("change", () => { this.dirty = true; });
    // about as bright as the old viewer (three.js r147, legacy lights and no colour management)
    this.s3.add(new THREE.HemisphereLight(0xffffff, 0x9a9a9a, 1.5 * Math.PI));
    const sun = new THREE.DirectionalLight(0xffffff, 1.1 * Math.PI);
    sun.position.set(0.6, -0.8, 1.5);
    this.s3.add(sun, this.world, this.over);
    if (opts.ground) {
      const dk = isDark(stage), g = new THREE.GridHelper(1.2, 24, dk ? 0x4a525c : 0xb8bec6, dk ? 0x353b43 : 0xc8ced5);
      g.rotation.x = Math.PI / 2;
      this.s3.add(g);
    }
    this.goal.matrixAutoUpdate = false;
    this.pts = new THREE.Points(this.ptsGeo, new THREE.PointsMaterial({ color: 0xd02000, size: 7, sizeAttenuation: false, depthTest: false }));
    this.lines = new THREE.LineSegments(this.lineGeo, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false }));
    for (const x of [this.pts, this.lines]) { x.frustumCulled = false; x.renderOrder = 2; }
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(stage);
  }

  /** Height of the view for its width (the inspector fills the screen in full screen). */
  private lastSize = "";

  resize(): void {
    const w = this.stage.clientWidth || 300;
    const key = `${w}:${document.fullscreenElement === this.stage}`;
    if (key === this.lastSize) return;                  // our own height change re-triggers the observer
    this.lastSize = key;
    const h = this.small ? Math.round(w * 0.72)
      : document.fullscreenElement === this.stage ? (this.stage.clientHeight || innerHeight)
      : this.heightFor(w);
    if (this.ctx) {
      const r = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(w * r); this.canvas.height = Math.round(h * r);
    } else this.renderer!.setSize(w, h, false);
    this.canvas.style.height = h + "px";
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  /** The large view's height at width w. */
  heightFor(w: number): number {
    return Math.max(260, Math.min(this.opts.maxHeight ?? 540, Math.round(w * (this.opts.aspect ?? 0.58))));
  }

  async load(scene: SceneTemplate, ep: Episode): Promise<void> {
    const own = await episodeGeoms(ep);
    for (const g of [this.world, this.over]) g.clear();
    this.goal.clear();
    this.over.add(this.pts, this.lines, this.goal);
    this.scene = scene; this.ep = ep;
    const root = scene.root.clone(true);
    this.world.add(root);
    this.bodies = bodyNodes(root, ep.nbody);
    for (const b of this.bodies) if (b) b.matrixAutoUpdate = true;
    if (own) {
      const copy = own.clone(true);
      const adds: [THREE.Object3D, THREE.Object3D][] = [];
      copy.traverse(o => {
        if (typeof o.userData?.body === "number") for (const c of o.children) adds.push([this.bodies[o.userData.body] ?? this.world, c]);
        if (o.userData?.goal) for (const c of o.children) adds.push([this.goal, c]);
      });
      for (const [parent, c] of adds) {
        if (parent === this.goal) c.traverse(m => { if ((m as THREE.Mesh).isMesh) (m as THREE.Mesh).material = ghost.clone(); });
        parent.add(c);
      }
    }
    const ex = scene.extras;
    this.objBody = ep.header.objectBody ?? ex.objectBody ?? -1;
    const ob = this.bodies[this.objBody], hook = this.opts.hook;
    if (ob && hook) ob.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = (m.material as THREE.Material).clone();
      mat.onBeforeCompile = sh => hook(sh, "scene");
      mat.customProgramCacheKey = () => "pa-objscene";
      m.material = mat;
    });
    this.ghostObj = null;
    if (ob) {
      const g = new THREE.Group();
      for (const c of ob.children) g.add(c.clone(true));
      g.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.material = new THREE.MeshStandardMaterial({ color: 0x2f7fd6, transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.6 }); });
      g.visible = false;
      this.over.add(g);
      this.ghostObj = g;
    }
    this.objGeoms = new Set(ex.objectGeoms ?? []);
    this.kpts = ep.header.keypoints ?? ex.keypoints ?? [];
    this.kpObj = []; this.kpGoal = [];
    this.kpts.forEach((_, i) => {
      const a = new THREE.Mesh(new THREE.SphereGeometry(0.005, 12, 8), new THREE.MeshBasicMaterial({ color: KPC[i % 4] }));
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.007, 12, 8), new THREE.MeshBasicMaterial({ color: KPC[i % 4], transparent: true, opacity: 0.45 }));
      this.over.add(a, b); this.kpObj.push(a); this.kpGoal.push(b);
    });
    this.stale = true;
    this.frameCam();
    this.setFrame(0);
  }

  /** Camera on the object's path (or the scene's middle), looking from the front left and a little above. */
  frameCam(): void {
    const ep = this.ep;
    if (!ep) return;
    const c = new THREE.Vector3(), lo = new THREE.Vector3(1e9, 1e9, 1e9), hi = new THREE.Vector3(-1e9, -1e9, -1e9);
    const B = ep.nbody, ob = this.objBody >= 0 && this.objBody < B ? this.objBody : -1, cam = this.opts.camera ?? {};
    const during = cam.during ? ep.series.get(cam.during) : undefined, some = !!during && during.some(v => v > 0);
    let n = 0;
    for (let f = 0; f < ep.frames; f += ob >= 0 ? 1 : Math.max(1, ep.frames >> 4)) {
      if (some && !(during![f]! > 0)) continue;
      for (let b = ob >= 0 ? ob : 0; b < (ob >= 0 ? ob + 1 : B); b++) {
        const p = (f * B + b) * 3, v = this.v1.set(ep.pos[p]!, ep.pos[p + 1]!, ep.pos[p + 2]!);
        c.add(v); lo.min(v); hi.max(v); n++;
      }
    }
    c.divideScalar(Math.max(1, n));
    c.z += cam.raise ?? 0;
    const ext = hi.clone().sub(lo).length();
    const d = Math.max(cam.min ?? (this.small ? 0.5 : 0.55), Math.min(cam.max ?? (ob >= 0 ? 1.1 : 3), (cam.perExtent ?? 1.8) * ext + (cam.plus ?? 0.3)));
    const az = ((cam.azimuth ?? 300) * Math.PI) / 180, el = ((cam.elevation ?? 22) * Math.PI) / 180;
    this.controls.target.copy(c);
    this.camera.position.set(c.x + d * Math.cos(el) * Math.cos(az), c.y + d * Math.cos(el) * Math.sin(az), c.z + d * Math.sin(el));
    this.controls.update();
    this.dirty = true;
  }

  centerOnObject(): void {
    const ep = this.ep;
    if (!ep || this.objBody < 0) return;
    const p = (this.frame * ep.nbody + this.objBody) * 3, c = new THREE.Vector3(ep.pos[p], ep.pos[p + 1], ep.pos[p + 2]);
    this.camera.position.add(c.clone().sub(this.controls.target));
    this.controls.target.copy(c);
    this.controls.update();
  }

  /** Redraw the overlays at the current frame (after a change of show). */
  refresh(): void { this.stale = true; this.setFrame(this.frame + this.part); }

  /** Pose the bodies at frame t; the grid's small views also draw between two frames. */
  setFrame(t: number): void {
    const ep = this.ep;
    if (!ep) return;
    const f = Math.max(0, Math.min(ep.frames - 1, Math.floor(t)));
    const u = this.small && f < ep.frames - 1 ? Math.max(0, t - f) : 0;
    if (f === this.frame && u === this.part && !this.stale) return;
    this.frame = f; this.part = u; this.stale = false;
    const B = ep.nbody, P = ep.pos, Qt = ep.quat;
    for (let b = 0; b < B; b++) {
      const node = this.bodies[b];
      if (!node) continue;
      const p = (f * B + b) * 3, q = (f * B + b) * 4;
      node.position.set(P[p]!, P[p + 1]!, P[p + 2]!);
      node.quaternion.set(Qt[q]!, Qt[q + 1]!, Qt[q + 2]!, Qt[q + 3]!);
      if (u > 0) {
        const p2 = p + B * 3, q2 = q + B * 4;
        node.position.lerp(this.v1.set(P[p2]!, P[p2 + 1]!, P[p2 + 2]!), u);
        node.quaternion.slerp(this.q1.set(Qt[q2]!, Qt[q2 + 1]!, Qt[q2 + 2]!, Qt[q2 + 3]!), u);
      }
    }
    const m4 = new THREE.Matrix4();
    if (ep.goalPos && ep.goalQuat) {
      m4.compose(new THREE.Vector3(ep.goalPos[3 * f], ep.goalPos[3 * f + 1], ep.goalPos[3 * f + 2]),
        new THREE.Quaternion(ep.goalQuat[4 * f], ep.goalQuat[4 * f + 1], ep.goalQuat[4 * f + 2], ep.goalQuat[4 * f + 3]),
        new THREE.Vector3(1, 1, 1));
      this.goal.matrix.copy(m4);
      this.goal.visible = this.show.goal;
      const succ = ep.series.get("succ"), hit = !!succ && succ[f]! > 0 && !ep.header.meta?.physx;
      this.goal.traverse(o => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m?.color) m.color.set(hit ? 0x30c060 : 0xffffff); });
    } else this.goal.visible = false;
    const ob = this.bodies[this.objBody];
    this.kpts.forEach((k, i) => {
      const v = new THREE.Vector3(k[0], k[1], k[2]);
      this.kpGoal[i]!.position.copy(v.clone().applyMatrix4(m4));
      this.kpGoal[i]!.visible = this.show.keypoints && !!ep.goalPos;
      if (ob) { this.kpObj[i]!.position.copy(v.clone().applyQuaternion(ob.quaternion).add(ob.position)); this.kpObj[i]!.visible = this.show.keypoints; }
    });
    if (this.ghostObj) {
      const gp = this.ghostPose?.(f) ?? null;
      this.ghostObj.visible = !!gp;
      if (gp) { this.ghostObj.position.set(gp[0]!, gp[1]!, gp[2]!); this.ghostObj.quaternion.set(gp[4]!, gp[5]!, gp[6]!, gp[3]!); }
    }
    this.drawContacts(f);
    this.dirty = true;
  }

  private drawContacts(f: number): void {
    const ep = this.ep!, c = ep.contacts, s = this.show;
    const Pt: number[] = [], L: number[] = [], Cl: number[] = [];
    this.stats = c ? frameStats(ep, f, this.objGeoms) : { ncon: 0, nobj: 0, fn: 0 };
    const fs = s.forceScale, cap = (v: number) => Math.min(1, s.maxArrow / Math.max(1e-9, fs * v));
    if (c && (s.contacts || s.forces)) {
      for (let i = c.start[f]!; i < c.start[f + 1]!; i++) {
        const g1 = c.geoms[2 * i]!, g2 = c.geoms[2 * i + 1]!, o1 = this.objGeoms.has(g1), obj = o1 !== this.objGeoms.has(g2);
        if (s.objectOnly && !obj) continue;
        const x = c.pos[3 * i]!, y = c.pos[3 * i + 1]!, z = c.pos[3 * i + 2]!;
        Pt.push(x, y, z);
        if (!s.forces) continue;
        let fx = c.force[3 * i]!, fy = c.force[3 * i + 1]!, fz = c.force[3 * i + 2]!;
        if (o1 && obj) { fx = -fx; fy = -fy; fz = -fz; }                 // show the force on the object
        const nx = c.normal[3 * i]!, ny = c.normal[3 * i + 1]!, nz = c.normal[3 * i + 2]!, fd = fx * nx + fy * ny + fz * nz;
        const ca = cap(Math.hypot(fx, fy, fz)), cn = cap(Math.abs(fd));
        L.push(x, y, z, x + ca * fs * fx, y + ca * fs * fy, z + ca * fs * fz); Cl.push(1, 0.31, 0, 1, 0.31, 0);
        if (nx || ny || nz) { L.push(x, y, z, x + cn * fs * fd * nx, y + cn * fs * fd * ny, z + cn * fs * fd * nz); Cl.push(0.1, 0.35, 0.95, 0.1, 0.35, 0.95); }
      }
    }
    const a = ep.applied;
    if (a && s.forces) {
      for (let i = a.start[f]!; i < a.start[f + 1]!; i++) {
        const x = a.pos[3 * i]!, y = a.pos[3 * i + 1]!, z = a.pos[3 * i + 2]!, fx = a.force[3 * i]!, fy = a.force[3 * i + 1]!, fz = a.force[3 * i + 2]!;
        const ca = cap(Math.hypot(fx, fy, fz));
        L.push(x, y, z, x + ca * fs * fx, y + ca * fs * fy, z + ca * fs * fz); Cl.push(0.55, 0.2, 0.85, 0.55, 0.2, 0.85);
      }
    }
    this.ptsGeo.setAttribute("position", new THREE.Float32BufferAttribute(Pt, 3));
    this.pts.visible = s.contacts;
    this.lineGeo.setAttribute("position", new THREE.Float32BufferAttribute(L, 3));
    this.lineGeo.setAttribute("color", new THREE.Float32BufferAttribute(Cl, 3));
    this.lines.visible = s.forces;
  }

  draw(force = false): void {
    if (!this.dirty && !force) return;
    this.dirty = false;
    if (this.renderer) { this.renderer.render(this.s3, this.camera); return; }
    const R = sharedGL(), W = this.canvas.width, H = this.canvas.height;
    if (!W || !H) return;
    if (R.domElement.width !== W || R.domElement.height !== H) R.setSize(W, H, false);
    R.render(this.s3, this.camera);
    this.ctx!.drawImage(R.domElement, 0, 0);
  }

  dispose(): void {
    this.ro.disconnect();
    this.controls.dispose();
    this.renderer?.dispose();
    this.canvas.remove();
  }
}

// Studio 3D view. Built for zero-lag editing: plain Lambert shading, the mesh is updated in place,
// a coarse mesh is drawn while dragging, rendering is on demand only.
// After slicing it shows the print as it will come out: every bead drawn at its real width and height
// (flat ribbons, or round tubes for close-up), with blobs, thin spots and sag from physics.ts.
import * as THREE from 'three';
import { SlicerCamera, viewCube } from './camera';
import { makeSurface, type Design } from './design';
import { arcDist, paintActive, ringHit } from './paint';
import { refinePaint } from './paintrefine';
import { buildMesh, exportSolids, meshSlots, meshToStl, type BuiltMesh, type ExportScope } from './meshbuild';
import type { ExportDetail } from '../cad/coasterMesh';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { checkExportFile, gzipStep, isCadFormat, writeModel, type ExportFile, type ModelFormat } from '../io/modelexport';
import { writeStep } from '../io/step';
import { cadSolids } from './cadbuild';
import { ghosts, isStandPart } from './fitting';
import { partSize } from './stand';
import { keychainSize } from './keychain';
import type { GenResult } from './generator';
import { DEFECT, type PrintSim } from './physics';

export type ColorBy = 'feature' | 'width' | 'speed' | 'flow' | 'sag' | 'defects' | 'height' | 'rules';
export type PathStyle = 'lines' | 'ribbons' | 'tubes';
export interface Hit { z: number; a: number; r: number }

const TAU = Math.PI * 2;

// Instanced bead: local x along the move (0..1), y across (±0.5 width), z up (-1..0 height, nozzle at top).
const VERT = /* glsl */ `
attribute vec3 iA; attribute vec3 iB; attribute vec2 iWH; attribute vec3 iCol;
attribute vec2 nrm;
uniform float minIdx;
varying vec3 vCol; varying float vShade;
void main() {
  if (float(gl_InstanceID) < minIdx) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 dir = iB - iA;
  float L = length(dir);
  vec3 t = L > 1e-6 ? dir / L : vec3(1.0, 0.0, 0.0);
  vec3 side = cross(t, vec3(0.0, 0.0, 1.0));
  side = length(side) > 1e-4 ? normalize(side) : vec3(1.0, 0.0, 0.0);
  vec3 up = normalize(cross(side, t));
  vec3 p = iA + dir * position.x + side * (position.y * iWH.x) + up * ((position.z) * iWH.y);
  vec3 n = normalize(side * nrm.x + up * nrm.y);
  vec3 vn = normalize(normalMatrix * n);
  vShade = 0.42 + 0.58 * abs(dot(vn, normalize(vec3(0.35, 0.55, 0.75))));
  vCol = iCol;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const FRAG = /* glsl */ `
varying vec3 vCol; varying float vShade;
void main() { gl_FragColor = vec4(vCol * vShade, 1.0); }`;

function ribbonGeo() {
  // cross section: a vertical blade (sees the wall from the side) + a horizontal blade (seen from above)
  const g = new THREE.InstancedBufferGeometry();
  const P: number[] = [], N: number[] = [], I: number[] = [];
  const quad = (pts: number[][], n: [number, number]) => { const o = P.length / 3; for (const p of pts) { P.push(...p); N.push(...n); } I.push(o, o + 1, o + 2, o, o + 2, o + 3); };
  quad([[0, 0, 0], [1, 0, 0], [1, 0, -1], [0, 0, -1]], [1, 0]);
  quad([[0, -0.5, -0.5], [1, -0.5, -0.5], [1, 0.5, -0.5], [0, 0.5, -0.5]], [0, 1]);
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('nrm', new THREE.Float32BufferAttribute(N, 2)); g.setIndex(I);
  return g;
}
function tubeGeo(sides = 8) {
  const g = new THREE.InstancedBufferGeometry();
  const P: number[] = [], N: number[] = [], I: number[] = [];
  for (let e = 0; e < 2; e++) for (let k = 0; k < sides; k++) { const t = (k / sides) * TAU, c = Math.cos(t), s = Math.sin(t); P.push(e, 0.5 * c, -0.5 + 0.5 * s); N.push(c, s); }
  for (let k = 0; k < sides; k++) { const a = k, b = (k + 1) % sides; I.push(a, sides + a, sides + b, a, sides + b, b); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('nrm', new THREE.Float32BufferAttribute(N, 2)); g.setIndex(I);
  return g;
}

export class StudioView {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
  private controls: SlicerCamera;
  private cube: { update: () => void } | null = null;
  private mesh: THREE.Mesh | null = null;
  private lines: THREE.LineSegments | null = null;
  private beads: THREE.Mesh | null = null;
  private beadIndex: Int32Array = new Int32Array(0);        // instance -> seg
  private beadLayerStart: Int32Array = new Int32Array(0);   // layer -> first instance
  private grid: THREE.Group = new THREE.Group();
  private result: GenResult | null = null;
  private sim: PrintSim | null = null;
  private design: Design | null = null;
  private surf: ((z: number, th: number) => number) | null = null;
  private bed: [number, number] = [256, 256];
  private height = 100;
  private pending = 0;
  private ro: ResizeObserver;
  private highlight: ((z: number, a: number, r: number) => [number, number, number] | null) | null = null;
  private ruledMask: Uint8Array | null = null;
  showModel = true; showToolpath = false; maxLayer = Infinity; colorBy: ColorBy = 'feature'; style: PathStyle = 'ribbons'; tubeWindow = 40; flip = false;
  pathColors = { wall: '#d9d2bb', motion: '#ff4d0a', base: '#46b98e', inner: '#a9b0bb', top: '#4fa3d9' };
  /** Line kinds drawn and pickable (NexSpiro "Show lines"). */
  visible = { outer: true, inner: true, base: true, top: true };
  /** Rule colours by rule index, for the 'rules' colour mode. */
  ruleColors: string[] = [];
  private kindVisible(k: string) { return k === 'wall' || k === 'motion' ? this.visible.outer : k === 'inner' ? this.visible.inner : k === 'base' ? this.visible.base : k === 'top' ? this.visible.top : true; }

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
    host.append(this.renderer.domElement);
    this.renderer.domElement.className = 'mxs-gl';
    // Slicer camera (Bambu Studio / PrusaSlicer behaviour) + view cube, see camera.ts
    this.camera.fov = 30; this.camera.updateProjectionMatrix();
    this.controls = new SlicerCamera(this.camera, this.renderer.domElement);
    this.controls.onChange = () => { this.cube?.update(); this.draw(); };
    this.cube = viewCube(host, this.camera, (a, e) => this.controls.look(a, e), () => this.home());
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9a9ea6, 2.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(300, -500, 400); this.scene.add(key);
    this.scene.add(this.grid);
    this.camera.up.set(0, 0, 1);
    const touch = () => { this.touched = true; }; this.canvas.addEventListener('pointerdown', touch); this.canvas.addEventListener('wheel', touch, { passive: true });
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    this.resize();
  }
  dispose() { this.ro.disconnect(); this.controls.dispose(); this.renderer.dispose(); this.host.querySelector('.mxs-cube')?.remove(); this.renderer.domElement.remove(); }
  get canvas() { return this.renderer.domElement; }

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight; if (!w || !h) return;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (!this.touched && this.height) this.fit();   // reframe while the layout settles, until the user moves the camera
    this.draw();
  }
  draw() { cancelAnimationFrame(this.pending); this.pending = requestAnimationFrame(() => { this.updateSection(); this.renderer.render(this.scene, this.camera); }); }
  // Section view (like Bambu Studio's): a plane facing the camera cuts the near part of the model away, so the inside walls can be seen and painted. 0 = off, 1 = everything cut.
  section = 0;
  private sectionPlane = new THREE.Plane();
  setSection(v: number) { this.section = v; this.draw(); }
  private updateSection() {
    const on = this.section > 0; this.renderer.localClippingEnabled = on;
    const dir = new THREE.Vector3(); this.camera.getWorldDirection(dir);
    const R = Math.max(this.height, this.gridSize) * 0.6, c = new THREE.Vector3(this.centerX, 0, this.height * 0.5);
    this.sectionPlane.setFromNormalAndCoplanarPoint(dir, c.addScaledVector(dir, (this.section * 2 - 1) * R));
    for (const o of [this.mesh, this.edgeLines]) if (o) { const m = o.material as THREE.Material, want = on ? [this.sectionPlane] : []; if ((m.clippingPlanes?.length ?? 0) !== want.length) { m.clippingPlanes = want; m.needsUpdate = true; } }
  }

  /** Selection tools take the left mouse button; right drag still orbits, wheel zooms. */
  setToolMode(on: boolean) { this.controls.toolMode = on; }
  /** Two fingers are down: the camera has the gesture. */
  pinching() { return this.controls.gesture; }

  setTheme(dark: boolean) { this.buildGrid(dark); this.draw(); }
  private gridDark = false; private gridSize = 0;
  private buildGrid(dark = this.gridDark) {
    this.gridDark = dark;
    this.grid.clear();
    const size = Math.max(200, Math.ceil(this.gridSize / 100) * 100 + 200);
    const g1 = new THREE.GridHelper(size, size / 10, dark ? 0x2b3038 : 0xd3d8e0, dark ? 0x22262d : 0xe4e7ec);
    g1.rotation.x = Math.PI / 2; this.grid.add(g1);
  }

  // ───────── model mesh
  private baseColor = new THREE.Color('#ece6dc');
  /** Rebuild the piece mesh. quick = coarse mesh for live dragging. */
  /** Background mesh builder (Web Worker) for the full-quality mesh; without one it builds here. */
  meshWorker: (() => Worker) | null = null;
  private worker: Worker | null = null;
  /** The CAD kernel's wasm bytes (the page fetches and unpacks them); null when the kernel is not available. */
  cadWasm: (() => Promise<ArrayBuffer | null>) | null = null;
  /** Tells the page how the exact CAD model is doing. */
  onCadStatus: ((s: 'building' | 'ready' | 'failed' | 'unsupported' | 'cancelled' | 'idle', info?: string) => void) | null = null;
  private cadState: 'none' | 'loading' | 'ready' | 'failed' = 'none';
  /** Shape key for which the exact model is not available (unsupported pattern): shown from the tessellated mesh instead. */
  private cadSkip = '';
  private meshFamily = '';
  /** Progress of the exact build or of an export (label + 0..1), null when nothing runs: drives the page's loader. */
  onProgress: ((p: { job: 'build' | 'export'; label: string; overall: number } | null) => void) | null = null;
  private cancelledKey = '';
  private cadWorker: Worker | null = null;
  private cadBusy = false;
  private cadJobKey = '';
  private cadTimer = 0;
  private exportCancel: (() => void) | null = null;
  /** Work-area previews are always the fast mesh; the exact CAD model is built when exporting. (Set true to build it automatically after every edit.) */
  private autoCad = false;
  private cadAvail() { return !!this.cadWasm && !!this.meshWorker && this.cadState !== 'failed'; }
  /** Coasters and stands are shown only from the exact model; the vase family shows its mesh at once and gains the exact model (true edges) when it is ready. */
  private cadFirst(d: Design) { return this.autoCad && this.cadAvail() && (d.family === 'coaster' || isStandPart(d)); }
  private cadBytes: ArrayBuffer | null = null;
  /** Shape key of the design shown as the exact (export) model because "Actual" was tapped; '' = the fast preview. */
  private actualKey = '';
  /** Tells the page when Actual turns on or off (an edit, a cancel or a failed build turns it off). */
  onActual: ((on: boolean) => void) | null = null;
  actualOn() { return !!this.actualKey; }
  private actualOff() { if (!this.actualKey) return; this.actualKey = ''; this.onActual?.(false); }
  /** Build the exact model of this design and show it. Export then reuses these solids: nothing is built again. */
  showActual(): boolean {
    if (!this.design || !this.cadAvail()) return false;
    this.cancelledKey = ''; this.actualKey = this.shapeKey; this.onActual?.(true);
    this.request({ d: this.design, q: 'cad', key: this.shapeKey, seq: ++this.meshSeq });
    return true;
  }
  /** Back to the fast work-area preview. */
  showPreview() {
    const wasBuilding = this.cadBusy;
    this.actualOff();
    if (wasBuilding) { this.killCad(); this.onProgress?.(null); this.onCadStatus?.('idle'); }
    if (this.design) this.request({ d: this.design, q: 'view', key: this.shapeKey, seq: ++this.meshSeq });
  }
  private meshSeq = 0;
  private built: BuiltMesh | null = null;
  /** Show the piece. Meshes are built in the background (when a worker is available): a light traced
   *  preview while you edit, the full-quality mesh once you pause. Only the newest request waits in line,
   *  and changes that don't touch the shape (colour) never rebuild. */
  private shapeKey = '';
  private busy = false;
  private queued: { d: Design; q: 'quick' | 'view' | 'cad'; key: string; seq: number } | null = null;
  private lastApplied = 0;
  private builtQ: 'quick' | 'view' | 'cad' | null = null;
  private busyQ: 'quick' | 'view' | null = null;
  /** shape key of the full-quality mesh on screen */
  private viewKey = '';
  private idle = 0;
  private paintKey = ''; private paintTimer = 0;
  setDesign(d: Design, color = '#ece6dc', quick = false) {
    this.design = d; this.surf = makeSurface(d);
    const colourOnly = this.baseColor.getHexString() !== new THREE.Color(color).getHexString();
    this.baseColor.set(color);
    const firstFrame = this.gridSize === 0;
    if (d.family === 'coaster' && d.coaster) { const c = d.coaster, R = c.diameter / 2 + c.gap + c.wall; this.height = Math.max(20, c.floor + c.count * c.thickness + 1.5); this.gridSize = 4 * R + 20; this.centerX = c.caseOn ? (R + c.diameter / 2 + 12) / 2 : 0; }
    else if (d.family === 'keychain' && d.keychain) { const z = keychainSize(d.keychain); this.height = Math.max(10, z.t); this.gridSize = Math.max(z.w, z.h) * 1.3 + 20; this.centerX = 0; }
    else { const size = partSize(d); this.height = size.height; this.gridSize = size.diameter; this.centerX = 0; }
    this.buildGrid();
    this.buildGhosts(d);
    if (firstFrame || d.family !== this.lastFamily) { this.lastFamily = d.family; this.fit(); }
    const key = JSON.stringify({ ...d, name: '', paint: undefined });
    const pkey = JSON.stringify(d.paint ?? null), paintChanged = pkey !== this.paintKey; this.paintKey = pkey;
    if (key === this.shapeKey && this.built) {
      if (colourOnly) { this.paintMesh(); this.draw(); }
      else if (paintChanged) { clearTimeout(this.paintTimer); this.paintTimer = window.setTimeout(() => { this.paintMesh(); this.draw(); }, 40); }
      if (quick || this.viewKey === key || (this.cadFirst(d) && this.cadSkip !== key)) return;   // nothing new to build (the exact model is on its way)
      clearTimeout(this.idle);
      this.idle = window.setTimeout(() => { if (this.shapeKey === key) this.request({ d, q: 'view', key, seq: ++this.meshSeq }); }, 350);
      return;
    }
    if (this.actualKey && this.actualKey !== key) { if (this.cadBusy) { this.killCad(); this.onProgress?.(null); this.onCadStatus?.('idle'); } this.actualOff(); }   // an edit: the exact model no longer matches, the preview follows the edit
    this.shapeKey = key;
    const seq = ++this.meshSeq;
    clearTimeout(this.idle);
    // an edit makes any dense build in flight stale: drop it now so the quick preview is not stuck behind it
    if (this.busy && this.busyQ === 'view' && this.worker) { this.worker.terminate(); this.worker = null; this.busy = false; this.queued = null; }
    if (this.cadFirst(d) && this.cadSkip !== key) {
      if (this.cancelledKey === key) return;
      // another family's model must not stay on screen (wrong place, wrong zoom) while the exact one is built
      if (this.meshFamily !== `${d.family}|${d.part ?? ''}`) { if (this.mesh) this.mesh.visible = false; if (this.edgeLines) this.edgeLines.visible = false; this.draw(); }
      // wait for a pause in editing: dragging a slider must not start (and drop) one exact build after another
      clearTimeout(this.cadTimer); this.cadTimer = window.setTimeout(() => { if (this.shapeKey === key) this.request({ d, q: 'cad', key, seq: ++this.meshSeq }); }, quick ? 600 : 400);
      return;
    }   // exact model only: no tessellated preview with its seams
    this.request({ d, q: 'quick', key, seq });
    if (!quick) this.idle = window.setTimeout(() => { if (this.shapeKey === key) this.request({ d, q: 'view', key, seq: ++this.meshSeq }); }, d.family === 'coaster' ? 700 : 350);
  }
  private request(job: { d: Design; q: 'quick' | 'view' | 'cad'; key: string; seq: number }) {
    if (job.q === 'cad') { this.runCad(job); return; }
    if (!this.meshWorker) {
      // no worker (single-page build): quick preview now, full quality only after a longer pause
      if (job.q === 'quick') this.take(buildMesh(job.d, 'quick'), job);
      else { clearTimeout(this.idle); this.idle = window.setTimeout(() => { if (this.shapeKey === job.key) this.take(buildMesh(job.d, 'view'), job); }, 900); }
      return;
    }
    if (this.busy) { this.queued = job; return; }
    this.busy = true; this.busyQ = job.q;
    if (!this.worker) {
      try { this.worker = this.meshWorker(); } catch { this.meshWorker = null; this.busy = false; this.request(job); return; }
      this.worker.onerror = () => { this.worker?.terminate(); this.worker = null; this.meshWorker = null; this.busy = false; this.request(job); };
    }
    this.worker.onmessage = (e) => {
      this.busy = false; this.busyQ = null;
      const done = e.data as { id: number; ok: boolean; mesh?: BuiltMesh; q: 'quick' | 'view'; key: string; error?: string };
      if (!done.ok) console.error('mesh worker:', done.error);
      if (done.ok && done.mesh) this.take(done.mesh, { q: done.q, key: done.key, seq: done.id });
      const next = this.queued; this.queued = null;
      if (next && next.key === this.shapeKey) this.request(next);
    };
    this.worker.postMessage({ id: job.seq, kind: 'view', quality: job.q, key: job.key, design: JSON.parse(JSON.stringify(job.d)) });
  }
  /** The exact build has its own worker (and kernel), so editing and the quick preview never wait for it; a build for an older design is dropped. */
  private killCad() { if (this.cadWorker) { this.cadWorker.terminate(); this.cadWorker = null; } this.cadBusy = false; if (this.cadState !== 'failed') this.cadState = 'none'; }
  private runCad(job: { d: Design; key: string; seq: number }) {
    const fallback = () => { if (this.actualKey === job.key) { this.actualOff(); return; } if (this.design && (this.design.family === 'coaster' || isStandPart(this.design))) this.showTessellated(this.design, job.key); };
    if (!this.cadAvail()) { fallback(); return; }
    if (this.cadBusy) this.killCad();
    this.cadBusy = true; this.cadJobKey = job.key;
    this.onCadStatus?.('building'); this.onProgress?.({ job: 'build', label: 'Preparing', overall: 0 });
    const reuse = !!this.cadWorker && this.cadState === 'ready';
    let w: Worker;
    try { w = reuse ? this.cadWorker! : (this.cadWorker = this.meshWorker!()); } catch { this.cadBusy = false; this.cadState = 'failed'; this.onCadStatus?.('failed', 'a worker could not be started'); this.onProgress?.(null); fallback(); return; }
    const fail = (why: string) => { if (this.cadWorker !== w) return; this.killCad(); this.cadState = 'failed'; this.onProgress?.(null); this.onCadStatus?.('failed', why); fallback(); };
    w.onerror = (ev) => fail(ev.message || 'the CAD worker stopped');
    const post = () => w.postMessage({ id: job.seq, kind: 'cad', key: job.key, design: JSON.parse(JSON.stringify(job.d)) });
    w.onmessage = (e) => {
      if (this.cadWorker !== w) return;                       // from a worker that was dropped
      const m = e.data as { id: number; ok: boolean; kind?: string; label?: string; overall?: number; mesh?: BuiltMesh; key: string; ms?: number; error?: string; unsupported?: boolean };
      if (m.kind === 'progress') { if (this.cadJobKey === this.shapeKey) this.onProgress?.({ job: 'build', label: m.label ?? '', overall: m.overall ?? -1 }); return; }
      if (m.kind === 'init') { if (!m.ok) { fail(m.error ?? 'the kernel did not start'); return; } this.cadState = 'ready'; post(); return; }
      this.cadBusy = false; this.onProgress?.(null);
      if (m.ok && m.mesh) { if (job.key === this.shapeKey) { this.take(m.mesh, { q: 'cad', key: m.key, seq: m.id }); this.onCadStatus?.('ready', `${((m.ms ?? 0) / 1000).toFixed(1)} s`); } }
      else if (m.unsupported) { if (job.key === this.shapeKey) { this.onCadStatus?.('unsupported', m.error); fallback(); } }
      else { console.error('cad worker:', m.error); if (job.key === this.shapeKey) { this.onCadStatus?.('failed', m.error); fallback(); } }
    };
    if (reuse) { post(); return; }
    // a new worker: unpack the kernel and start it first
    this.onProgress?.({ job: 'build', label: 'Starting the CAD kernel', overall: -1 });
    this.cadState = 'loading';
    void (this.cadBytes ? Promise.resolve(this.cadBytes) : this.cadWasm!()).then((b) => {
      if (!b) throw new Error('the kernel data could not be read');
      this.cadBytes = b; if (this.cadWorker === w) w.postMessage({ id: -5, kind: 'init', wasm: b.slice(0) });
    }).catch((err) => fail(String(err?.message ?? err)));
  }
  /** The exact model is not available for this design: the tessellated mesh (quick, then full quality) is shown. */
  private showTessellated(d0: Design, key: string) {
    this.cadSkip = key;
    // The tessellated relief mesher leaves broken bevel strokes and non-manifold seams, so beside the CAD kernel it is never used for relief:
    // the stand-in shows the plain plates and case (clean, exact outlines) and the page says why the relief is missing.
    const d: Design = this.cadWasm && d0.family === 'coaster' ? { ...d0, relief: { ...d0.relief, kind: 'smooth', depth: 0 } } : d0;
    this.request({ d, q: 'quick', key, seq: ++this.meshSeq });
    clearTimeout(this.idle);
    this.idle = window.setTimeout(() => { if (this.shapeKey === key) this.request({ d, q: 'view', key, seq: ++this.meshSeq }); }, 350);
  }
  private take(m: BuiltMesh, job: { q: 'quick' | 'view' | 'cad'; key: string; seq: number }) {
    if (job.seq < this.lastApplied) return;                          // something newer is already shown
    this.lastApplied = job.seq; this.builtQ = job.q; this.viewKey = job.q === 'quick' ? '' : job.key;
    this.applyMesh(m);
    // coasters: the exact CAD model replaces the quick tessellation once the kernel has built it
    if (job.q === 'view' && this.autoCad && this.design && this.cadAvail() && this.cadSkip !== job.key && this.cancelledKey !== job.key) { const d = this.design, key = job.key; window.setTimeout(() => { if (this.shapeKey === key) this.request({ d, q: 'cad', key, seq: ++this.meshSeq }); }, 50); }
  }
  /** Lamp holder and bulb, see-through and never printed: shows that the chosen bulb really fits. */
  private ghost: THREE.Group | null = null;
  private ghostKey = '';
  private buildGhosts(d: Design) {
    const parts = ghosts(d), key = JSON.stringify(parts);
    if (key === this.ghostKey) return;
    this.ghostKey = key;
    if (this.ghost) { this.scene.remove(this.ghost); this.ghost.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } }); this.ghost = null; }
    if (!parts.length) return;
    this.ghost = new THREE.Group();
    for (const p of parts) {
      // lathe turns around Y: build it with the piece's z as Y, then stand it up on Z
      const pts = p.profile.map(([r, z]) => new THREE.Vector2(r, z));
      const geo = new THREE.LatheGeometry(pts, 48); geo.rotateX(Math.PI / 2);
      this.ghost.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: p.color, transparent: true, opacity: p.name === 'bulb' ? 0.55 : 0.8, side: THREE.DoubleSide, depthWrite: false })));
    }
    this.ghost.visible = this.showModel && !this.showToolpath;
    this.scene.add(this.ghost);
  }
  /** STL at export quality (in the background when possible). */
  exportStl(d: Design): Promise<ArrayBuffer> {
    if (!this.meshWorker) return Promise.resolve(meshToStl(buildMesh(d, 'export')));
    const w = this.meshWorker(), id = -1;
    return new Promise((ok, no) => { w.onmessage = (e) => { w.terminate(); if (e.data.ok) ok(e.data.stl); else no(new Error(e.data.error)); }; w.postMessage({ id, kind: 'stl', design: JSON.parse(JSON.stringify(d)) }); });
  }
  /** Model file (STEP, STL, 3MF, OBJ, PLY, AMF). The kernel worker that built the view is reused when it is idle (nothing restarts, solids are cached). */
  exportFile(d: Design, format: ModelFormat, base: string, scope: ExportScope = 'all', detail: ExportDetail = 'standard', strict = false): Promise<ExportFile> {
    if (strict && (!this.meshWorker || !this.cadAvail())) return Promise.reject(new Error('The CAD kernel is not available, so nothing was exported. Reload the page and try again.'));
    if (!this.meshWorker) return isCadFormat(format) ? Promise.resolve({ name: `${base}.step`, data: writeStep(cadSolids(d, scope), base), mime: 'model/step' }) : writeModel(exportSolids(d, scope), format, base, d.paint ? { palette: d.paint.palette } : undefined);
    const wantsKernel = this.cadAvail();
    const reuse = wantsKernel && !!this.cadWorker && this.cadState === 'ready' && !this.cadBusy;
    const w = reuse ? this.cadWorker! : this.meshWorker();
    if (reuse) this.cadBusy = true;
    return new Promise((ok, no) => {
      let over = false;
      const end = (err?: Error, file?: ExportFile) => {
        if (over) return; over = true; this.exportCancel = null; this.onProgress?.(null);
        if (reuse) this.cadBusy = false; else w.terminate();
        const bad = !err && file ? checkExportFile(format, file) : null;
        if (err) no(err); else if (bad) no(new Error(bad)); else if (format === 'stpz') void gzipStep(file!).then(ok, no); else ok(file!);
      };
      this.exportCancel = () => {
        if (over) return; over = true; this.exportCancel = null; this.onProgress?.(null); w.terminate();
        if (reuse) this.killCad();
        no(new Error('Export cancelled'));
      };
      w.onerror = (e) => end(new Error(e.message || 'Export failed'));
      const send = () => w.postMessage({ id: -1, kind: 'file', design: JSON.parse(JSON.stringify(d)), format, base, scope, detail, strict });
      w.onmessage = (e) => {
        const m = e.data;
        if (m?.kind === 'progress') { this.onProgress?.({ job: 'export', label: m.label, overall: m.overall }); return; }
        if (m?.kind === 'init') { if (!m.ok) { this.cadState = 'failed'; if (strict) { end(new Error('The CAD kernel did not start, so nothing was exported.')); return; } } send(); return; }   // (this worker is the export's own: it does not make the build worker ready)
        if (m?.ok && m.file) end(undefined, m.file); else end(new Error(m?.error ?? 'Export failed'));
      };
      this.onProgress?.({ job: 'export', label: 'Preparing the export', overall: 0 });
      if (!wantsKernel || reuse) { send(); return; }
      // a fresh worker: start the kernel in it first
      void (this.cadBytes ? Promise.resolve(this.cadBytes) : this.cadWasm!()).then((b) => {
        if (!b) { if (strict) end(new Error('The CAD kernel data is missing, so nothing was exported.')); else send(); return; }
        this.cadBytes = b; this.onProgress?.({ job: 'export', label: 'Starting the CAD kernel', overall: -1 });
        w.postMessage({ id: -6, kind: 'init', wasm: b.slice(0) });
      }).catch((e) => { if (strict) end(new Error(`The CAD kernel could not start (${(e as Error)?.message ?? e}), so nothing was exported.`)); else send(); });
    });
  }
  /** A job for the lamp-connector pair in its own kernel worker: preview meshes (no format) or a file. */
  fitRun(fit: unknown, opts: { layout?: string; format?: ModelFormat; base?: string }): Promise<{ parts?: { name: string; pos: Float32Array; normal: Float32Array; idx: Uint32Array }[]; file?: ExportFile }> {
    if (!this.meshWorker || !this.cadWasm) return Promise.reject(new Error('The CAD kernel is not available. Reload the page and try again.'));
    const w = this.meshWorker();
    return new Promise((ok, no) => {
      const end = (err?: Error, v?: { parts?: never; file?: ExportFile }) => { w.terminate(); if (err) no(err); else ok(v!); };
      w.onerror = (e) => end(new Error(e.message || 'The connector could not be built'));
      w.onmessage = (e) => {
        const m = e.data;
        if (m?.kind === 'progress') return;
        if (m?.kind === 'init') { if (!m.ok) { end(new Error('The CAD kernel did not start')); return; } w.postMessage({ id: -7, kind: 'fit', design: null, fit, layout: opts.layout, format: opts.format, base: opts.base }); return; }
        if (m?.ok) end(undefined, { parts: m.parts, file: m.file }); else end(new Error(m?.error ?? 'The connector could not be built'));
      };
      void (this.cadBytes ? Promise.resolve(this.cadBytes) : this.cadWasm!()).then((b) => {
        if (!b) { end(new Error('The CAD kernel data is missing')); return; }
        this.cadBytes = b; w.postMessage({ id: -6, kind: 'init', wasm: b.slice(0) });
      }).catch((er) => end(new Error(String((er as Error)?.message ?? er))));
    });
  }
  /** Stop what is running: an export, or the exact build (the previous model stays; `rebuild()` tries again). */
  cancelBuild() {
    if (this.exportCancel) { this.exportCancel(); return; }
    this.cancelledKey = this.shapeKey; this.actualOff();
    this.killCad();
    this.onProgress?.(null); this.onCadStatus?.('cancelled');
  }
  rebuild() {
    if (!this.design) return;
    this.cancelledKey = ''; const d = this.design, key = this.shapeKey;
    this.request({ d, q: this.cadFirst(d) ? 'cad' : 'view', key, seq: ++this.meshSeq });
  }
  /** The mesh as built, before any split along colour edges (the shown mesh, `built`, may be a refined copy of it). */
  private raw: BuiltMesh | null = null;
  private setGeometry(m: BuiltMesh) {
    this.built = m;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(m.position.length).fill(1), 3));
    geo.computeBoundingSphere();
    if (this.mesh) { this.mesh.geometry.dispose(); this.mesh.geometry = geo; }
    else {
      this.mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      this.scene.add(this.mesh);
    }
  }
  /** Overall dimensions: width, depth and height of the model's bounding box, drawn as dimension lines with labels. */
  showDims = false;
  private dims: THREE.Group | null = null;
  setShowDims(on: boolean) { this.showDims = on; this.updateDims(); this.draw(); }
  private updateDims() {
    if (this.dims) { this.scene.remove(this.dims); this.dims.traverse((o) => { const x = o as THREE.Mesh; x.geometry?.dispose(); const mt = x.material as THREE.SpriteMaterial | undefined; mt?.map?.dispose(); mt?.dispose(); }); this.dims = null; }
    if (!this.showDims || !this.mesh || !this.showModel) return;
    const b = new THREE.Box3().setFromObject(this.mesh); if (b.isEmpty()) return;
    const { min: lo, max: hi } = b, sz = b.getSize(new THREE.Vector3()), off = Math.max(3, sz.length() * 0.08), tick = off * 0.35, g = new THREE.Group();
    const P: number[] = [], seg = (a: number[], c: number[]) => P.push(...a, ...c);
    const label = (txt: string, at: number[]) => {
      const c = document.createElement('canvas'), x = c.getContext('2d')!, fs = 44; x.font = `600 ${fs}px system-ui, sans-serif`;
      c.width = Math.ceil(x.measureText(txt).width) + 24; c.height = fs + 16;
      x.font = `600 ${fs}px system-ui, sans-serif`; x.fillStyle = 'rgba(20,22,26,0.82)'; x.beginPath(); x.roundRect(0, 0, c.width, c.height, 10); x.fill();
      x.fillStyle = '#fff'; x.textBaseline = 'middle'; x.fillText(txt, 12, c.height / 2 + 2);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
      const hgt = off * 0.55; sp.scale.set((hgt * c.width) / c.height, hgt, 1); sp.position.set(at[0], at[1], at[2]); sp.renderOrder = 11; sp.raycast = () => {}; g.add(sp);
    };
    const mm = (v: number) => `${v.toFixed(1)} mm`, fy = lo.y - off, rx = hi.x + off;
    // width along the front edge, depth along the right side, height up the front-right corner
    seg([lo.x, lo.y, lo.z], [lo.x, fy - tick, lo.z]); seg([hi.x, lo.y, lo.z], [hi.x, fy - tick, lo.z]); seg([lo.x, fy, lo.z], [hi.x, fy, lo.z]);
    seg([hi.x, lo.y, lo.z], [rx + tick, lo.y, lo.z]); seg([hi.x, hi.y, lo.z], [rx + tick, hi.y, lo.z]); seg([rx, lo.y, lo.z], [rx, hi.y, lo.z]);
    seg([hi.x, fy, hi.z], [rx + tick, fy, hi.z]); seg([rx, fy, lo.z], [rx, fy, hi.z]); seg([rx - tick, fy, lo.z], [rx + tick, fy, lo.z]);
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    const ln = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xff4d0a, depthTest: false })); ln.renderOrder = 10; ln.raycast = () => {}; g.add(ln);
    label(mm(sz.x), [(lo.x + hi.x) / 2, fy - off * 0.5, lo.z]); label(mm(sz.y), [rx + off * 0.6, (lo.y + hi.y) / 2, lo.z]); label(mm(sz.z), [rx + off * 0.6, fy, (lo.z + hi.z) / 2]);
    this.dims = g; this.scene.add(g);
  }
  private applyMesh(m: BuiltMesh) {
    this.raw = m;
    this.setGeometry(m);
    // true B-rep edges of the CAD model, drawn as lines over the shaded faces
    if (this.edgeLines) { this.scene.remove(this.edgeLines); this.edgeLines.geometry.dispose(); this.edgeLines = null; }
    if (m.edges && m.edges.length) {
      const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.BufferAttribute(m.edges, 3));
      this.edgeLines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x4a4f58, transparent: true, opacity: 0.55 }));
      this.edgeLines.visible = this.showModel; this.scene.add(this.edgeLines);
    }
    this.mesh!.visible = this.showModel; this.meshFamily = this.design ? `${this.design.family}|${this.design.part ?? ''}` : '';
    this.paintMesh();
    this.updateDims();
    this.draw();
  }
  /** Every triangle takes the colour of its palette slot (Layers: Solo greys the rest, a hidden colour shows as the body). */
  private colourSlots(slots: Uint8Array) {
    const col = this.mesh!.geometry.getAttribute('color') as THREE.BufferAttribute, c = col.array as Float32Array;
    const lv = this.layerView, pal = this.design!.paint!.palette;
    const pc = pal.map((h, i) => new THREE.Color(lv && lv.solo && lv.solo !== i + 1 ? '#8a8a8a' : lv?.hidden.includes(i + 1) ? pal[0] : h));
    for (let t = 0; t < slots.length; t++) { const col3 = pc[slots[t] - 1] ?? pc[0]; for (let v = 0; v < 3; v++) { const o = (t * 3 + v) * 3; c[o] = col3.r; c[o + 1] = col3.g; c[o + 2] = col3.b; } }
    col.needsUpdate = true;
  }
  /** Colour the mesh: base colour, mixed with rule colours where a rule applies. */
  private layerView: { solo: number; hidden: number[] } | null = null;
  /** View only: Solo greys every colour but one; hidden colours show as the body colour. */
  setLayerView(v: { solo: number; hidden: number[] } | null) { this.layerView = v; this.paintMesh(); this.draw(); }
  setHighlight(fn: ((z: number, a: number, r: number) => [number, number, number] | null) | null) { this.highlight = fn; this.paintMesh(); this.draw(); }
  private paintMesh() {
    if (!this.mesh || !this.design || !this.built) return;
    const fn = this.highlight, raw = this.raw;
    // Modeller: split the shown mesh along its colour edges too, so the screen matches the export (a huge mesh is shown as built)
    if (!fn && raw && this.design.paint && paintActive(this.design) && raw.position.length / 9 < 600_000) {
      const r = refinePaint(this.design, { soup: raw.position, normal: raw.normal, ranges: raw.ranges ?? [{ part: isStandPart(this.design) ? 'stand' : 'piece', from: 0, to: raw.position.length / 9, ox: 0, oy: 0 }], faceIds: raw.faceIds }, { minEdge: 0.5, rounds: 3, maxTriangles: 1_500_000 });
      if (r.soup !== this.built.position) { this.setGeometry(r.soup === raw.position ? raw : { ...raw, position: r.soup, normal: r.normal!, ranges: raw.ranges ? r.ranges : undefined, faceIds: r.faceIds, triangles: r.soup.length / 9 }); this.mesh.visible = this.showModel; }
      this.colourSlots(r.slots); return;
    }
    if (raw && this.built !== raw) { this.setGeometry(raw); this.mesh.visible = this.showModel; }
    const m = this.built, col = this.mesh.geometry.getAttribute('color') as THREE.BufferAttribute, c = col.array as Float32Array;
    const base = this.baseColor, H = this.design.height;
    const slots = !fn ? meshSlots(this.design, m) : null;
    if (slots) { this.colourSlots(slots); return; }
    if (!fn) { for (let k = 0; k < c.length; k += 3) { c[k] = base.r; c[k + 1] = base.g; c[k + 2] = base.b; } col.needsUpdate = true; return; }
    // colour per grid point, then spread to the triangles that use it
    const W = m.outer.cols + 1, G = (m.outer.rows + 1) * W, G2 = (m.inner.rows + 1) * W;
    const grid = new Float32Array((G + G2 + 2) * 3);
    const paint = (k: number, rows: number, i: number, j: number, r: number) => {
      const hc = fn((i / rows) * H, j / m.outer.cols, r);
      grid[k * 3] = hc ? hc[0] : base.r; grid[k * 3 + 1] = hc ? hc[1] : base.g; grid[k * 3 + 2] = hc ? hc[2] : base.b;
    };
    const R0 = this.design.maxDiameter / 2;
    for (let i = 0; i <= m.outer.rows; i++) for (let j = 0; j < W; j++) { const k = i * W + j; paint(k, m.outer.rows, i, j, Math.hypot(m.outer.pos[k * 3], m.outer.pos[k * 3 + 1])); }
    for (let i = 0; i <= m.inner.rows; i++) for (let j = 0; j < W; j++) paint(G + i * W + j, m.inner.rows, i, j, R0);
    for (const k of [G + G2, G + G2 + 1]) { grid[k * 3] = base.r; grid[k * 3 + 1] = base.g; grid[k * 3 + 2] = base.b; }
    for (let v = 0; v < m.src.length; v++) { const k = m.src[v] * 3; c[v * 3] = grid[k]; c[v * 3 + 1] = grid[k + 1]; c[v * 3 + 2] = grid[k + 2]; }
    col.needsUpdate = true;
  }

  // ───────── brush painting (Modeller): pick on the real mesh, recolour the triangles under the brush at once
  private bvhFor: THREE.BufferGeometry | null = null;
  private triGrid: Map<number, number[]> | null = null; private triGridFor: BuiltMesh | null = null;
  /** What is under the pointer on the model: point and surface normal in design coordinates, and the part (coaster plate, case…). */
  pickSurface(clientX: number, clientY: number): { p: [number, number, number]; n: [number, number, number]; part: string; ox: number; oy: number; tri: number } | null {
    const mesh = this.mesh, m = this.built;
    if (!mesh || !m || !this.showModel) return null;
    if (this.bvhFor !== mesh.geometry) { (mesh.geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = new MeshBVH(mesh.geometry, { indirect: true }); mesh.raycast = acceleratedRaycast; this.bvhFor = mesh.geometry; }
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, this.camera);
    this.updateSection();
    const hit = rc.intersectObject(mesh, false).find((h) => this.section <= 0 || this.sectionPlane.distanceToPoint(h.point) >= 0);   // a cut-away surface cannot be painted
    if (!hit || hit.faceIndex == null) return null;
    const t = hit.faceIndex, P = m.position, k = t * 9;
    const ux = P[k + 3] - P[k], uy = P[k + 4] - P[k + 1], uz = P[k + 5] - P[k + 2], wx = P[k + 6] - P[k], wy = P[k + 7] - P[k + 1], wz = P[k + 8] - P[k + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const r = (m.ranges ?? []).find((q) => t >= q.from && t < q.to);
    const ox = r?.ox ?? 0, oy = r?.oy ?? 0;
    return { p: [hit.point.x - ox, hit.point.y - oy, hit.point.z], n: [nx, ny, nz], part: r?.part ?? (this.design && isStandPart(this.design) ? 'stand' : 'piece'), ox, oy, tri: t };
  }
  /** Id of the B-rep face a triangle of the exact (CAD) model belongs to, or null while only the quick preview is showing. */
  /** The exact model's face under a point (part-local x,y + offset, z) facing the given way: the nearest triangle whose normal agrees. Null until the exact model is showing. */
  faceIdNear(p: [number, number, number], n: [number, number, number], ox = 0, oy = 0): number | null {
    const m = this.built, P = m?.position, F = m?.faceIds; if (!P || !F) return null;
    let best = -1, bd = Infinity; const x0 = p[0] + ox, y0 = p[1] + oy;
    for (let t = 0; t < F.length; t++) {
      const k = t * 9, ux = P[k + 3] - P[k], uy = P[k + 4] - P[k + 1], uz = P[k + 5] - P[k + 2], wx = P[k + 6] - P[k], wy = P[k + 7] - P[k + 1], wz = P[k + 8] - P[k + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
      if ((nx * n[0] + ny * n[1] + nz * n[2]) / l < 0.5) continue;
      const dx = (P[k] + P[k + 3] + P[k + 6]) / 3 - x0, dy = (P[k + 1] + P[k + 4] + P[k + 7]) / 3 - y0, dz = (P[k + 2] + P[k + 5] + P[k + 8]) / 3 - p[2], d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = t; }
    }
    return best < 0 ? null : F[best];
  }
  faceIdOf(tri: number): number | null { return this.built?.faceIds?.[tri] ?? null; }
  /** Show a brush dab straight away: the triangles within r mm of the point that face the same way take the colour. */
  dab(hit: { p: [number, number, number]; n: [number, number, number]; ox: number; oy: number; tri?: number }, r: number, colour: string, sphere = false, dir?: 'col' | 'ring') {
    const m = this.built, mesh = this.mesh; if (!m || !mesh) return;
    const P = m.position, C = 2, key = (x: number, y: number, z: number) => ((Math.floor(x / C) + 512) * 1024 + (Math.floor(y / C) + 512)) * 1024 + (Math.floor(z / C) + 512);
    if (this.triGridFor !== m || !this.triGrid) {
      const g = new Map<number, number[]>();
      for (let t = 0; t < P.length / 9; t++) { const k = t * 9, kk = key((P[k] + P[k + 3] + P[k + 6]) / 3, (P[k + 1] + P[k + 4] + P[k + 7]) / 3, (P[k + 2] + P[k + 5] + P[k + 8]) / 3); const b = g.get(kk); if (b) b.push(t); else g.set(kk, [t]); }
      this.triGrid = g; this.triGridFor = m;
    }
    const grid = this.triGrid!;
    const col = new THREE.Color(colour), attr = mesh.geometry.getAttribute('color') as THREE.BufferAttribute, c = attr.array as Float32Array;
    const wx0 = hit.p[0] + hit.ox, wy0 = hit.p[1] + hit.oy, wz0 = hit.p[2], reach = Math.ceil(r / C), rr = r * r;
    if (dir) {   // vertical stripe / horizontal band: scan every triangle (cheap at preview resolution)
      for (let t = 0; t < P.length / 9; t++) {
        const k = t * 9, cx = (P[k] + P[k + 3] + P[k + 6]) / 3, cy = (P[k + 1] + P[k + 4] + P[k + 7]) / 3, cz = (P[k + 2] + P[k + 5] + P[k + 8]) / 3;
        const ux = P[k + 3] - P[k], uy = P[k + 4] - P[k + 1], uz = P[k + 5] - P[k + 2], wx = P[k + 6] - P[k], wy = P[k + 7] - P[k + 1], wz = P[k + 8] - P[k + 2];
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
        if (dir === 'col') { if (arcDist(cx - hit.ox, cy - hit.oy, hit.p[0], hit.p[1]) > r || (nx * hit.n[0] + ny * hit.n[1] + nz * hit.n[2]) / l < 0.3) continue; }
        else if (!ringHit(hit.p[0], hit.p[1], hit.p[2], hit.n[0], hit.n[1], hit.n[2], cx - hit.ox, cy - hit.oy, cz, nx / l, ny / l, nz / l, r)) continue;
        for (let v = 0; v < 3; v++) { const o = (t * 3 + v) * 3; c[o] = col.r; c[o + 1] = col.g; c[o + 2] = col.b; }
      }
      attr.needsUpdate = true; this.draw(); return;
    }
    for (let ix = Math.floor(wx0 / C) - reach; ix <= Math.floor(wx0 / C) + reach; ix++) for (let iy = Math.floor(wy0 / C) - reach; iy <= Math.floor(wy0 / C) + reach; iy++) for (let iz = Math.floor(wz0 / C) - reach; iz <= Math.floor(wz0 / C) + reach; iz++) {
      const list: number[] | undefined = grid.get(((ix + 512) * 1024 + (iy + 512)) * 1024 + (iz + 512)); if (!list) continue;
      for (const t of list) {
        const k = t * 9, cx = (P[k] + P[k + 3] + P[k + 6]) / 3 - wx0, cy = (P[k + 1] + P[k + 4] + P[k + 7]) / 3 - wy0, cz = (P[k + 2] + P[k + 5] + P[k + 8]) / 3 - wz0;
        if (cx * cx + cy * cy + cz * cz > rr) continue;
        const ux = P[k + 3] - P[k], uy = P[k + 4] - P[k + 1], uz = P[k + 5] - P[k + 2], wx = P[k + 6] - P[k], wy = P[k + 7] - P[k + 1], wz = P[k + 8] - P[k + 2];
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
        if ((nx * hit.n[0] + ny * hit.n[1] + nz * hit.n[2]) / l < (sphere ? -0.2 : 0.3)) continue;   // same rule as the stored stroke (paint.ts)
        for (let v = 0; v < 3; v++) { const o = (t * 3 + v) * 3; c[o] = col.r; c[o + 1] = col.g; c[o + 2] = col.b; }
      }
    }
    if (hit.tri !== undefined) for (let v = 0; v < 3; v++) { const o = (hit.tri * 3 + v) * 3; c[o] = col.r; c[o + 1] = col.g; c[o + 2] = col.b; }   // the triangle under the pointer always takes the colour, however small the dab
    attr.needsUpdate = true; this.draw();
  }

  /** Standard view: front-left three-quarter view from a little above, whole piece in frame. */
  private fitDist() { const h = this.height, r = this.gridSize / 2, t = Math.tan((this.camera.fov * Math.PI) / 360), byHeight = Math.max(h * 1.15, r * 2.3) / t * 0.62, byWidth = (r * 2.3) / (t * Math.min(1, this.camera.aspect)) * 0.62; return Math.max(byHeight, byWidth); }
  centerX = 0;
  private lastFamily = '';
  private edgeLines: THREE.LineSegments | null = null;
  private touched = false;
  fit() { this.controls.set(new THREE.Vector3(this.centerX, 0, this.height * 0.5), this.centerX ? this.gridSize * 1.5 : this.fitDist(), -60, this.centerX ? 40 : 25); }
  home() { this.controls.target.set(this.centerX, 0, this.height * 0.5); this.controls.dist = this.centerX ? this.gridSize * 1.5 : this.fitDist(); this.controls.look(-60, 25); }

  // ───────── picking (analytic ray march against the surface of revolution: fast, no BVH)
  private ray(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, this.camera); return rc.ray;
  }
  pick(clientX: number, clientY: number): Hit | null {
    if (!this.surf || !this.design) return null;
    const ray = this.ray(clientX, clientY), H = this.design.height, surf = this.surf;
    const o = ray.origin, d = ray.direction;
    const R = this.design.maxDiameter * 0.75 + 20;
    // bounding cylinder interval
    const A = d.x * d.x + d.y * d.y, B = 2 * (o.x * d.x + o.y * d.y), C = o.x * o.x + o.y * o.y - R * R;
    const disc = B * B - 4 * A * C; if (A < 1e-9 || disc < 0) return null;
    const t0 = Math.max(0, (-B - Math.sqrt(disc)) / (2 * A)), t1 = (-B + Math.sqrt(disc)) / (2 * A);
    const f = (t: number) => { const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t; if (z < 0 || z > H) return 1; return Math.hypot(x, y) - surf(z, Math.atan2(y, x)); };
    const steps = 500, dt = (t1 - t0) / steps;
    let prevT = t0, prevF = f(t0);
    for (let i = 1; i <= steps; i++) {
      const t = t0 + i * dt, v = f(t);
      if (prevF > 0 && v <= 0) {
        let lo = prevT, hi = t;
        for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (f(m) > 0) lo = m; else hi = m; }
        const x = o.x + d.x * hi, y = o.y + d.y * hi, z = o.z + d.z * hi;
        return { z, a: ((Math.atan2(y, x) / TAU) + 1) % 1, r: Math.hypot(x, y) };
      }
      prevT = t; prevF = v;
    }
    return null;
  }
  /** Front-facing mesh vertices whose screen position passes `inside` → selected cells per mesh row. */
  selectScreen(inside: (sx: number, sy: number) => boolean) {
    const mm = this.built;
    if (!mm || !this.design) return [];
    const pos = mm.outer.pos, rows = mm.outer.rows, cols = mm.outer.cols, W = cols + 1;
    const rect = this.canvas.getBoundingClientRect();
    const v = new THREE.Vector3(), cam = this.camera.position;
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    // a coarser sampling of the outer face is plenty for picking regions
    const si = Math.max(1, Math.ceil(rows / 400)), sj = Math.max(1, Math.ceil(cols / 480)), nc = Math.ceil(cols / sj);
    const H = this.design.height, dz = (H / rows) * si / 2;
    const out: { z: number; dz: number; cells: boolean[] }[] = [];
    for (let i = 0; i <= rows; i += si) {
      const cells = new Array<boolean>(nc).fill(false); let any = false;
      for (let jj = 0; jj < nc; jj++) {
        const o = (i * W + jj * sj) * 3, px = pos[o], py = pos[o + 1], pz = pos[o + 2];
        if (px * (cam.x - px) + py * (cam.y - py) <= 0) continue;     // facing away (outward ≈ radial)
        v.set(px, py, pz).applyMatrix4(m);
        if (v.z > 1) continue;
        const sx = rect.left + (v.x * 0.5 + 0.5) * rect.width, sy = rect.top + (-v.y * 0.5 + 0.5) * rect.height;
        if (inside(sx, sy)) { cells[jj] = true; any = true; }
      }
      if (any) out.push({ z: (i / rows) * H, dz, cells });
    }
    return out;
  }

  // ───────── toolpath / print preview
  setToolpath(res: GenResult | null, bed: [number, number], sim: PrintSim | null = null) {
    this.result = res; this.sim = sim; this.bed = bed;
    this.ruledMask = null;
    this.rebuildPath();
  }
  setStyle(style: PathStyle) { this.style = style; this.rebuildPath(); }
  recolour() { this.rebuildPath(); }
  private clearPath() {
    if (this.lines) { this.lines.geometry.dispose(); (this.lines.material as THREE.Material).dispose(); this.scene.remove(this.lines); this.lines = null; }
    if (this.beads) { this.beads.geometry.dispose(); (this.beads.material as THREE.Material).dispose(); this.scene.remove(this.beads); this.beads = null; }
  }
  private segColor(i: number, c: THREE.Color, ranges: { sp: number; z: number }) {
    const r = this.result!, s = r.segs[i], sim = this.sim;
    switch (this.colorBy) {
      case 'feature': c.set(this.pathColors[s.kind === 'travel' ? 'inner' : s.kind]); return;
      case 'rules': if (s.rule >= 0 && this.ruleColors[s.rule]) c.set(this.ruleColors[s.rule]); else if (s.kind === 'motion') c.set(this.pathColors.motion); else { c.set(this.pathColors[s.kind === 'travel' ? 'inner' : s.kind]); c.lerp(new THREE.Color('#d4d7dc'), 0.7); } return;
      case 'speed': ramp((sim ? sim.speed[i] : s.speed) / ranges.sp, c); return;
      case 'height': ramp(s.z / ranges.z, c); return;
      case 'width': case 'flow': {
        const q = sim ? sim.ratio[i] : s.flow;
        if (this.colorBy === 'width' && sim) { const w = sim.width[i] / (s.w || 0.5); div(w, c); } else div(q, c);
        return;
      }
      case 'sag': { const d = sim ? sim.droop[i] / Math.max(0.05, s.h) : 0; d <= 0.02 ? c.set('#c9ccd2') : ramp(Math.min(1, 0.25 + d), c); return; }
      case 'defects': {
        const f = sim ? sim.defects[i] : 0;
        c.set(f & DEFECT.starve ? '#7a3cff' : f & DEFECT.blob ? '#e5383b' : f & DEFECT.thin ? '#2f80ed' : f & DEFECT.sag ? '#f2a31b' : '#cfd3d9');
        return;
      }
    }
  }
  private rebuildPath() {
    this.clearPath();
    const res = this.result;
    if (!res) { this.draw(); return; }
    const cx = this.bed[0] / 2, cy = this.bed[1] / 2, sim = this.sim;
    let maxSp = 1, maxZ = 1;
    for (let i = 0; i < res.segs.length; i++) { const s = res.segs[i]; if (s.kind !== 'travel') { maxSp = Math.max(maxSp, sim ? sim.speed[i] : s.speed); maxZ = Math.max(maxZ, s.z); } }
    const ranges = { sp: maxSp, z: maxZ };
    const c = new THREE.Color();
    // Note: the toolpath is in print space; flip it back so it lines up with the model
    const H = this.height, fz = (z: number) => (this.flip ? H - z : z);
    if (this.style === 'lines' || !sim) {
      const n = res.segs.length, pos = new Float32Array(n * 6), col = new Float32Array(n * 6);
      res.segs.forEach((s, i) => {
        if (s.kind === 'travel' || !this.kindVisible(s.kind)) pos.set([s.x - cx, s.y - cy, fz(s.z), s.x - cx, s.y - cy, fz(s.z)], i * 6);
        else { const dr = sim ? sim.droop[i] : 0; pos.set([s.x0 - cx, s.y0 - cy, fz(s.z0 - dr), s.x - cx, s.y - cy, fz(s.z - dr)], i * 6); }
        this.segColor(i, c, ranges);
        col.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6);
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      this.lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true }));
      this.lines.visible = this.showToolpath;
      this.scene.add(this.lines);
    } else {
      // instanced beads, extrusions only
      let m = 0; for (const s of res.segs) if (s.kind !== 'travel') m++;
      const A = new Float32Array(m * 3), B = new Float32Array(m * 3), WH = new Float32Array(m * 2), COL = new Float32Array(m * 3);
      const index = new Int32Array(m), lstart = new Int32Array(res.layers + 1);
      let k = 0, layer = 0;
      for (let i = 0; i < res.segs.length; i++) {
        while (layer < res.layers && res.layerStart[layer] <= i) lstart[layer++] = k;
        const s = res.segs[i]; if (s.kind === 'travel') continue;
        if (!this.kindVisible(s.kind)) { WH[k * 2] = 0; WH[k * 2 + 1] = 0; index[k++] = i; continue; }
        const dr = sim.droop[i];
        A.set([s.x0 - cx, s.y0 - cy, fz(s.z0 - dr)], k * 3); B.set([s.x - cx, s.y - cy, fz(s.z - dr)], k * 3);
        WH[k * 2] = sim.width[i]; WH[k * 2 + 1] = sim.height[i] * (this.flip ? -1 : 1);
        this.segColor(i, c, ranges); COL.set([c.r, c.g, c.b], k * 3);
        index[k++] = i;
      }
      while (layer <= res.layers) lstart[layer++] = k;
      this.beadIndex = index; this.beadLayerStart = lstart;
      const geo = this.style === 'tubes' ? tubeGeo() : ribbonGeo();
      geo.setAttribute('iA', new THREE.InstancedBufferAttribute(A, 3)); geo.setAttribute('iB', new THREE.InstancedBufferAttribute(B, 3));
      geo.setAttribute('iWH', new THREE.InstancedBufferAttribute(WH, 2)); geo.setAttribute('iCol', new THREE.InstancedBufferAttribute(COL, 3));
      geo.instanceCount = m;
      const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { minIdx: { value: 0 } }, side: THREE.DoubleSide });
      this.beads = new THREE.Mesh(geo, mat);
      this.beads.frustumCulled = false;
      this.beads.visible = this.showToolpath;
      this.scene.add(this.beads);
    }
    this.applyLayer();
  }
  applyLayer() {
    const r = this.result;
    if (!r) { this.draw(); return; }
    const top = Math.min(this.maxLayer, r.layers - 1);
    if (this.lines) { const end = top >= r.layers - 1 ? r.segs.length : r.layerStart[top + 1]; this.lines.geometry.setDrawRange(0, end * 2); }
    if (this.beads) {
      const geo = this.beads.geometry as THREE.InstancedBufferGeometry;
      geo.instanceCount = this.beadLayerStart[top + 1] ?? this.beadIndex.length;
      const lo = this.style === 'tubes' ? Math.max(0, top - this.tubeWindow + 1) : 0;
      (this.beads.material as THREE.ShaderMaterial).uniforms.minIdx.value = this.beadLayerStart[lo] ?? 0;
    }
    this.draw();
  }
  setKindsVisible(v: Partial<StudioView['visible']>) { Object.assign(this.visible, v); this.rebuildPath(); }

  /** Visible extrusion segments within the layer cut, projected to the screen. */
  private projected(): { i: number; sx: number; sy: number; depth: number }[] {
    const r = this.result; if (!r || !this.showToolpath) return [];
    const rect = this.canvas.getBoundingClientRect();
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const v = new THREE.Vector3(), cx = this.bed[0] / 2, cy = this.bed[1] / 2, H = this.height;
    const top = Math.min(this.maxLayer, r.layers - 1), end = top >= r.layers - 1 ? r.segs.length : r.layerStart[top + 1];
    const out: { i: number; sx: number; sy: number; depth: number }[] = [];
    for (let i = 0; i < end; i++) {
      const s = r.segs[i]; if (s.kind === 'travel' || !this.kindVisible(s.kind)) continue;
      const z = (s.z + s.z0) / 2;
      v.set((s.x + s.x0) / 2 - cx, (s.y + s.y0) / 2 - cy, this.flip ? H - z : z).applyMatrix4(m);
      if (v.z > 1 || v.z < -1) continue;
      out.push({ i, sx: rect.left + (v.x * 0.5 + 0.5) * rect.width, sy: rect.top + (-v.y * 0.5 + 0.5) * rect.height, depth: v.z });
    }
    return out;
  }
  /** Nearest printed line under the pointer (front-most among close ones). */
  pickSeg(clientX: number, clientY: number, radius = 9): number {
    const pts = this.projected(); let best = -1, bd = Infinity;
    for (const p of pts) { const d = Math.hypot(p.sx - clientX, p.sy - clientY); if (d > radius) continue; const score = p.depth * 1000 + d * 0.02; if (score < bd) { bd = score; best = p.i; } }
    return best;
  }
  /** Printed lines whose middle is inside a screen region (front and back: like NexSpiro, hidden kinds are skipped). */
  selectSegs(inside: (sx: number, sy: number) => boolean): number[] { return this.projected().filter((p) => inside(p.sx, p.sy)).map((p) => p.i); }
  get toolpath() { return this.result; }
  get pathOn() { return !!this.result && this.showToolpath; }

  setVisibility(model: boolean, toolpath: boolean) {
    this.showModel = model; this.showToolpath = toolpath;
    if (this.mesh) { this.mesh.visible = model; const mt = this.mesh.material as THREE.MeshLambertMaterial; mt.transparent = model && toolpath; mt.opacity = model && toolpath ? 0.22 : 1; mt.depthWrite = !(model && toolpath); mt.needsUpdate = true; }
    if (this.ghost) this.ghost.visible = model && !toolpath;
    if (this.lines) this.lines.visible = toolpath;
    if (this.beads) this.beads.visible = toolpath;
    this.updateDims();
    this.draw();
  }
  snapshot(): string { this.renderer.render(this.scene, this.camera); return this.renderer.domElement.toDataURL('image/png'); }
}

function ramp(t: number, c: THREE.Color) {
  t = Math.min(1, Math.max(0, t));
  const stops = [[60, 110, 230], [40, 190, 190], [240, 210, 80], [250, 120, 50]];
  const x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  c.setRGB(...(stops[i].map((v, j) => (v + (stops[i + 1][j] - v) * f) / 255) as [number, number, number]));
}
/** Diverging: blue (less material) · grey (as planned) · red (more). */
function div(q: number, c: THREE.Color) {
  const t = Math.max(-1, Math.min(1, (q - 1) / 0.4));
  const g = [0.8, 0.81, 0.84];
  const to = t < 0 ? [0.18, 0.5, 0.93] : [0.9, 0.22, 0.23];
  const k = Math.abs(t);
  c.setRGB(g[0] + (to[0] - g[0]) * k, g[1] + (to[1] - g[1]) * k, g[2] + (to[2] - g[2]) * k);
}

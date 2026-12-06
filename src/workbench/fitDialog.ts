// The connector test piece: a plug and socket pair for the lamp joint (collar, bayonet, thread, press-fit), previewed assembled or exploded
// and exported as STEP or mesh. Sized by the same parameters that build the exact B-rep (src/cad/fitCad.ts).
import * as THREE from 'three';
import { FIT_DEFAULT, FIT_RANGE, type FitParams, type FitType } from '../cad/fitCad';
import type { StudioView } from './viewport';
import { isCadFormat, type ExportFile, type ModelFormat } from '../io/modelexport';

const TYPES: [FitType, string, string][] = [
  ['collar', 'Collar', 'A plain plug in a bore. The clearance is the gap all round.'],
  ['bayonet', 'Bayonet', 'Pins on the plug enter slots in the socket and lock after a turn.'],
  ['thread', 'Thread', 'A one-start screw thread: the pitch is the travel per turn.'],
  ['press', 'Press-fit', 'The bore is 0.1 mm tighter than the plug; the plug tip has a lead-in.'],
];
type Part = { name: string; pos: Float32Array; normal: Float32Array; idx: Uint32Array };
const el = (tag: string, cls = '', ...kids: (Node | string)[]) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };

export function openFitDialog(host: HTMLElement, view: StudioView, save: (name: string, data: Uint8Array) => void, theme: () => boolean) {
  const P: FitParams = { ...FIT_DEFAULT };
  let layout: 'assembled' | 'exploded' = 'assembled', fmt: ModelFormat = 'step', run = 0;
  const modal = el('div', 'mxs-modal'), dlg = el('div', 'mxs-dlg mxs-fitdlg'), body = el('div', 'mxs-fit-body'), side = el('div', 'mxs-fit-side');
  modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Connector test piece');
  const canvas = el('canvas', 'mxs-fit-canvas') as HTMLCanvasElement; canvas.width = 420; canvas.height = 320;
  const status = el('p', 'mxs-muted mxs-dlg-w');
  const close = () => { run++; ren.dispose(); modal.remove(); };
  const closeB = el('button', 'mxs-ib mxs-dlg-x', '✕'); closeB.setAttribute('aria-label', 'Close'); closeB.onclick = close;
  modal.onmousedown = (e) => { if (e.target === modal) close(); };

  // ── preview ──
  const ren = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(35, canvas.width / canvas.height, 1, 2000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777788, 1.1)); const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(120, -160, 220); scene.add(sun);
  let group = new THREE.Group(), yaw = 0.7, pitch = 0.5, dist = 260; scene.add(group);
  const draw = () => { cam.position.set(dist * Math.cos(pitch) * Math.cos(yaw), dist * Math.cos(pitch) * Math.sin(yaw), dist * Math.sin(pitch)); cam.up.set(0, 0, 1); cam.lookAt(0, 0, 0); ren.setClearColor(0, 0); ren.render(scene, cam); };
  let drag: [number, number] | null = null;
  canvas.onpointerdown = (e) => { drag = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); };
  canvas.onpointermove = (e) => { if (!drag) return; yaw -= (e.clientX - drag[0]) * 0.01; pitch = Math.max(-1.4, Math.min(1.4, pitch + (e.clientY - drag[1]) * 0.01)); drag = [e.clientX, e.clientY]; draw(); };
  canvas.onpointerup = () => { drag = null; };
  canvas.onwheel = (e) => { e.preventDefault(); dist = Math.max(60, Math.min(900, dist * (1 + Math.sign(e.deltaY) * 0.1))); draw(); };
  const show = (parts: Part[]) => {
    scene.remove(group); group.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); }); group = new THREE.Group();
    const box = new THREE.Box3(), cols = [theme() ? 0xb9c3d6 : 0x8fa0bf, 0xe0a458];
    parts.forEach((p, i) => {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(p.normal, 3)); g.setIndex(new THREE.BufferAttribute(p.idx, 1));
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: cols[i % 2], roughness: 0.6, metalness: 0.05 })); group.add(m); g.computeBoundingBox(); box.union(g.boundingBox!);
    });
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
    group.position.sub(c); dist = Math.max(sz.x, sz.y, sz.z) * 2.4; scene.add(group); draw();
  };
  const rebuild = () => {
    const my = ++run; status.textContent = 'Building…';
    view.fitRun(P, { layout }).then((r) => { if (my !== run) return; show(r.parts as Part[]); status.textContent = ''; }, (e) => { if (my === run) status.textContent = `Could not build this connector: ${(e as Error).message}`; });
  };
  let t = 0; const later = () => { clearTimeout(t); t = window.setTimeout(rebuild, 250); };

  // ── controls ──
  const row = (label: string, ctl: HTMLElement, hint?: string) => { const r = el('div', 'mxs-row', el('label', '', label), ctl); if (hint) r.title = hint; return r; };
  const chips = (items: [string, string][], get: () => string, set: (v: string) => void, hints?: string[]) => {
    const w = el('div', 'mxs-chips mxs-chips-2'); items.forEach(([id, label], i) => { const b = el('button', `mxs-chip${get() === id ? ' on' : ''}`, el('span', '', label)); if (hints?.[i]) b.title = hints[i]; b.onclick = () => { set(id); fill(); }; w.append(b); }); return w;
  };
  const num = (key: keyof typeof FIT_RANGE, unit: string, step: number) => {
    const [a, b] = FIT_RANGE[key], inp = el('input') as HTMLInputElement; inp.type = 'number'; inp.min = String(a); inp.max = String(b); inp.step = String(step); inp.value = String(P[key]);
    inp.oninput = () => { const v = parseFloat(inp.value); if (!isFinite(v)) return; (P as unknown as Record<string, number>)[key] = Math.min(b, Math.max(a, v)); later(); };
    inp.onchange = () => { inp.value = String(P[key]); };
    return el('span', 'mxs-numwrap', inp, ` ${unit}`);
  };
  function fill() {
    side.innerHTML = '';
    side.append(
      row('Fit', chips(TYPES.map(([id, n]) => [id, n]), () => P.type, (v) => { P.type = v as FitType; later(); }, TYPES.map((x) => x[2]))),
      el('p', 'mxs-hint', TYPES.find((x) => x[0] === P.type)![2]),
      row('Fit Ø', num('dia', 'mm', 1), 'Plug diameter. 40–120.'),
      row('Fit height', num('height', 'mm', 1), 'Plug length and socket depth. 8–30.'),
      row('Clearance', num('clearance', 'mm', 0.05), 'The radial gap between plug and bore. 0.1–0.8; the printer decides. Press-fit ignores it.'),
      ...(P.type === 'bayonet' ? [row('Pins', num('pins', '', 1)), row('Pin projection', num('projection', 'mm', 0.5)), row('Locking turn', num('turn', '°', 1))] : []),
      ...(P.type === 'thread' ? [row('Thread pitch', num('pitch', 'mm', 0.5))] : []),
      row('View', chips([['assembled', 'Assembled'], ['exploded', 'Exploded']], () => layout, (v) => { layout = v as typeof layout; rebuild(); })),
      row('File', chips([['step', 'STEP'], ['stl', 'STL'], ['3mf', '3MF']], () => fmt, (v) => { fmt = v as ModelFormat; })),
    );
  }
  const dl = el('button', 'mxs-btn mxs-primary', 'Download') as HTMLButtonElement;
  dl.onclick = () => {
    dl.disabled = true; status.textContent = 'Preparing the file…';
    view.fitRun(P, { format: fmt, base: `connector-${P.type}` }).then((r) => { const f = r.file as ExportFile; save(f.name, f.data); status.textContent = isCadFormat(fmt) ? 'Saved: socket and plug as exact CAD.' : 'Saved: socket and plug side by side.'; }, (e) => { status.textContent = `Could not export: ${(e as Error).message}`; }).finally(() => { dl.disabled = false; });
  };
  const foot = el('div', 'mxs-dlg-foot', dl);
  body.append(canvas, side); dlg.append(el('div', 'mxs-dlg-top', el('b', '', 'Connector test piece'), closeB), body, status, foot);
  modal.append(dlg); host.append(modal); fill(); rebuild();
}

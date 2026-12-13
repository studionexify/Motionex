// Motionex Studio: design a revolved piece, add motions layer by layer, then slice and send to a printer.
// Plain DOM + three.js so the same module runs in the desktop app and as a standalone web page.
// Layout: top bar (printer first on the right) · step bar Design / Motion / Slice · left rail + strip ·
// 3D view in the centre · Properties on the right. Slicing only runs when asked.
import { PRESETS } from '../plugins/motionex/presets';
import type { LayerEffect, LayerMode, MotionBrush, WaveShape } from '../plugins/motionex/model';
import { effectPhase } from '../plugins/motionex/modifier';
import { ALL_RELIEFS, sectionMul, defaultDesign, estimate, makeSurface, FAMILIES, NOISE_RELIEFS, warpable, OUTLINES, profileR, relief as reliefAt, RELIEFS, SECTIONS, surprise, floorOf, MIN_WALL, wallAt, type Design, type Family, type ProfilePoint, type WallPoint } from './design';
import { heightBytes, type HeightMap } from './reliefs';
import { fileToKeyVec, fileToMap, fileToVector, keyVecToMap, textToKeyVec, textToMap, textToVector } from './relief-import';
import { keychainCadReason } from '../cad/keychainCad';
import { openFitDialog } from './fitDialog';
import { offers, sanitizeDesign, EXACT_PATTERNS, relieflistAllowed, VASE_RELIEFS } from '../cad/allowed';
import { patternGeo } from './patterngeo';
import { caseHeight, COASTER_SHAPES } from './coaster';
import { KEY_SHAPES, KEY_SHAPE_CATS, keyShape, shapeOutline } from './keyshapes';
import { keychainShape, keychainSize, keychainSpec, type ArtMode, type Backing, type HoleKind, type HolePos } from './keychain';
import { DEFAULT_SLICE, nozzleLimits, unpackSegs, wallLines, motionSamples, newZone, PRINTERS, slice, type GenResult, type MotionZone, type SliceSettings } from './generator';
import { StudioView, type ColorBy, type PathStyle } from './viewport';
import { newRule, prepareRules, ruleWeight, rowsToRects, type Rule } from './rules';
import { compensate, physicsFor, simulate, type Physics, type PrintSim } from './physics';
import { BUILDS, bulbsFor, defaultFitting, fitOpening, fittingOf, fittingWarnings, holeDia, isLamp, isStandPart, requiredFlip, SEATS, SEAT_HOLDERS, seatNeed, seatOf, minInner, type SeatKind, type StandKind } from './fitting';
import { applyStand, BALLAST_DEPTH, BALLAST_FILL, buildStand, partSize, STANDS } from './stand';
import { holderById } from '../plugins/lumonex/catalog';
import { exportName } from './naming';
import { FORMATS, isCadFormat, type ModelFormat } from '../io/modelexport';
import type { ExportDetail } from '../cad/coasterMesh';
import type { ExportScope } from './meshbuild';
import { defaultPaint, MAX_COLOURS, newRegion, DEFAULT_PALETTE, slotsUsed, paintActive, stepPaint, sideOfHit, type BrushStroke, type PaintFace, type PaintKind, type PaintRegion } from './paint';

// ───────── host (printer connections; only the desktop app provides one)
export interface PrinterLink { id: string; name: string; state: string; progress?: number; detail?: string; bed?: [number, number, number]; machine?: string; kind?: string; address?: string }
/** The printer bridge as the studio sees it (web app only). */
export interface BridgeLike {
  state: 'off' | 'connecting' | 'pairing' | 'ready' | 'error'; error: string; info: { version: string; host: string } | null;
  saved: { url: string; code: string };
  connect(url?: string, code?: string): Promise<boolean>; disconnect(): void; onChange(cb: () => void): () => void;
}
/** Adding / removing printers from inside the studio (web app, through the bridge). */
export interface PrinterSetup {
  bridge: BridgeLike;
  add(p: { name: string; machine: string; kind: string; host: string; serial?: string; accessCode?: string; apiKey?: string }): Promise<string>;
  remove(id: string): Promise<void>;
  discover(): Promise<{ kind: string; host: string; name?: string; serial?: string; model?: string }[]>;
  reload(): Promise<void>;
}
export interface StudioHost {
  printers(): PrinterLink[];
  subscribe(cb: () => void): () => void;
  send(id: string, fileName: string, gcode: string, start: boolean, onProgress?: (f: number) => void): Promise<void>;
  control(id: string, action: 'pause' | 'resume' | 'cancel' | 'connect'): Promise<void>;
  manage(): void;
  setup?: PrinterSetup;
}
/** save: hand a finished file to the host (e.g. the artifact viewer's downloads); rejects if the viewer declines. */
export interface StudioOptions {
  /** 'modeller': design and export 3D models only (STL, 3MF, OBJ, PLY, AMF): no motions, slicing or printers. */
  mode?: 'studio' | 'modeller';
  host?: StudioHost; download?: boolean; save?: (name: string, data: Uint8Array) => Promise<void>;
  /** Slice in a Web Worker (web app). */
  worker?: () => Worker;
  /** Build the CAD-quality mesh / STL in a Web Worker. */
  meshWorker?: () => Worker;
  /** The CAD kernel's wasm bytes, fetched and unpacked by the page (Modeller). Absent: no kernel, coasters use the quick mesh. */
  cadWasm?: () => Promise<ArrayBuffer | null>;
  /** Larger key/value storage for the library (IndexedDB in the web app). */
  storage?: { get<T>(k: string): Promise<T | undefined>; set(k: string, v: unknown): Promise<void> };
}

// ───────── state
interface Saved { id: string; name: string; design: Design; zones: MotionZone[]; rules?: Rule[]; at: number }
type Tool = 'orbit' | 'line' | 'segment' | 'brush' | 'box' | 'lasso' | 'band';
interface State {
  step: 'design' | 'motion' | 'slice';
  designTab: 'shape' | 'relief' | 'look' | 'layers';
  design: Design; zones: MotionZone[]; activeZone: string | null; slice: SliceSettings;
  motionTab: 'body' | 'layers'; rules: Rule[]; activeRule: string | null; tool: Tool; brushR: number; erase: boolean;
  physics: Physics; pathStyle: PathStyle; colorBy: ColorBy; libOpen: Record<string, boolean>;
  printer: { kind: 'profile' | 'device'; id: string; nozzle: number } | null;
  color: string; theme: 'light' | 'dark' | null; fmt: ModelFormat; scope: ExportScope; detail: ExportDetail;
  rail: 'studio' | 'library' | 'printers' | 'help';
}
const KEY_STUDIO = 'motionex.studio.v2', LIB_STUDIO = 'motionex.library.v1';
const ls = { get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? { ...d as object, ...JSON.parse(v) } as T : d; } catch { return d; } }, set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } } };
const lsArr = <T,>(k: string): T[] => { try { return JSON.parse(localStorage.getItem(k) ?? '[]'); } catch { return []; } };

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean> = {}, ...kids: (Node | string | null | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (v === false) continue; if (k === 'class') el.className = String(v); else el.setAttribute(k, v === true ? '' : v); }
  for (const c of kids) if (c !== null && c !== false) el.append(c);
  return el;
}
const ICON: Record<string, string> = {
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3', redo: 'm15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3', save: 'M5 3h11l3 3v15H5zM8 3v5h7M8 21v-7h8v7',
  spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6', moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z',
  export: 'M12 3v12M7 8l5-5 5 5M5 14v6h14v-6', printer: 'M6 9V3h12v6M6 18H4v-7h16v7h-2M7 14h10v7H7z', studio: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
  library: 'M4 4h5v16H4zM10 4h5v16h-5zM16 5l4 1-3 14-4-1', help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01',
  x: 'M6 6l12 12M18 6 6 18',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', design: 'M7 21c0-6 3-8 3-12s-2-5-2-6h8c0 1-2 2-2 6s3 6 3 12z', motion: 'M2 12c2-6 4-6 6 0s4 6 6 0 4-6 6 0 2 3 2 3',
  slice: 'M4 7h16M4 12h16M4 17h16', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', reset: 'M4 12a8 8 0 1 0 2.3-5.7L4 8.6M4 4v4.6h4.6', trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', send: 'M3 11 21 3l-8 18-2-8z', pause: 'M8 5v14M16 5v14', play: 'M7 4v16l13-8z', stop: 'M6 6h12v12H6z', check: 'm5 12 5 5 9-10',
  orbit: 'M12 3a9 4 0 1 0 0 .01M3 12a9 9 0 0 0 18 0M12 3v18', line: 'M3 9h18M3 15h18', segment: 'M4 12h16M9 9v6M15 9v6', brush: 'M18 3l3 3-9 9-3-3zM9 12l-3 3c-1 1-1 3-3 4 2 1 4 1 6-1l3-3',
  box: 'M4 4h16v16H4z', lasso: 'M12 4c5 0 8 2.5 8 5.5S16 15 12 15s-8-2.5-8-5.5S7 4 12 4zM8 14c-1 2 0 5 3 6', band: 'M4 8h16M4 16h16M12 4v4M12 16v4', erase: 'M7 21h10M5 15l7-11 7 11-4 6H9z',
  cube: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10', beads: 'M4 9h16a3 3 0 0 1 0 6H4a3 3 0 0 1 0-6z', tubes: 'M6 7a2 2 0 1 0 0 4M6 13a2 2 0 1 0 0 4M6 7h14M6 11h14M6 13h14M6 17h14',
  palette: 'M12 3a9 9 0 1 0 0 18c1 0 2-1 1.5-2.5S14 15 16 15h2a3 3 0 0 0 3-3c0-5-4-9-9-9zM7.5 11v.01M10 7v.01M15 7v.01', info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5v.01',
  chev: 'm9 6 6 6-6 6', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2', weight: 'M6 8h12l2 13H4zM9 8a3 3 0 0 1 6 0',
  keychain: 'M9 9a3 3 0 1 1 0-.01M11 11l3 3h6v6h-6v-6',
  coaster: 'M3 9c0-2 4-3.5 9-3.5S21 7 21 9v1.5c0 2-4 3.5-9 3.5S3 12.5 3 10.5zM3 13.5c0 2 4 3.5 9 3.5s9-1.5 9-3.5',
  vase: 'M8 3h8M9 3c0 3-4 5-4 10a7 7 0 0 0 14 0c0-5-4-7-4-10', pendant: 'M12 2v5M5 17a7 7 0 0 1 14 0zM10 20h4', shade: 'M7 4h10l3 11H4zM12 15v5M8 20h8', bowl: 'M3 10h18a9 7 0 0 1-18 0zM8 21h8',
};
/** Colours of the small canvas icons: orange in the Studio, green in the Modeller. */
const PAL = { c: '#ef6c2a', f: 'rgba(239,108,42,0.14)', f2: 'rgba(239,108,42,0.18)' };
const icon = (n: string, s = 15) => { const w = document.createElement('span'); w.className = 'mxs-ic'; w.innerHTML = `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${ICON[n]}"/></svg>`; return w; };
const fmtTime = (s: number) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };

const STACKS: { id: string; label: string; make: () => LayerEffect | null }[] = [
  { id: 'aligned', label: 'Lined up', make: () => null },
  { id: 'twist', label: 'Twist', make: () => ({ shift_deg: 6, mode: 'steady', every: 1, band_on: 0, band_off: 0 }) },
  { id: 'bricks', label: 'Bricks', make: () => ({ shift_deg: 180, mode: 'alternate', every: 4, band_on: 0, band_off: 0 }) },
  { id: 'zigzag', label: 'Zigzag', make: () => ({ shift_deg: 6, mode: 'back_and_forth', every: 15, band_on: 0, band_off: 0 }) },
  { id: 'wavy', label: 'Wavy', make: () => ({ shift_deg: 30, lag_deg: 30, mode: 'wave', wave_shape: 'sine', every: 24, band_on: 0, band_off: 0 }) },
  { id: 'diamond', label: 'Diamonds', make: () => ({ shift_deg: 6, mode: 'back_and_forth', every: 15, band_on: 0, band_off: 0, cross: true }) },
  { id: 'bands', label: 'Bands', make: () => ({ shift_deg: 0, mode: 'steady', every: 1, band_on: 10, band_off: 6 }) },
];
const MODES: [LayerMode, string][] = [['steady', 'Keep going'], ['alternate', 'Swap'], ['back_and_forth', 'There and back'], ['shift_hold', 'With pauses'], ['wave', 'Wave']];
const WAVES: [WaveShape, string][] = [['sine', 'Smooth'], ['rounded', 'Rounded'], ['triangle', 'Zigzag'], ['square', 'Jump'], ['ramp', 'Ramp']];

export function mountStudio(root: HTMLElement, opts: StudioOptions = {}): () => void {
  const host = opts.host, canDownload = opts.download !== false, M = opts.mode === 'modeller';
  /** Keychains are a Modeller piece only. */
  const FAMS = M ? FAMILIES.filter((f) => f.id !== 'pendant' && f.id !== 'shade') : FAMILIES.filter((f) => f.id !== 'keychain');   // Modeller: vase, bowl & tray, coasters, keychains only
  const KEY = M ? 'modeller.state.v1' : KEY_STUDIO, LIB = M ? 'modeller.library.v1' : LIB_STUDIO;
  const saved = ls.get<Partial<State>>(KEY, {});
  const S: State = {
    step: 'design', designTab: 'shape', design: saved.design ?? defaultDesign('vase'), zones: saved.zones ?? [], activeZone: null,
    slice: { ...DEFAULT_SLICE, ...saved.slice }, printer: saved.printer ?? null, fmt: saved.fmt ?? '3mf', scope: saved.scope ?? 'all', detail: saved.detail ?? 'standard', color: saved.color ?? '#ece6dc', theme: saved.theme ?? null, rail: 'studio',
    motionTab: saved.motionTab ?? 'body', rules: saved.rules ?? [], activeRule: null, tool: 'orbit', brushR: 6, erase: false,
    physics: { ...physicsFor(saved.slice?.printer ?? DEFAULT_SLICE.printer), ...saved.physics }, pathStyle: saved.pathStyle ?? 'ribbons', colorBy: saved.colorBy ?? 'feature', libOpen: saved.libOpen ?? {},
  };
  S.activeRule = S.rules[0]?.id ?? null;
  if (M && !FAMS.some((f) => f.id === S.design.family)) { S.design = defaultDesign('vase'); S.zones = []; }   // a piece saved as a lamp opens as a vase
  if (M) sanitizeDesign(S.design);
  if (M && !S.printer) S.printer = { kind: 'profile', id: PRINTERS.some((p) => p.id === S.slice.printer) ? S.slice.printer : PRINTERS[0].id, nozzle: 0.4 };   // Modeller has no printer gate: start on a known machine   // a saved design may use a relief that is no longer offered
  // pieces saved before lamp fittings existed: give pendants and table shades their holder seat
  const adoptFitting = (d: Design) => { if (isLamp(d) && !d.fitting) { d.fitting = defaultFitting(d.family); fitOpening(d); } };
  adoptFitting(S.design);
  { const rf = requiredFlip(S.design); if (rf !== null) S.slice.flip = rf; }
  // machine + nozzle must be known (and one of yours) before anything else
  if (S.printer && (!S.printer.nozzle || (S.printer.kind === 'profile' && !PRINTERS.some((p) => p.id === S.printer!.id && p.nozzles.includes(S.printer!.nozzle))))) S.printer = null;
  S.activeZone = S.zones[0]?.id ?? null;
  // Modeller paint tool (Bambu Studio style): tool type and its settings
  type PaintTool = 'circle' | 'sphere' | 'point' | 'height' | 'fill' | 'face';
  let brushSlot = 2, paintDir: 'free' | 'col' | 'ring' = 'free', paintTool: PaintTool = 'circle', fillMode: 'edge' | 'same' = 'edge', fillAngle = 30, heightRange = 2, sectionV = 0;
  const POINT_R = 0.4, brushRadius = () => (paintTool === 'point' ? POINT_R : S.brushR);
  let result: GenResult | null = null, sim: PrintSim | null = null, stale = true, showModel = true, showToolpath = false;
  const brushOf = (id: string): MotionBrush | undefined => PRESETS.find((b) => b.id === id);
  const persist = () => ls.set(KEY, { fmt: S.fmt, scope: S.scope, detail: S.detail, design: S.design, zones: S.zones, rules: S.rules, slice: S.slice, printer: S.printer, color: S.color, theme: S.theme, motionTab: S.motionTab, physics: S.physics, pathStyle: S.pathStyle, colorBy: S.colorBy, libOpen: S.libOpen });

  // undo / redo over design + zones
  const past: string[] = [], future: string[] = []; let lastSnap = JSON.stringify([S.design, S.zones, S.rules]), snapTimer = 0;
  const snapshot = () => { clearTimeout(snapTimer); snapTimer = window.setTimeout(() => { const now = JSON.stringify([S.design, S.zones, S.rules]); if (now !== lastSnap) { past.push(lastSnap); if (past.length > 80) past.shift(); future.length = 0; lastSnap = now; updateTop(); } }, 350); };
  const restore = (snap: string) => { const [d, z, r] = JSON.parse(snap); S.design = d; S.zones = z; S.rules = r ?? []; lastSnap = snap; changed(true); renderAll(); };
  const undo = () => { if (!past.length) return; future.push(JSON.stringify([S.design, S.zones, S.rules])); restore(past.pop()!); };
  const redo = () => { if (!future.length) return; past.push(JSON.stringify([S.design, S.zones, S.rules])); restore(future.pop()!); };

  root.classList.add('mxs'); root.innerHTML = '';
  if (M) { root.classList.add('mxs-m'); Object.assign(PAL, { c: '#2f8a1d', f: 'rgba(120,200,50,0.22)', f2: 'rgba(120,200,50,0.26)' }); }
  if (S.theme) root.dataset.theme = S.theme;

  // ───────── top bar
  const nameIn = h('input', { class: 'mxs-name', id: 'mxs-name', 'aria-label': 'Piece name', spellcheck: 'false' }) as HTMLInputElement;
  const undoB = h('button', { class: 'mxs-ib', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo' }, icon('undo')); undoB.onclick = undo;
  const redoB = h('button', { class: 'mxs-ib', title: 'Redo (Ctrl+Shift+Z)', 'aria-label': 'Redo' }, icon('redo')); redoB.onclick = redo;
  const saveB = h('button', { class: 'mxs-ib', title: 'Save to library', 'aria-label': 'Save' }, icon('save'));
  const surpriseB = h('button', { class: 'mxs-ib', title: 'Surprise me: a random design', 'aria-label': 'Surprise me' }, icon('spark'));
  const themeB = h('button', { class: 'mxs-ib', title: 'Light / dark', 'aria-label': 'Toggle theme' }, icon('moon'));
  const exportB = h('button', { class: M ? 'mxs-btn mxs-accent mxs-wide' : 'mxs-btn mxs-wide' }, icon('export'), M ? 'Download' : 'Export model (STL)');
  const printerSel = h('select', { class: 'mxs-printer', id: 'mxs-printer', 'aria-label': 'Printer' }) as HTMLSelectElement;
  const printerBox = h('label', { class: 'mxs-printer-box', for: 'mxs-printer' }, icon('printer'), printerSel);
  const steps = h('div', { class: 'mxs-steps', role: 'tablist' });
  const sliceTopB = h('button', { class: 'mxs-btn mxs-accent mxs-slicebtn', title: 'Slice: make the G-code and preview the print' }, icon('slice', 17), 'Slice');
  sliceTopB.onclick = () => { const need = !result || stale; S.step = 'slice'; S.rail = 'studio'; renderAll(); if (need) doSlice(); };
  // UI scale (20–250 %), from the settings button at the top left. "Auto" (the default) fits the interface to the
  // window: roomy screens keep the full size, smaller ones shrink panels and text so more of the piece stays in view.
  const SCALE_KEY = 'motionex.uiScale';
  const autoScale = () => Math.round(Math.min(1, Math.max(0.78, Math.min(window.innerWidth / 2100, window.innerHeight / 980))) * 100) / 100;
  const stored = (() => { try { const v = localStorage.getItem(SCALE_KEY); return v && v !== 'auto' && +v > 0 ? Math.min(2.5, Math.max(0.2, +v)) : null; } catch { return null; } })();
  let autoOn = stored === null, uiScale = stored ?? autoScale();
  const applyScale = () => { root.style.setProperty('--mxs-ui', String(uiScale)); try { localStorage.setItem(SCALE_KEY, autoOn ? 'auto' : String(uiScale)); } catch { /* blocked */ } };
  const onWinResize = () => { if (autoOn) { const v = autoScale(); if (v !== uiScale) { uiScale = v; root.style.setProperty('--mxs-ui', String(uiScale)); if (!settingsPop.hidden) renderSettings(); } } };
  window.addEventListener('resize', onWinResize);
  const setScalePct = (v: number) => { autoOn = false; uiScale = Math.min(250, Math.max(20, Math.round(v))) / 100; applyScale(); };
  const settingsB = h('button', { class: 'mxs-ib', title: 'Settings', 'aria-label': 'Settings' }, icon('gear'));
  const settingsPop = h('div', { class: 'mxs-pop mxs-settings', hidden: true });
  const renderSettings = () => {
    settingsPop.innerHTML = '';
    const pct = Math.round(uiScale * 100);
    const r = h('input', { type: 'range', min: '20', max: '250', step: '5', value: String(pct), 'aria-label': 'Interface scale' }) as HTMLInputElement;
    const n = h('input', { type: 'number', min: '20', max: '250', step: '5', value: String(pct), 'aria-label': 'Interface scale percent' }) as HTMLInputElement;
    const set = (v: number) => { setScalePct(v); r.value = n.value = String(Math.round(uiScale * 100)); };
    r.oninput = () => set(+r.value); n.onchange = () => set(+n.value);
    const autoB = h('button', { class: `mxs-btn mxs-sm${autoOn ? ' on' : ''}`, title: 'Fit the interface to this window' }, 'Auto'); autoB.onclick = () => { autoOn = true; uiScale = autoScale(); applyScale(); renderSettings(); };
    const presets = h('div', { class: 'mxs-btnrow' }, autoB, ...[75, 85, 100, 125, 150].map((v) => { const b = h('button', { class: `mxs-btn mxs-sm${!autoOn && pct === v ? ' on' : ''}` }, `${v}%`); b.onclick = () => { set(v); renderSettings(); }; return b; }));
    settingsPop.append(h('div', { class: 'mxs-pop-h' }, 'Interface scale'), h('div', { class: 'mxs-num mxs-scale' }, r, n, h('span', { class: 'mxs-unit' }, '%')), presets,
      ...(M ? [] : [h('small', { class: 'mxs-muted' }, autoOn ? `Auto: ${pct}% for this window. Scales every panel, button and text.` : 'Scales every panel, button and text. 100% suits a 2560×1440 screen at 100% system scaling.')]));
  };
  settingsB.onclick = (e) => { e.stopPropagation(); settingsPop.hidden = !settingsPop.hidden; if (!settingsPop.hidden) renderSettings(); };
  const closeSettings = (e: MouseEvent) => { if (!settingsPop.hidden && !settingsPop.contains(e.target as Node) && e.target !== settingsB) settingsPop.hidden = true; };
  document.addEventListener('mousedown', closeSettings);
  applyScale();
  const topExport = h('button', { class: 'mxs-btn mxs-accent', title: 'Download the model in the chosen format' }, icon('export', 16), 'Export');
  // ───────── Modeller chrome: menu bar on top, hover help in a status bar underneath (so nothing ever sits on the work)
  const statusTip = h('span', { class: 'mxs-st-tip', 'aria-live': 'polite' });
  const statusModel = h('span', { class: 'mxs-st-model' });
  let tipBase = '', toastTimer = 0;
  const setTip = (t: string) => { statusTip.textContent = t || tipBase; };
  const toast = (t: string) => { clearTimeout(toastTimer); tipBase = t; statusTip.textContent = t; toastTimer = window.setTimeout(() => { tipBase = ''; statusTip.textContent = ''; }, 2800); };
  /** The help text for an element: its own title / data-tip, or the nearest ancestor's. Titles are moved so no native tooltip ever covers anything. */
  const tipOf = (el: Element | null): string => {
    for (let e = el as HTMLElement | null; e && e !== root; e = e.parentElement) {
      const t = e.getAttribute?.('title');
      if (t) { e.dataset.tip = t; e.removeAttribute('title'); if (!e.hasAttribute('aria-label') && !e.textContent?.trim()) e.setAttribute('aria-label', t); }
      const d = e.dataset?.tip || e.querySelector?.(':scope > .mxs-tipped')?.textContent;
      if (d) return d;
    }
    return '';
  };
  const tipify = (el: HTMLElement) => { for (const n of el.querySelectorAll<HTMLElement>('.mxs-hint:not(.mxs-amber):not(.mxs-live), .mxs-rhint')) if (n.textContent?.trim()) n.classList.add('mxs-tipped'); };
  const backB = h('button', { class: 'mxs-btn mxs-back', hidden: true }, icon('chev', 13), 'Back to design'); backB.onclick = () => { S.rail = 'studio'; renderAll(); };
  const LAYOUT_KEY = 'modeller.layout.v1';
  const layout: { strip: boolean; panel: boolean } = (() => { try { return { strip: true, panel: true, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') }; } catch { return { strip: true, panel: true }; } })();
  const applyLayout = () => { root.classList.toggle('mxs-nostrip', !layout.strip); root.classList.toggle('mxs-nopanel', !layout.panel); try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* blocked */ } };
  const designFile = h('input', { type: 'file', accept: '.json,application/json', hidden: true }) as HTMLInputElement;
  type MItem = { label?: string; kbd?: string; act?: () => void; off?: boolean; on?: boolean; sub?: MItem[]; sep?: true };
  const newPiece = (id: Family) => { S.design = defaultDesign(id); S.zones = []; S.rules = []; S.rail = 'studio'; S.step = 'design'; changed(true); renderAll(); };
  const saveFile = async (name: string, data: Uint8Array) => { try { if (opts.save) await opts.save(name, data); else if (canDownload) download(name, new Blob([data as BlobPart])); else { toast('Downloads are blocked here'); return; } toast(`Saved ${name}`); } catch (e) { toast((e as { code?: string })?.code === 'declined' ? 'Not saved' : 'Saving is not available here'); } };
  const menuDefs = (): [string, MItem[]][] => {
    const pct = Math.round(uiScale * 100);
    return [
      ['File', [
        { label: 'New', sub: FAMS.map((f) => ({ label: f.name, act: () => newPiece(f.id as Family) })) },
        { label: 'Open from library…', act: () => { S.rail = 'library'; renderAll(); } },
        { label: 'Open design file…', act: () => designFile.click() },
        { sep: true },
        { label: 'Save to library', kbd: 'Ctrl+S', act: () => saveB.click() },
        { label: 'Save design file', act: () => void saveFile(`${fileBase()}.json`, new TextEncoder().encode(JSON.stringify({ app: 'modeller', version: 1, design: S.design, color: S.color }))) },
        { sep: true },
        { label: 'Export…', kbd: 'Ctrl+E', act: () => openExport() },
      ]],
      ['Edit', [
        { label: 'Undo', kbd: 'Ctrl+Z', off: !past.length, act: undo },
        { label: 'Redo', kbd: 'Ctrl+Shift+Z', off: !future.length, act: redo },
        { sep: true },
        { label: 'Surprise me', act: () => surpriseB.click() },
        { label: 'Reset piece to defaults', act: () => { const name = S.design.name; S.design = defaultDesign(S.design.family); S.design.name = name; changed(true); renderAll(); } },
      ]],
      ['View', [
        { label: 'Fit view', kbd: 'Ctrl+0', act: () => view.fit() },
        { label: 'Dark mode', on: root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches), act: () => themeB.click() },
        { sep: true },
        { label: 'Shapes panel', on: layout.strip, act: () => { layout.strip = !layout.strip; applyLayout(); } },
        { label: 'Properties panel', on: layout.panel, act: () => { layout.panel = !layout.panel; applyLayout(); } },
        { sep: true },
        { label: 'Interface size', sub: [...[75, 90, 100, 115, 125, 150, 200].map((v) => ({ label: `${v}%`, on: pct === v, act: () => setScalePct(v) })), { sep: true as const }, { label: 'Custom…', act: () => { settingsPop.hidden = false; renderSettings(); } }] },
      ]],
      ['Help', [
        { label: 'Help and guides', act: () => { helpFocus = ''; S.rail = 'help'; renderAll(); } },
        { label: 'Keyboard shortcuts', act: () => { helpFocus = 'Keyboard shortcuts'; S.rail = 'help'; renderAll(); } },
      ]],
    ];
  };
  const menuBar = () => {
    const nav = h('nav', { class: 'mxs-menus', role: 'menubar', 'aria-label': 'Menu' });
    const wraps: HTMLElement[] = []; let openAt = -1;
    const close = () => { openAt = -1; wraps.forEach((w) => { w.classList.remove('open'); w.querySelector(':scope > .mxs-menu')?.remove(); w.firstElementChild?.setAttribute('aria-expanded', 'false'); }); };
    const draw = (items: MItem[], sub = false): HTMLElement => {
      const m = h('div', { class: `mxs-menu${sub ? ' mxs-msub' : ''}`, role: 'menu' });
      for (const it of items) {
        if (it.sep) { m.append(h('div', { class: 'mxs-msep', role: 'separator' })); continue; }
        const b = h('button', { class: `mxs-mi${it.sub ? ' has-sub' : ''}`, role: it.on !== undefined ? 'menuitemradio' : 'menuitem', 'aria-checked': it.on === undefined ? false : String(!!it.on), disabled: !!it.off }, h('span', { class: 'mxs-mk' }, it.on ? '✓' : ''), h('span', {}, it.label ?? ''), it.kbd ? h('span', { class: 'mxs-kbd' }, it.kbd) : null);
        if (it.sub) { const w = h('div', { class: 'mxs-mwrap2' }, b, draw(it.sub, true)); b.onclick = (e) => { e.stopPropagation(); w.classList.toggle('sub-open'); }; m.append(w); }
        else b.onclick = () => { close(); it.act?.(); };
        m.append(...(it.sub ? [] : [b]));
      }
      return m;
    };
    const open = (i: number, focusFirst = false) => { close(); openAt = i; const w = wraps[i]; w.classList.add('open'); w.firstElementChild?.setAttribute('aria-expanded', 'true'); const m = draw(menuDefs()[i][1]); w.append(m); if (focusFirst) m.querySelector<HTMLElement>('.mxs-mi:not(:disabled)')?.focus(); };
    menuDefs().forEach(([name], i) => {
      const b = h('button', { class: 'mxs-mb', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, name);
      b.onclick = () => (openAt === i ? close() : open(i));
      b.onpointerenter = () => { if (openAt >= 0 && openAt !== i) open(i); };
      b.onkeydown = (e) => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(i, true); } };
      const w = h('span', { class: 'mxs-mwrap' }, b); wraps.push(w); nav.append(w);
    });
    nav.onkeydown = (e) => {
      const cur = document.activeElement as HTMLElement | null, items = [...(wraps[openAt]?.querySelectorAll<HTMLElement>(':scope > .mxs-menu > .mxs-mi:not(:disabled), :scope > .mxs-menu > .mxs-mwrap2 > .mxs-mi') ?? [])];
      if (e.key === 'Escape') { const had = openAt; close(); (wraps[Math.max(had, 0)]?.firstElementChild as HTMLElement | undefined)?.focus(); }
      else if (openAt >= 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); const i = items.indexOf(cur as HTMLElement); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
      else if (openAt >= 0 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); const j = (openAt + (e.key === 'ArrowRight' ? 1 : -1) + wraps.length) % wraps.length; open(j, true); }
    };
    document.addEventListener('mousedown', (e) => { if (openAt >= 0 && !nav.contains(e.target as Node)) close(); });
    return nav;
  };
  let helpFocus = '';
  const top = M
    ? h('header', { class: 'mxs-top' },
      h('div', { class: 'mxs-tleft' }, h('div', { class: 'mxs-brand' }, h('span', { class: 'mxs-logo' }, 'M'), h('b', {}, 'Modeller')), menuBar(), h('span', { class: 'mxs-popwrap mxs-setwrap' }, settingsPop)),
      h('div', { class: 'mxs-tgroup mxs-tmid' }, undoB, redoB, nameIn, saveB, steps),
      h('div', { class: 'mxs-tgroup mxs-right' }, backB, surpriseB, printerBox, sliceTopB, themeB, topExport))
    : h('header', { class: 'mxs-top' },
      h('div', { class: 'mxs-brand' }, h('b', {}, 'Motionex'), h('small', {}, 'Studio'), h('span', { class: 'mxs-popwrap' }, settingsB, settingsPop)),
      h('div', { class: 'mxs-tgroup' }, undoB, redoB, nameIn, saveB),
      steps,
      h('div', { class: 'mxs-tgroup mxs-right' }, surpriseB, printerBox, sliceTopB, themeB));

  // ───────── rail + strip + centre + right
  const rail = h('nav', { class: 'mxs-rail' });
  const strip = h('aside', { class: 'mxs-strip' });
  const stage = h('main', { class: 'mxs-stage' });
  const glHost = h('div', { class: 'mxs-glhost' });
  const right = h('aside', { class: 'mxs-panel' });
  const page = h('section', { class: 'mxs-page' });
  const body = h('div', { class: 'mxs-body' }, ...(M ? [] : [rail]), strip, stage, right, page);
  const statusBar = h('footer', { class: 'mxs-status' }, statusTip, statusModel);
  root.append(top, body, ...(M ? [statusBar, designFile] : []));
  if (M) {
    applyLayout();
    root.addEventListener('pointerover', (e) => setTip(tipOf(e.target as Element)));
    root.addEventListener('pointerleave', () => setTip(''));
    root.addEventListener('focusin', (e) => setTip(tipOf(e.target as Element)));
    root.addEventListener('focusout', () => setTip(''));
    new MutationObserver(() => { tipify(right); tipify(strip); tipify(page); }).observe(root, { childList: true, subtree: true });
    designFile.onchange = async () => {
      const f = designFile.files?.[0]; designFile.value = ''; if (!f) return;
      try {
        const j = JSON.parse(await f.text()); const d = (j?.design ?? j) as Design;
        if (!d || typeof d !== 'object' || !d.family || !FAMS.some((x) => x.id === d.family)) throw new Error('not a Modeller design');
        S.design = d; if (typeof j.color === 'string') S.color = j.color; S.zones = []; S.rules = []; sanitizeDesign(S.design); adoptFitting(S.design); S.rail = 'studio'; changed(true); renderAll(); toast(`Opened ${f.name}`);
      } catch (e) { toast(`Could not open ${f.name}: ${(e as Error).message}`); }
    };
  }

  const view = new StudioView(glHost);
  const DIMS_KEY = 'motionex.dims.v1';
  try { view.showDims = localStorage.getItem(DIMS_KEY) === '1'; } catch { /* blocked */ }
  view.meshWorker = opts.meshWorker ?? null;
  view.cadWasm = opts.cadWasm ?? null;
  const cadNote = h('div', { class: 'mxs-cadnote', hidden: '' });
  // ── loader: a progress ring in the middle of the stage with the real percentage, what is happening, a time estimate and Cancel
  const NS = 'http://www.w3.org/2000/svg', C = 2 * Math.PI * 54;
  const ldRing = document.createElementNS(NS, 'svg'); ldRing.setAttribute('viewBox', '0 0 140 140'); ldRing.setAttribute('class', 'mxs-ld-ring');
  ldRing.innerHTML = `<circle class="ld-track" cx="70" cy="70" r="54"/><circle class="ld-bar" cx="70" cy="70" r="54" stroke-dasharray="${C}" stroke-dashoffset="${C}"/><g class="ld-cutter"><circle cx="70" cy="16" r="5"/></g>`;
  const ldPct = h('div', { class: 'mxs-ld-pct' }, '0%'), ldLabel = h('div', { class: 'mxs-ld-label' }, 'Preparing'), ldEta = h('div', { class: 'mxs-ld-eta' }, '');
  const ldSteps = h('div', { class: 'mxs-ld-steps' }, ...Array.from({ length: 6 }, () => h('i', {})));
  const ldCancel = h('button', { class: 'mxs-btn mxs-ld-cancel' }, 'Cancel');
  const loader = h('div', { class: 'mxs-loader', hidden: '', role: 'status', 'aria-live': 'polite' }, h('div', { class: 'mxs-ld-card' }, h('div', { class: 'mxs-ld-wrap' }, h('div', { class: 'mxs-ld-dash' }), ldRing, ldPct), ldLabel, ldSteps, ldEta, ldCancel));
  let ldTarget = 0, ldShown = 0, ldRaf = 0, ldStart = 0, ldTimer = 0, ldLast = 0, ldIndeterminate = false, ldVisible = false;
  const ldBar = ldRing.querySelector('.ld-bar') as SVGCircleElement, ldCut = ldRing.querySelector('.ld-cutter') as SVGGElement;
  const ldDraw = () => {
    const now = performance.now();
    // ease towards what the build reports; between reports creep forward a little so the ring never looks stuck
    const cap = Math.min(0.98, ldTarget + 0.06), creep = now - ldLast > 1200 ? (cap - ldShown) * 0.004 : 0;
    ldShown += (ldTarget - ldShown) * 0.1 + Math.max(0, creep);
    const f = ldIndeterminate ? 0.18 : Math.min(1, Math.max(0, ldShown));
    ldBar.setAttribute('stroke-dashoffset', String(C * (1 - f)));
    ldCut.setAttribute('transform', `rotate(${ldIndeterminate ? (now / 4) % 360 : f * 360} 70 70)`);
    ldPct.textContent = ldIndeterminate ? '…' : `${Math.round(f * 100)}%`;
    const el = (now - ldStart) / 1000;
    ldEta.textContent = !ldIndeterminate && f > 0.1 && f < 0.97 ? `about ${Math.max(1, Math.round((el / f) * (1 - f)))} s left` : el > 3 ? `${Math.round(el)} s` : '';
    const lit = Math.floor(f * 6); Array.from(ldSteps.children).forEach((d, i) => d.classList.toggle('on', i < lit || (i === lit && !ldIndeterminate)));
    ldRaf = requestAnimationFrame(ldDraw);
  };
  const ldShow = () => { ldVisible = true; loader.hidden = false; ldRaf = requestAnimationFrame(ldDraw); };
  const ldHide = () => { clearTimeout(ldTimer); ldTimer = 0; cancelAnimationFrame(ldRaf); ldVisible = false; ldStart = 0; ldTarget = 0; ldShown = 0; ldIndeterminate = false; loader.hidden = true; };
  ldCancel.onclick = () => { ldHide(); view.cancelBuild(); };
  view.onProgress = (p) => {
    if (!p) { ldHide(); return; }
    if (!ldStart) { ldStart = performance.now(); ldLast = ldStart; }
    ldLabel.textContent = p.label.endsWith('…') ? p.label : `${p.label}…`;
    if (p.overall >= 0) { ldIndeterminate = false; ldTarget = Math.max(ldTarget, p.overall); ldLast = performance.now(); } else ldIndeterminate = ldTarget <= 0;   // forward only: a stage that restarts never moves the ring back
    if (!ldVisible && !ldTimer) ldTimer = window.setTimeout(ldShow, 350);   // quick builds never flash a loader
  };
  let cadSlow = 0;
  view.onCadStatus = (st, info) => {
    clearTimeout(cadSlow);
    if (st === 'building') cadSlow = window.setTimeout(() => { if (cadNote.classList.contains('building')) cadNote.textContent = 'Still building the exact CAD model… dense and shaded patterns can take a few minutes. The last model stays on screen meanwhile.'; }, 12000);
    cadNote.hidden = st === 'idle';
    cadNote.className = `mxs-cadnote ${st === 'unsupported' ? 'failed' : st === 'cancelled' ? 'failed' : st}`;
    cadNote.textContent = st === 'cancelled' ? 'Build cancelled. The previous model is shown. ' : st === 'building' ? 'Building the exact CAD model…' : st === 'ready' ? `Exact CAD model${info ? ` · built in ${info}` : ''}` : st === 'unsupported' ? `No exact CAD form for this pattern yet (${info ?? ''}). Showing the plain plate and case without relief; export uses the simplified solid.` : st === 'failed' ? `CAD kernel unavailable${info ? `: ${info}` : ''}. Showing the plain plate and case without relief; STEP uses the simplified solid.` : '';
    if (st === 'cancelled') { const retry = h('button', { class: 'mxs-btn mxs-sm' }, 'Retry'); retry.onclick = () => view.rebuild(); cadNote.append(retry); }
  };
  // Modeller: "Actual" shows the exact CAD model that will be exported, so it can be checked first; export reuses it
  const actualB = h('button', { class: 'mxs-actual', title: 'Show the exact model that will be exported. Exporting afterwards does not build it again.', 'aria-pressed': 'false' }, icon('cube', 15), h('span', {}, 'Actual')) as HTMLButtonElement;
  actualB.hidden = !M || !opts.cadWasm;
  actualB.onclick = () => { if (view.actualOn()) view.showPreview(); else if (!view.showActual()) toast('The exact model is not available in this browser.'); };
  view.onActual = (on) => { actualB.classList.toggle('on', on); actualB.setAttribute('aria-pressed', String(on)); if (!on) actualB.classList.remove('busy'); };
  const prevCadStatus = view.onCadStatus!;
  view.onCadStatus = (st, info) => { prevCadStatus(st, info); if (st === 'ready' && pendingCad) { const pc = pendingCad; pendingCad = null; const id = view.faceIdNear(pc.p, pc.n, pc.ox, pc.oy); if (id !== null) applyCadFace(id); } else if (st !== 'building' && st !== 'ready') pendingCad = null; actualB.classList.toggle('busy', st === 'building' && view.actualOn()); if ((st === 'unsupported' || st === 'failed') && M) toast(`No exact model: ${info ?? 'this design cannot be built yet'}`); };
  const estCard = h('div', { class: 'mxs-est' });
  const viewBar = h('div', { class: 'mxs-viewbar' });
  const layerBar = h('div', { class: 'mxs-layerbar' });
  const staleTag = h('div', { class: 'mxs-stale' });
  const fitB = h('button', { class: 'mxs-ib mxs-fit', title: 'Fit view', 'aria-label': 'Fit view' }, icon('fit')); fitB.onclick = () => view.fit();
  const gate = h('div', { class: 'mxs-gate' });
  if (M) statusBar.append(cadNote);
  stage.append(glHost, h('div', { class: 'mxs-crumb' }), ...(M ? [] : [cadNote]), loader, fitB, ...(M ? [actualB] : []), staleTag, ...(M ? [] : [estCard]), h('div', { class: 'mxs-bottom' }, layerBar, viewBar), gate);

  // ───────── printers
  const printerList = () => {
    const devs = host?.printers() ?? [];
    return { devs, profiles: PRINTERS };
  };
  const bedOfPrinter = (): [number, number, number] => {
    if (!S.printer) return [256, 256, 256];
    if (S.printer.kind === 'profile') return PRINTERS.find((p) => p.id === S.printer!.id)?.bed ?? [256, 256, 256];
    return host?.printers().find((p) => p.id === S.printer!.id)?.bed ?? [256, 256, 256];
  };
  /** Machine that a connected printer is (matched by name), for its nozzles. */
  const KEYS: Record<string, string> = { 'bbl-a1': 'a1', 'bbl-p1s': 'p1s', 'snapmaker-u1': 'u1', 'elegoo-n4max': 'neptune' };
  const machineOfDevice = (name: string) => PRINTERS.find((m) => new RegExp(`\\b${KEYS[m.id]}\\b`, 'i').test(name)) ?? null;
  const deviceMachine = (id: string, name = '') => { const m = host?.printers().find((p) => p.id === id)?.machine; return PRINTERS.find((x) => x.id === m) ?? machineOfDevice(name); };
  const nozzlesOf = (kind: 'profile' | 'device', id: string, name = '') => (kind === 'profile' ? PRINTERS.find((p) => p.id === id)?.nozzles : deviceMachine(id, name)?.nozzles) ?? [0.4];
  const NZ = () => nozzleLimits(S.printer?.nozzle ?? S.slice.nozzle ?? 0.4, S.slice.printer);
  const choosePrinter = (v: string) => {
    if (!v) return;
    const [kind, id, nz] = v.split(':') as ['profile' | 'device', string, string];
    const nozzle = +nz || 0.4;
    S.printer = { kind, id, nozzle };
    const bed = bedOfPrinter();
    const machine = kind === 'profile' ? id : deviceMachine(id, host?.printers().find((p) => p.id === id)?.name ?? '')?.id ?? S.slice.printer;
    const L = nozzleLimits(nozzle, machine);
    // everything follows the nozzle: line, layer, flow, speed; the wall is at least one line
    S.slice = { ...S.slice, bedX: bed[0], bedY: bed[1], printer: machine, nozzle, lineWidth: L.lineDef, layerHeight: L.layerDef, firstLayerHeight: Math.min(L.layerMax, +(L.layerDef * 1.2).toFixed(2)), maxVolumetric: L.flow, speed: L.speedDef, firstLayerSpeed: Math.round(L.speedDef / 2) };
    S.physics = { ...physicsFor(machine), hotendFlow: L.flow };
    if (S.design.wall < L.lineDef) S.design.wall = L.lineDef;
    const maxCount = Math.floor((Math.PI * S.design.maxDiameter) / (L.minFeature * 1.5));
    if (S.design.relief.count > maxCount) S.design.relief.count = Math.max(1, maxCount);
    changed(true); renderAll();
  };
  function openPrinters() { if (host?.setup) { S.rail = 'printers'; renderAll(); } else host?.manage(); }
  const printerKey = () => (S.printer ? `${S.printer.kind}:${S.printer.id}:${S.printer.nozzle}` : '');
  printerSel.onchange = () => { if (printerSel.value === '__manage') { printerSel.value = printerKey(); openPrinters(); return; } choosePrinter(printerSel.value); };
  const renderPrinterSel = () => {
    const { devs, profiles } = printerList();
    printerSel.innerHTML = '';
    printerSel.append(h('option', { value: '', disabled: true }, 'Select printer & nozzle…'));
    if (devs.length) printerSel.append(h('optgroup', { label: 'Connected printers' }, ...devs.flatMap((d) => nozzlesOf('device', d.id, d.name).map((n) => h('option', { value: `device:${d.id}:${n}` }, `${d.name} · ${n} mm · ${d.state}`)))));
    printerSel.append(h('optgroup', { label: 'My printers' }, ...profiles.flatMap((p) => p.nozzles.map((n) => h('option', { value: `profile:${p.id}:${n}` }, `${p.name} · ${n} mm nozzle`)))));
    if (host) printerSel.append(h('option', { value: '__manage' }, 'Connect a printer…'));
    printerSel.value = printerKey();
    printerBox.classList.toggle('mxs-need', !S.printer);
  };
  const renderGate = () => {
    if (M) { gate.hidden = true; return; }
    gate.hidden = !!S.printer;
    root.classList.toggle('mxs-locked', !S.printer);
    if (S.printer) return;
    const { devs, profiles } = printerList();
    gate.innerHTML = '';
    const machineCard = (kind: 'profile' | 'device', id: string, name: string, meta: string, nozzles: number[]) =>
      h('div', { class: 'mxs-gpick mxs-gmachine' }, h('b', {}, name), h('small', {}, meta),
        h('div', { class: 'mxs-gnoz' }, h('span', {}, 'Nozzle'), ...nozzles.map((n) => { const b = h('button', { class: 'mxs-btn mxs-sm' }, `${n} mm`); b.onclick = () => choosePrinter(`${kind}:${id}:${n}`); return b; })));
    gate.append(h('div', { class: 'mxs-gcard' },
      h('h2', {}, 'Choose your printer and nozzle'),
      h('p', {}, 'Everything in Motionex follows from this: bed size, line width, layer height, flow, and how fine a motion or relief can be. You can change it any time from the top right.'),
      devs.length ? h('div', { class: 'mxs-glabel' }, 'Connected printers') : null,
      devs.length ? h('div', { class: 'mxs-ggrid' }, ...devs.map((d) => machineCard('device', d.id, d.name, d.state, nozzlesOf('device', d.id, d.name)))) : null,
      h('div', { class: 'mxs-glabel' }, 'My printers'),
      h('div', { class: 'mxs-ggrid' }, ...profiles.map((p) => machineCard('profile', p.id, p.name, `${p.bed[0]} × ${p.bed[1]} × ${p.bed[2]} mm`, p.nozzles))),
      host ? (() => { const b = h('button', { class: 'mxs-btn' }, icon('printer'), 'Connect a printer (LAN, Klipper, OctoPrint, USB)…'); b.onclick = () => openPrinters(); return b; })() : h('p', { class: 'mxs-muted' }, 'Connecting and sending to printers works in the Motionex desktop app.')));
  };
  const offBridge = host?.setup?.bridge.onChange(() => { renderPrinterSel(); renderGate(); if (S.rail === 'printers') renderPage(); }) ?? (() => {});
  const offHost = host?.subscribe(() => { renderPrinterSel(); renderGate(); if (S.step === 'slice') renderPanel(); if (S.rail === 'printers') renderPage(); }) ?? (() => {});

  // ───────── change handling
  let meshTimer = 0, fullTimer = 0, meshRaf = 0;
  /** Coarse mesh on the next frame, full mesh once edits pause: no lag while dragging sliders. */
  function liveMesh() {
    cancelAnimationFrame(meshRaf); clearTimeout(fullTimer);
    meshRaf = requestAnimationFrame(() => view.setDesign(S.design, S.color, true));
    fullTimer = window.setTimeout(() => view.setDesign(S.design, S.color), 220);
  }
  function changed(designChanged: boolean) {
    if (M && designChanged) sanitizeDesign(S.design);
    // a lamp holder seat must lie on the bed: the print orientation follows it
    const rf = requiredFlip(S.design); if (rf !== null && S.slice.flip !== rf) { S.slice.flip = rf; view.flip = rf; }
    persist(); snapshot();
    if (designChanged) liveMesh();
    if (result) { stale = true; }
    if (S.step === 'motion') previewSoon();
    renderEstimate(); renderViewBar(); updateTop();
  }

  // ───────── live line preview in the Motion step (coarse slice, ~180 layers, no physics)
  let preview: GenResult | null = null, previewTimer = 0, pathStep: State['step'] | null = null;
  const curPath = () => (S.step === 'motion' ? preview : S.step === 'slice' ? result : null);
  function previewNow() {
    clearTimeout(previewTimer);
    const lh = S.slice.layerHeight, H = S.design.height, plh = Math.max(lh, H / 180);
    preview = slice(S.design, { ...S.slice, layerHeight: plh, firstLayerHeight: Math.max(S.slice.firstLayerHeight, plh), reachLayerHeight: lh }, S.zones, brushOf, S.rules);
    if (S.step !== 'motion') return;
    view.ruleColors = S.rules.map((r) => (r.enabled ? r.color : ''));
    view.flip = S.slice.flip; view.style = 'lines'; view.colorBy = 'rules';
    view.setToolpath(preview, [S.slice.bedX, S.slice.bedY], null);
    view.setVisibility(showModel, showToolpath);
    renderLayerBar();
  }
  function previewSoon() { clearTimeout(previewTimer); previewTimer = window.setTimeout(previewNow, 250); }
  /** Put the right thing in the 3D view for the current step. */
  function syncPath() {
    if (pathStep === S.step) return;
    pathStep = S.step;
    view.maxLayer = Infinity;
    if (S.step === 'design') { showModel = true; showToolpath = false; view.setToolpath(null, [0, 0]); }
    else if (S.step === 'motion') { showModel = false; showToolpath = true; previewNow(); }
    else { view.style = S.pathStyle; view.colorBy = S.colorBy; view.flip = S.slice.flip; view.ruleColors = S.rules.map((r) => r.color); view.setToolpath(result, [S.slice.bedX, S.slice.bedY], sim); showToolpath = !!result; showModel = !result; }
    view.setVisibility(showModel, showToolpath);
  }

  let sliceWorker: Worker | null = null, sliceSeq = 0;
  const showSlice = (r: GenResult, sm: PrintSim) => {
    result = r; sim = sm;
    stale = false; showToolpath = true;
    view.maxLayer = Infinity; view.flip = S.slice.flip; view.style = S.pathStyle; view.colorBy = S.colorBy; view.ruleColors = S.rules.map((x) => x.color);
    view.setToolpath(result, [S.slice.bedX, S.slice.bedY], sim); pathStep = 'slice';
    view.setVisibility(showModel = false, true);
    renderAll();
  };
  const doSlice = () => {
    staleTag.textContent = 'Slicing…'; staleTag.hidden = false;
    if (opts.worker) {
      const seq = ++sliceSeq;
      sliceWorker ??= opts.worker();
      sliceWorker.onmessage = (e) => {
        if (seq !== sliceSeq) return;
        if (e.data.ok) { const d = e.data; showSlice({ ...d.result, segs: unpackSegs(d.packed), gcode: new TextDecoder().decode(d.gcode), plan: d.plan ? Array.from(d.plan as Float64Array) : undefined }, d.sim); } else { staleTag.textContent = `Slicing failed: ${e.data.error}`; }
      };
      sliceWorker.postMessage(JSON.parse(JSON.stringify({ design: S.design, slice: S.slice, zones: S.zones, rules: S.rules, physics: S.physics })));
      return;
    }
    setTimeout(() => {
      const r = slice(S.design, S.slice, S.zones, brushOf, S.rules);
      showSlice(r, S.slice.evenFlow !== false || S.slice.evenThin !== false ? compensate(r, S.slice, S.physics) : simulate(r, S.slice, S.physics));
    }, 20);
  };


  async function saveOut(b: HTMLButtonElement, name: string, data: Uint8Array) {
    const say = (t: string) => { flash(b, t); if (M) toast(t); };
    if (opts.save) { try { await opts.save(name, data); say(M ? `Saved ${name}` : 'Saved'); } catch (e) { const c = (e as { code?: string })?.code; say(c === 'declined' ? 'Not saved' : 'Saving is not available here'); } return; }
    if (!canDownload) { say('Downloads are blocked here'); return; }
    download(name, new Blob([data as BlobPart]));
  }
  // library: IndexedDB in the web app (room for image reliefs), localStorage otherwise
  let libCache: Saved[] | null = null;
  const libGet = async (): Promise<Saved[]> => {
    if (libCache) return libCache;
    if (opts.storage) { let l = await opts.storage.get<Saved[]>(LIB); if (!l) { l = lsArr<Saved>(LIB); if (l.length) await opts.storage.set(LIB, l); } libCache = l; }
    else libCache = lsArr<Saved>(LIB);
    return libCache;
  };
  const libSet = async (l: Saved[]) => { libCache = l; if (opts.storage) await opts.storage.set(LIB, l); else ls.set(LIB, l); };
  // ───────── top bar behaviour
  saveB.onclick = async () => {
    const lib = await libGet();
    const id = (S.design as Design & { _id?: string })._id ?? Math.random().toString(36).slice(2, 10);
    (S.design as Design & { _id?: string })._id = id;
    const entry: Saved = { id, name: S.design.name, design: structuredClone(S.design), zones: structuredClone(S.zones), rules: structuredClone(S.rules), at: Date.now() };
    await libSet([entry, ...lib.filter((x) => x.id !== id)].slice(0, opts.storage ? 500 : 60));
    flash(saveB, 'Saved'); if (M) toast(`Saved “${S.design.name}” to the library`);
  };
  surpriseB.onclick = () => { const name = S.design.name, paint = S.design.paint; S.design = surprise(S.design.family); S.design.name = name; if (paint) S.design.paint = paint; changed(true); renderAll(); };
  themeB.onclick = () => { const dark = !(root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches)); S.theme = dark ? 'dark' : 'light'; root.dataset.theme = S.theme; persist(); view.setTheme(dark); };
  exportB.onclick = () => {
    if (M) closeExport();
    exportB.disabled = true; const label = M ? 'Download' : 'Export model (STL)'; exportB.lastChild!.textContent = M ? 'Preparing…' : 'Preparing STL…';
    const work = M
      ? view.exportFile(JSON.parse(JSON.stringify(S.design)), S.fmt, fileBase(), S.design.family === 'coaster' ? S.scope : 'all', S.detail, true).then((f) => { if (!isCadFormat(S.fmt) && f.data.length > 100 * 1048576) toast(`${f.name} is ${Math.round(f.data.length / 1048576)} MB: slicers may be slow. Choose Fast detail for a lighter file.`); return saveOut(exportB, f.name, f.data); })
      : view.exportStl(JSON.parse(JSON.stringify(S.design))).then((stl) => saveOut(exportB, `${fileBase()}.stl`, new Uint8Array(stl)));
    void work.catch((e) => { const m = /cancelled/i.test(String((e as Error).message)) ? 'Export cancelled' : `Export failed: ${String((e as Error).message)}`; flash(exportB, m); if (M) toast(m); })
      .finally(() => { exportB.disabled = false; setTimeout(() => { exportB.textContent = ''; exportB.append(icon('export'), label ?? 'Download'); }, 1500); });
  };
  topExport.onclick = () => { if (M) { openExport(); return; } S.rail = 'studio'; renderAll(); right.scrollTo?.({ top: right.scrollHeight, behavior: 'smooth' }); exportB.focus(); };
  const fileBase = () => (M ? exportName(S.design, S.design.family === 'coaster' ? S.scope : 'all') + (!isCadFormat(S.fmt) && S.detail !== 'standard' ? `-${S.detail}` : '') : slug(S.design.name) + (isStandPart(S.design) ? '-stand' : ''));
  nameIn.oninput = () => { S.design.name = nameIn.value || 'Untitled piece'; persist(); };
  const onKey = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (M && mod && (k === 's' || k === 'e' || k === '0')) { e.preventDefault(); if (k === 's') saveB.click(); else if (k === 'e') openExport(); else view.fit(); return; }
    if (M && e.key === 'Escape' && !exportDlg.hidden) { closeExport(); return; }
    const tag = (e.target as HTMLElement).tagName; if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (M && mod && k === 'y') { e.preventDefault(); redo(); }
  };
  window.addEventListener('keydown', onKey);

  function updateTop() {
    undoB.disabled = !past.length; redoB.disabled = !future.length;
    if (document.activeElement !== nameIn) nameIn.value = S.design.name;
    if (!steps.childElementCount) for (const [id, label, ic] of [['design', 'Design', 'design'], ['motion', M ? 'G-code' : 'Motion', 'motion']] as const) {
      const b = h('button', { role: 'tab', class: 'mxs-step', 'data-step': id }, icon(ic, 16), h('span', {}, label), h('i', { class: 'mxs-dot', title: 'Changed since last slice', hidden: true }));
      b.onclick = () => { S.step = id; S.rail = 'studio'; renderAll(); };
      steps.append(b);
    }
    // flat plates (coasters, keychains) have no nozzle path here: export the mesh and slice it in your slicer
    const flat = S.design.family === 'coaster' || S.design.family === 'keychain';
    if (flat && S.step !== 'design') S.step = 'design';
    steps.hidden = sliceTopB.hidden = printerBox.hidden = flat;
    sliceTopB.classList.toggle('on', S.step === 'slice');
    sliceTopB.classList.toggle('mxs-stale-dot', !!(result && stale));
    for (const b of steps.querySelectorAll<HTMLButtonElement>('.mxs-step')) {
      const on = b.dataset.step === S.step; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on));
      (b.querySelector('.mxs-dot') as HTMLElement).hidden = !(b.dataset.step === 'slice' && result && stale);
    }
    surpriseB.hidden = S.step !== 'design';
  }

  // ───────── rail
  function renderRail() {
    rail.innerHTML = '';
    const item = (id: State['rail'], ic: string, label: string) => { const b = h('button', { class: `mxs-rail-i${S.rail === id ? ' on' : ''}` }, icon(ic, 17), h('span', {}, label)); b.onclick = () => { S.rail = id; renderAll(); }; return b; };
    rail.append(item('studio', 'studio', M ? 'Modeller' : 'Studio'), item('library', 'library', 'Library'), ...(M ? [] : [item('printers', 'printer', 'Printers')]), h('div', { class: 'mxs-grow' }), item('help', 'help', 'Help'));
  }

  // ───────── left strip: families (design) / motion library (motion) / layers summary (slice)
  let libQuery = '';
  function renderStrip() {
    strip.innerHTML = '';
    strip.className = `mxs-strip mxs-strip-${S.step}`;
    if (S.step === 'design') {
      for (const f of FAMS) {
        const b = h('button', { class: `mxs-fam${S.design.family === f.id ? ' on' : ''}`, title: f.hint }, icon(f.id, 20), h('span', {}, f.name));
        b.onclick = () => { if (S.design.family === f.id) return; const name = S.design.name, pal = S.design.paint?.palette; S.design = defaultDesign(f.id as Family); S.design.name = name; if (M && pal) S.design.paint = { palette: [...pal], regions: S.design.paint?.regions ?? [] }; changed(true); renderAll(); };
        strip.append(b);
      }
      return;
    }
    if (S.step === 'motion') {
      const zone = S.zones.find((z) => z.id === S.activeZone) ?? null;
      const rule = S.rules.find((r) => r.id === S.activeRule) ?? null;
      const target = S.motionTab === 'body' ? rule : zone;
      const curId = S.motionTab === 'body' ? rule?.brushId : zone?.brushId;
      const search = h('input', { type: 'search', class: 'mxs-search', placeholder: 'Search motions…', 'aria-label': 'Search motions', value: libQuery }) as HTMLInputElement;
      const list = h('div', { class: 'mxs-lib' });
      const pick = (b: MotionBrush) => {
        if (S.motionTab === 'body') {
          let r = S.rules.find((x) => x.id === S.activeRule);
          if (!r) { r = newRule(S.rules.length + 1); S.rules.push(r); S.activeRule = r.id; }
          r.brushId = b.id;
        } else {
          const z = S.zones.find((x) => x.id === S.activeZone);
          if (z) z.brushId = b.id; else { const nz = newZone(b.id); S.zones.push(nz); S.activeZone = nz.id; }
        }
        changed(false); renderStrip(); renderPanel(); paintRules();
      };
      const fill = () => {
        list.innerHTML = '';
        const q = libQuery.toLowerCase();
        const cats = [...new Set(PRESETS.map((b) => b.category ?? 'Other'))];
        for (const c of cats) {
          const items = PRESETS.filter((b) => (b.category ?? 'Other') === c && (!q || b.name.toLowerCase().includes(q) || (b.description ?? '').toLowerCase().includes(q) || c.toLowerCase().includes(q)));
          if (!items.length) continue;
          const hasCur = items.some((b) => b.id === curId);
          const open = !!q || (S.libOpen[c] ?? hasCur);
          const det = h('details', { class: 'mxs-libg' }) as HTMLDetailsElement; det.open = open;
          const sumTh = h('canvas', { class: 'mxs-gthumb', width: '48', height: '20' }) as HTMLCanvasElement; drawThumb(sumTh, items[0]);
          det.append(h('summary', {}, sumTh, h('b', {}, c), h('small', {}, String(items.length))));
          det.ontoggle = () => { if (!q) { S.libOpen[c] = det.open; persist(); } if (det.open && !det.dataset.filled) fillGroup(); };
          const fillGroup = () => {
            det.dataset.filled = '1';
            for (const b of items) {
              const th = h('canvas', { class: 'mxs-thumb', width: '120', height: '44' }) as HTMLCanvasElement; drawThumb(th, b);
              const btn = h('button', { class: `mxs-mot${curId === b.id ? ' on' : ''}`, title: b.description ?? '' }, th, h('span', {}, h('b', {}, b.name), h('small', {}, b.description ?? '')));
              btn.onclick = () => pick(b);
              det.append(btn);
            }
          };
          if (open) fillGroup();
          list.append(det);
        }
      };
      search.oninput = () => { libQuery = search.value; fill(); };
      const allB = h('button', { class: 'mxs-linkb' }, 'Collapse all'); allB.onclick = () => { for (const c of new Set(PRESETS.map((b) => b.category ?? 'Other'))) S.libOpen[c] = false; persist(); fill(); };
      strip.append(h('div', { class: 'mxs-strip-head' }, h('b', {}, 'Motions library'), h('small', {}, `${PRESETS.length}`), h('span', { class: 'mxs-grow' }), allB),
        h('p', { class: 'mxs-hint' }, S.motionTab === 'body' ? (target ? `Click a motion to use it in “${(target as Rule).name}”.` : 'Click a motion to start a new selection rule.') : zone ? `Click a motion to use it in zone “${zoneLabel(zone)}”.` : 'Click a motion to add it to the whole piece.'), search, list);
      fill();
      requestAnimationFrame(() => list.querySelector('.mxs-mot.on')?.scrollIntoView({ block: 'center' }));
      return;
    }
    // slice: layer map of zones
    strip.append(h('div', { class: 'mxs-strip-head' }, h('b', {}, 'Layer map')));
    const map = h('div', { class: 'mxs-lmap' });
    const H = S.design.height;
    const order = [...S.zones].reverse();
    for (const z of order) {
      const b = brushOf(z.brushId);
      map.append(h('div', { class: `mxs-lband${z.enabled ? '' : ' off'}`, style: `bottom:${z.from * 100}%;height:${Math.max(1.5, (z.to - z.from) * 100)}%`, title: `${b?.name ?? '?'} ${(z.from * H).toFixed(0)}–${(z.to * H).toFixed(0)} mm` }, h('span', {}, b?.name ?? '?')));
    }
    strip.append(map, h('p', { class: 'mxs-hint' }, S.zones.length ? 'Zones from the Motion step, bottom to top.' : 'No motion zones: plain wall.'));
  }
  const zoneLabel = (z: MotionZone) => `${Math.round(z.from * S.design.height)}–${Math.round(z.to * S.design.height)} mm`;

  // ───────── right panel
  function renderPanel() {
    right.innerHTML = '';
    right.append(h('div', { class: 'mxs-ptitle' }, 'Properties'));
    if (S.step === 'design') designPanel();
    else if (S.step === 'motion') motionPanel();
    else slicePanel();
  }

  // controls
  const row = (label: string, control: HTMLElement, hint?: string) => h('div', { class: 'mxs-row' }, h('label', {}, label), control, hint ? h('small', { class: 'mxs-rhint' }, hint) : null);
  let uid = 0;
  const num = (get: () => number, set: (v: number) => void, min: number, max: number, step: number, unit = '', after?: () => void) => {
    const id = `mxs-n${uid++}`;
    const r = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': unit || 'value' }) as HTMLInputElement;
    const n = h('input', { type: 'number', id, min: String(min), max: String(max), step: String(step) }) as HTMLInputElement;
    r.value = n.value = String(get());
    r.oninput = () => { n.value = r.value; set(+r.value); after?.(); };
    n.onchange = () => { const v = Math.min(max, Math.max(min, +n.value || 0)); n.value = r.value = String(v); set(v); after?.(); };
    return h('div', { class: 'mxs-num' }, r, n, h('span', { class: 'mxs-unit' }, unit));
  };
  const toggle = (get: () => boolean, set: (v: boolean) => void, after?: () => void) => { const i = h('input', { type: 'checkbox', class: 'mxs-switch' }) as HTMLInputElement; i.checked = get(); i.onchange = () => { set(i.checked); after?.(); }; return i; };
  const select = <T extends string>(opts: [T, string][], get: () => T, set: (v: T) => void, after?: () => void) => { const s = h('select', {}, ...opts.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement; s.value = get(); s.onchange = () => { set(s.value as T); after?.(); }; return s; };
  // Progressive disclosure: every section folds; only the essentials start open; your choice is remembered.
  const OPEN_KEY = 'motionex.open.v1';
  const openState: Record<string, boolean> = (() => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}'); } catch { return {}; } })();
  const OPEN_DEFAULT = new Set(['Export', 'Layers', 'Artwork', 'Keychain', 'Shape', 'Plate', 'Border', 'Ring hole', 'Dimensions', 'Palette', 'Colour regions', 'Coaster shape', 'Plates', 'Case', 'Piece profile', 'Lamp fitting', 'Relief / surface', 'Edit', 'Rules', 'Selected rule', 'Change there', 'Motion zones (layer by layer)', 'Zone', 'Output', 'Printer', 'Render']);
  const group = (title: string, ...kids: (HTMLElement | null)[]) => {
    const key = title.split(' · ')[0];
    const d = h('details', { class: 'mxs-group' }) as HTMLDetailsElement;
    d.open = openState[key] ?? OPEN_DEFAULT.has(key);
    const help = h('button', { class: 'mxs-help', title: 'Show tips', 'aria-label': 'Show tips' }, icon('info', 13));
    help.onclick = (e) => { e.preventDefault(); e.stopPropagation(); d.classList.toggle('mxs-showhelp'); if (!d.open) d.open = true; };
    d.append(h('summary', {}, icon('chev', 12), h('h3', {}, title), help));
    addKids(d, ...kids);
    d.ontoggle = () => { openState[key] = d.open; try { localStorage.setItem(OPEN_KEY, JSON.stringify(openState)); } catch { /* blocked */ } };
    return d;
  };
  const seg = <T extends string>(opts: [T, string][], get: () => T, set: (v: T) => void) => {
    const w = h('div', { class: 'mxs-seg' });
    for (const [v, l] of opts) { const b = h('button', { class: get() === v ? 'on' : '' }, l); b.onclick = () => { set(v); }; w.append(b); }
    return w;
  };
  const D = () => S.design;
  /** Every tab: show or hide the overall dimensions (bounding box) in the 3D view. */
  const dimsRow = () => row('Dimensions', toggle(() => view.showDims, (v) => { view.setShowDims(v); try { localStorage.setItem(DIMS_KEY, v ? '1' : '0'); } catch { /* blocked */ } }), 'Overall width × depth × height of the model, drawn in the view.');
  let reliefQuery = '', reliefGroup = '', importText = '', importFont = 'Georgia, serif';
  const importOpts = { soften: 1, lineWidth: 0.012, fillClosed: false };
  const dChange = () => changed(true);

  function coasterShapePanel() {
    const c = D().coaster!;
    const gal = h('div', { class: 'mxs-chips mxs-chips-4' });
    for (const sh of COASTER_SHAPES) {
      const cv = h('canvas', { width: '44', height: '44' }) as HTMLCanvasElement;
      { const g = cv.getContext('2d')!; g.beginPath(); for (let i = 0; i <= 180; i++) { const th = (i / 180) * Math.PI * 2, r = 19 * sectionMul(sh, th); const x = 22 + r * Math.cos(th), y = 22 - r * Math.sin(th); if (i) g.lineTo(x, y); else g.moveTo(x, y); } g.closePath(); g.fillStyle = PAL.f2; g.fill(); g.strokeStyle = PAL.c; g.lineWidth = 1.5; g.stroke(); }
      const b = h('button', { class: `mxs-chip${c.shape === sh.id ? ' on' : ''}` }, cv, h('span', {}, sh.name));
      b.onclick = () => { Object.assign(c, { shape: sh.id, section: sh.section, sides: sh.sides, depth: sh.depth }); dChange(); renderPanel(); };
      gal.append(b);
    }
    const ch = () => dChange();
    right.append(group('Coaster shape', gal,
      c.section !== 'round' ? row('Sides / lobes', num(() => c.sides, (v) => (c.sides = v), 3, 40, 1, '', ch)) : null,
      c.section !== 'round' && c.section !== 'faceted' ? row('Shape depth', num(() => c.depth, (v) => (c.depth = v), 0, 0.5, 0.01, '', ch)) : null));
    right.append(group('Plates',
      row('Size', num(() => c.diameter, (v) => (c.diameter = v), 60, 160, 1, 'mm', ch), 'Across the corners.'),
      row('Thickness', num(() => c.thickness, (v) => (c.thickness = v), 2, 10, 0.2, 'mm', ch)),
      row('How many', num(() => c.count, (v) => (c.count = Math.round(v)), 1, 12, 1, '', ch))));
    right.append(group('Case',
      row('Make a case', toggle(() => c.caseOn, (v) => (c.caseOn = v), () => { ch(); renderPanel(); })),
      c.caseOn ? row('Gap to plates', num(() => c.gap, (v) => (c.gap = v), 0.4, 3, 0.1, 'mm', ch), 'Clearance all round so plates lift out easily.') : null,
      c.caseOn ? row('Wall', num(() => c.wall, (v) => (c.wall = v), 1.2, 6, 0.1, 'mm', ch)) : null,
      c.caseOn ? row('Floor', num(() => c.floor, (v) => (c.floor = v), 1, 5, 0.1, 'mm', ch)) : null,
      c.caseOn ? row('Finger opening', num(() => c.notch, (v) => (c.notch = v), 0, Math.round(c.diameter * 0.8), 1, 'mm', ch), 'Open to the floor so the last coaster lifts out. 0 = none.') : null,
      c.caseOn ? h('p', { class: 'mxs-hint' }, `Case is ${caseHeight(c).toFixed(1)} mm tall: floor + ${c.count} × ${c.thickness} mm plates + 1.5 mm headroom.`) : null));
    right.append(group('Pattern', h('p', { class: 'mxs-hint mxs-keep' }, 'Pick any relief in the Relief tab, then choose Raised, Carved or Cut through. The Nets group has open patterns made for cut-through coasters.')));
  }

  function keychainPanel() {
    const k = D().keychain!, def = keychainSpec(k), ch = () => dChange(), re = () => { dChange(); renderPanel(); };
    for (const key of Object.keys(def) as (keyof typeof def)[]) if (k[key] === undefined && key !== 'map') (k as unknown as Record<string, unknown>)[key] = def[key];   // older saved keychains
    const setArtColour = () => { const r = D().paint?.regions.find((x) => x.id === 'art'); if (r) r.relief = k.mode === 'engraved' ? 'recessed' : 'raised'; };
    const fileIn = h('input', { type: 'file', accept: '.svg,.png,.jpg,.jpeg,.webp,image/*', hidden: true }) as HTMLInputElement, status = h('p', { class: 'mxs-hint mxs-live' });
    const cadText = () => { const why = keychainCadReason(D()); return why ? `Mesh only (no exact STEP): ${why}.` : 'Exact CAD: the STEP export is an editable solid.'; }, cadNote = h('p', { class: 'mxs-hint mxs-keep' }, cadText());
    fileIn.onchange = async () => { const f = fileIn.files?.[0]; if (!f) return; status.textContent = `Reading ${f.name}…`; try { const v = /\.svg$/i.test(f.name) ? await fileToKeyVec(f) : null; k.vec = v ?? undefined; k.map = v ? keyVecToMap(v) : await fileToMap(f, importOpts); k.source = 'image'; re(); } catch (e) { status.textContent = `Could not read ${f.name}: ${String((e as Error)?.message ?? e)}`; } };
    // text keychains: the map is drawn on the page (canvas), never in the mesh worker
    const textArt = () => { const v = textToKeyVec(k.text!, k.font!); k.vec = v ?? undefined; k.map = v ? keyVecToMap(v) : textToMap(k.text!, k.font!, importOpts); };   // exact glyph outlines; the map is drawn from them so preview = CAD
    const useText = () => { if (k.text!.trim()) textArt(); else { k.map = undefined; k.vec = undefined; } ch(); cadNote.textContent = cadText(); };
    const up = h('button', { class: 'mxs-btn mxs-wide' }, icon('export'), 'Upload SVG or picture…'); up.onclick = () => fileIn.click();
    const txt = h('input', { type: 'text', value: k.text ?? '', placeholder: 'Name or text', 'aria-label': 'Keychain text', maxlength: '40' }) as HTMLInputElement;
    let tt = 0; txt.oninput = () => { k.text = txt.value; clearTimeout(tt); tt = window.setTimeout(useText, 250); };
    const src = k.source === 'text';
    if (src && (!k.map || !k.vec) && k.text) textArt();
    right.append(group('Artwork',
      row('Make from', seg<'image' | 'text'>([['text', 'Text'], ['image', 'Image / SVG']], () => k.source!, (v) => { k.source = v; if (v === 'text') useText(); else { k.map = undefined; k.vec = undefined; ch(); } renderPanel(); })),
      src ? row('Text', txt) : null,
      src ? row('Font', select<string>([['system-ui, sans-serif', 'Sans (Roboto)'], ['Georgia, serif', 'Serif (Lora)'], ['"Courier New", monospace', 'Mono'], ['"Brush Script MT", cursive', 'Script (Pacifico)'], ['Impact, sans-serif', 'Bold (Anton)']], () => k.font!, (v) => { k.font = v; useText(); })) : null,
      !src ? fileIn : null, !src && k.map ? mapPreview(k.map) : null, !src ? up : null, status,
      !src ? row('Invert', toggle(() => k.invert, (v) => (k.invert = v), re)) : null,
      row('Style', seg<ArtMode>([['raised', 'Raised'], ['engraved', 'Engraved'], ['cut', 'Cut out']], () => k.mode!, (v) => { k.mode = v; setArtColour(); re(); })),
      k.mode === 'cut' ? h('p', { class: 'mxs-hint mxs-keep' }, 'Cut through: closed letter centres (O, A, R…) fall out. Use a stencil font or Raised / Engraved to keep them.') : null,
      h('p', { class: 'mxs-hint' }, src ? 'Letters are drawn from the bundled fonts.' : 'Dark parts become the artwork (use Invert for light ones). SVG drawings keep exact outlines.'), cadNote));
    // shape gallery, grouped by category; each chip draws the real outline
    const ico = (id: string) => {
      const c = h('canvas', { width: '40', height: '32', class: 'mxs-kshape' }) as HTMLCanvasElement, g = c.getContext('2d')!, o = id === 'outline' ? null : shapeOutline(id, undefined, undefined, 0);
      g.fillStyle = PAL.f2; g.strokeStyle = PAL.c; g.lineWidth = 1.2; g.beginPath();
      if (o) { for (let i = 0; i < o.length; i += 2) { const x = 20 + o[i] * 14, y = 16 - o[i + 1] * 12; if (i) g.lineTo(x, y); else g.moveTo(x, y); } g.closePath(); }
      else if (id === 'circle') g.arc(20, 16, 12, 0, Math.PI * 2);
      else if (id === 'outline') { g.setLineDash([3, 2]); g.roundRect(6, 4, 28, 24, 9); }
      else g.roundRect(6, 6, 28, 20, id === 'capsule' ? 10 : 4);
      g.fill(); g.stroke(); return c;
    };
    const gal = h('div', { class: 'mxs-kgal' });
    for (const cat of ['Follow the artwork', ...KEY_SHAPE_CATS]) {
      const list = cat === 'Follow the artwork' ? [{ id: 'outline', name: 'Outline' }] : KEY_SHAPES.filter((x) => x.cat === cat);
      const grid = h('div', { class: 'mxs-chips mxs-chips-4' });
      for (const sh of list) { const b = h('button', { class: `mxs-chip mxs-kchip${k.backing === sh.id ? ' on' : ''}`, title: sh.name }, ico(sh.id), h('span', {}, sh.name)); b.onclick = () => { k.backing = sh.id; k.shapeN = 0; k.shapeR = 0; re(); }; grid.append(b); }
      gal.append(h('div', { class: 'mxs-cat' }, cat), grid);
    }
    const ks = keyShape(k.backing);
    right.append(group(`Shape · ${ks?.name ?? 'Outline'}`, gal,
      ks?.n ? row(ks.n[3], num(() => k.shapeN || ks.n![0], (v) => (k.shapeN = v), ks.n[1], ks.n[2], 1, '', ch)) : null,
      ks?.r ? row(ks.r[3], num(() => k.shapeR || ks.r![0], (v) => (k.shapeR = v), ks.r[1], ks.r[2], 0.01, '', ch)) : null,
      ks && ks.id !== 'circle' && ks.id !== 'rect' && ks.id !== 'capsule' ? row('Rotate', num(() => k.shapeRot!, (v) => (k.shapeRot = v), -180, 180, 1, '°', ch)) : null,
      ks?.poly || ks?.sd ? row('Round corners', num(() => k.round!, (v) => (k.round = v), 0, 10, 0.1, 'mm', ch)) : null,
      ks && (ks.n || ks.r || ks.poly || ks.sd) ? h('div', { class: 'mxs-btnrow' }, btn('Reset shape', () => { Object.assign(k, { shapeN: 0, shapeR: 0, shapeRot: 0, round: 0 }); re(); })) : null));
    requestAnimationFrame(() => gal.querySelector('.mxs-kchip.on')?.scrollIntoView({ block: 'nearest' }));
    const fixed = k.backing !== 'outline';
    right.append(group('Plate · size',
      row('Artwork width', num(() => k.width, (v) => (k.width = v), 10, 150, 0.5, 'mm', ch), 'Height follows the artwork’s proportions.'),
      fixed ? row('Plate width', num(() => k.plateW!, (v) => (k.plateW = v), 0, 200, 0.5, 'mm', ch), '0 = artwork + margin.') : null,
      fixed && k.backing !== 'circle' ? row('Plate height', num(() => k.plateH!, (v) => (k.plateH = v), 0, 200, 0.5, 'mm', ch), '0 = artwork + margin.') : null,
      row('Margin', num(() => k.margin!, (v) => (k.margin = v), 0.5, 15, 0.5, 'mm', ch), 'Plate beyond the artwork when sized automatically.'),
      k.backing === 'rect' ? row('Corner radius', num(() => k.corner!, (v) => (k.corner = v), 0, 30, 0.5, 'mm', ch)) : null,
      row('Plate thickness', num(() => k.base, (v) => (k.base = v), 1, 8, 0.2, 'mm', ch)),
      row(k.mode === 'engraved' ? 'Engrave depth' : 'Artwork height', num(() => k.relief, (v) => (k.relief = v), 0, 5, 0.2, 'mm', ch), k.mode === 'engraved' ? 'Kept at least 0.4 mm short of the plate thickness.' : undefined)));
    right.append(group('Border',
      row('Border width', num(() => k.border!, (v) => (k.border = v), 0, 6, 0.2, 'mm', () => { ch(); if ((k.border! > 0) !== !!right.querySelector('[data-bh]')) renderPanel(); }), '0 = no border. A raised rim round the plate (artwork colour when the style is Raised).'),
      k.border! > 0 ? h('div', { 'data-bh': '1' }, row('Border height', num(() => k.borderH!, (v) => (k.borderH = v), 0.2, 4, 0.2, 'mm', ch))) : null));
    right.append(group('Ring hole',
      row('Position', select<HolePos>([['tl', 'Top left'], ['top', 'Top'], ['tr', 'Top right'], ['left', 'Left'], ['right', 'Right'], ['none', 'No hole']], () => k.holePos, (v) => (k.holePos = v), re)),
      k.holePos !== 'none' ? row('Type', seg<HoleKind>([['tab', 'On a tab'], ['inside', 'Inside']], () => k.holeKind!, (v) => { k.holeKind = v; re(); })) : null,
      k.holePos !== 'none' ? row('Hole Ø', num(() => k.hole, (v) => (k.hole = v), 2, 12, 0.5, 'mm', ch)) : null,
      k.holePos !== 'none' ? row('Ring wall', num(() => k.ring!, (v) => (k.ring = v), 1.2, 6, 0.1, 'mm', ch), 'Material round the hole: 2 mm or more for a split ring.') : null));
    const z = keychainSize(k, D().relief), hole = keychainShape(k).hole;
    right.append(group('Dimensions',
      row('Overall', h('b', {}, `${z.w.toFixed(1)} × ${z.h.toFixed(1)} × ${z.t.toFixed(1)} mm`)),
      hole ? row('Hole centre', h('b', {}, `Ø${hole.d} at ${hole.x.toFixed(1)}, ${hole.y.toFixed(1)} mm`), 'From the artwork centre.') : null));
  }

  /** Lamp fitting: how the lamp holder mounts, the bulb that must fit, and the stand of a table shade. */
  function fittingGroup() {
    const d = D(), f = fittingOf(d), F = () => (d.fitting ??= defaultFitting(d.family));
    const redo = () => { dChange(); renderAll(); };
    const showPart = (part: 'piece' | 'stand') => { d.part = part; changed(true); view.setDesign(S.design, S.color, true); view.fit(); renderAll(); };
    const pendant = d.family === 'pendant', onStand = d.family === 'shade' && f.stand !== 'none', holder = holderById(f.holder);
    const kids: (HTMLElement | null)[] = [];
    if (onStand) kids.push(row('Show', seg<'piece' | 'stand'>([['piece', 'Shade'], ['stand', 'Stand']], () => (isStandPart(d) ? 'stand' : 'piece'), showPart), isStandPart(d) ? 'Shown as it prints: deck down, feet up. Slice and export now make the stand.' : 'The shade and its stand are two prints.'));
    kids.push(row(pendant ? 'Hangs by' : 'Holder mount', select<SeatKind>(SEATS.map((x) => [x.id, x.name]), () => f.seat, (v) => { F().seat = v; F().hole = 0; fitOpening(d); }, redo), SEATS.find((x) => x.id === f.seat)?.hint));
    if (f.seat === 'led') kids.push(row('LED tube Ø', num(() => f.ledTube ?? 12, (v) => { F().ledTube = v; fitOpening(d); }, 5, 60, 0.5, 'mm', dChange)), row('Fit clearance', num(() => f.clearance, (v) => { F().clearance = v; }, 0, 1, 0.05, 'mm', dChange)), row('Seat thickness', num(() => f.thickness, (v) => { F().thickness = v; }, 1.2, 6, 0.2, 'mm', dChange)));
    else if (f.seat !== 'none') {
      kids.push(
        row('Lamp holder', select(SEAT_HOLDERS.map((x) => [x.id, x.name] as [string, string]), () => f.holder, (v) => { const ff = F(); ff.holder = v; ff.hole = 0; if (!holderById(v).bulbs.includes(ff.bulb)) ff.bulb = holderById(v).bulbs[0]; fitOpening(d); }, redo)),
        row('Bulb', select(bulbsFor(f.holder).map((b) => [b.id, b.name] as [string, string]), () => f.bulb, (v) => { F().bulb = v; }, redo)),
        row('Show bulb', toggle(() => f.showBulb, (v) => { F().showBulb = v; }, redo)),
        row('Hole Ø', num(() => +holeDia(f).toFixed(1), (v) => { F().hole = v; }, 5, 60, 0.1, 'mm', dChange), f.hole > 0 ? 'Your own size. Set the mount again to return to the holder’s size.' : f.seat === 'ring' ? `${holder.name}: Ø${holder.ringHole} mm + ${f.clearance} mm fit. Measure your holder’s thread and adjust if it differs.` : undefined),
        row('Fit clearance', num(() => f.clearance, (v) => { F().clearance = v; }, 0, 1, 0.05, 'mm', dChange)),
        row('Seat thickness', num(() => f.thickness, (v) => { F().thickness = v; }, 1.2, 6, 0.2, 'mm', dChange), f.seat === 'ring' ? 'What the shade ring clamps: 2–4 mm.' : undefined));
    }
    if (d.family === 'shade') {
      const list = h('div', { class: 'mxs-chips mxs-chips-3' });
      for (const t of STANDS) { const b = h('button', { class: `mxs-chip${f.stand === t.id ? ' on' : ''}`, title: t.blurb }, h('span', {}, t.name)); b.onclick = () => { applyStand(F(), t.id as StandKind); fitOpening(d); showPart(t.id === 'none' ? 'piece' : 'stand'); }; list.append(b); }
      kids.push(h('p', { class: 'mxs-hint' }, 'Stand · what the shade sits on'), list);
      if (onStand) {
        const ped = !!STANDS.find((t) => t.id === f.stand)?.pedestal;
        kids.push(
          row('Build', seg(BUILDS.map((b) => [b.id, b.name] as [string, string]), () => f.build ?? 'standard', (v) => { F().build = v as typeof f.build; dChange(); renderPanel(); }), BUILDS.find((b) => b.id === (f.build ?? 'standard'))?.hint),
          (f.build ?? 'standard') === 'heavy' ? row('Ballast pocket', toggle(() => !!f.ballast, (v) => { F().ballast = v; }, redo)) : null,
          (f.build ?? 'standard') === 'heavy' && f.ballast ? (() => {
            // live: the pocket, its fill weight and the pause height follow the slider as it moves
            const info = () => { const pm = buildStand(d)?.pause; return pm ? `Pocket ${pm.cm3.toFixed(0)} cm³: about ${Math.round(pm.cm3 * BALLAST_FILL.steel)} g steel shot or ${Math.round(pm.cm3 * BALLAST_FILL.sand)} g dry sand. The print pauses at ${pm.z.toFixed(1)} mm: pour it in level, then resume; the printer closes the pocket.` : 'The shade is too small for a ballast pocket.'; };
            const r = row('Pocket depth', num(() => f.ballastDepth ?? BALLAST_DEPTH.def, (v) => { F().ballastDepth = v; }, BALLAST_DEPTH.min, BALLAST_DEPTH.max, 1, 'mm', () => { dChange(); hint.textContent = info(); }), 'x');
            const hint = r.querySelector('.mxs-rhint') as HTMLElement; hint.textContent = info();
            return r;
          })() : null,
          row('Joint', seg<'collar' | 'press'>([['collar', 'Collar'], ['press', 'Press-fit']], () => f.joint ?? 'collar', (v) => { F().joint = v; dChange(); renderPanel(); }), (f.joint ?? 'collar') === 'press' ? 'The spigot is 0.1 mm bigger than the shade’s bore: push the shade on.' : 'The spigot sits 0.3 mm inside the shade’s bore.'),
          row('Shoulder angle', num(() => f.shoulder ?? 45, (v) => { F().shoulder = v; }, 20, 70, 1, '°', dChange), 'Slope of the seat cone from vertical. 45° or less needs no support.'),
          row('Clear height', num(() => f.standHeight, (v) => { F().standHeight = v; }, 30, 250, 1, 'mm', dChange), 'Room under the deck for the holder and cable.'),
          row(ped ? 'Feet' : 'Legs', num(() => f.legs, (v) => { F().legs = v; }, 3, 8, 1, '', dChange)),
          f.stand !== 'drum' && f.stand !== 'hourglass' ? row('Lean', num(() => f.splay, (v) => { F().splay = v; }, 0, 30, 1, '°', dChange)) : null,
          row(ped ? 'Size' : 'Leg thickness', num(() => f.legSize, (v) => { F().legSize = v; }, 6, 30, 0.5, 'mm', dChange)),
          ped || (f.build ?? 'standard') === 'light' ? row(ped ? 'Wall thickness' : 'Wall (hollow legs)', num(() => f.standWall ?? 0, (v) => { F().standWall = v || undefined; }, 0, 10, 0.2, 'mm', dChange), '0 = automatic from the size and build. The pedestal wall, or the wall of hollow (light) legs.') : null);
      }
    }
    if (M && opts.cadWasm) kids.push(h('div', { class: 'mxs-btnrow' }, btn('Connector test piece…', () => openFitDialog(root, view, (name, data) => { void saveOut(exportB, name, data); }, () => root.dataset.theme === 'dark')), ), h('p', { class: 'mxs-hint' }, 'A plug and socket pair for the lamp joint (collar, bayonet, thread, press-fit): print it to test the fit before the lamp.'));
    const warns = fittingWarnings(d), seat = seatOf(d);
    for (const w of warns) kids.push(h('div', { class: 'mxs-est-w' }, w));
    if (seat && Math.min(minInner(d, (seat.z0 + seat.z1) / 2), minInner(d, seat.top ? seat.z0 : seat.z1)) < seatNeed(d) - 0.05) kids.push(h('div', { class: 'mxs-btnrow' }, btn('Widen the opening to fit', () => { fitOpening(d); redo(); })));
    if (seat) kids.push(h('p', { class: 'mxs-hint' }, seat.top ? 'The seat is the flat ring at the top. It prints first, upside down on the bed.' : 'The seat is the flat ring at the bottom, printed first on the bed.'));
    return group('Lamp fitting', ...kids);
  }

  function designPanel() {
    right.append(seg([['shape', 'Shape'], ['relief', 'Relief'], ['look', M ? 'Colours' : 'Appearance'], ...(M ? [['layers', 'Layers'] as ['layers', string]] : [])], () => S.designTab, (v) => { S.designTab = v; renderPanel(); renderTools(); }));
    right.append(dimsRow());
    if (S.designTab === 'shape' && D().family === 'coaster' && D().coaster) { coasterShapePanel(); return; }
    if (S.designTab === 'shape' && D().family === 'keychain' && D().keychain) { keychainPanel(); return; }
    if (S.designTab === 'shape') {
      const editor = profileEditor();
      right.append(group('Piece profile', editor.el,
        h('div', { class: 'mxs-btnrow' },
          btn('All curve', () => { D().smoothing = 0.8; D().profile.forEach((q) => delete q.k); dChange(); editor.draw(); }, D().smoothing > 0.4 && !D().profile.some((q) => q.k)),
          btn('All straight', () => { D().smoothing = 0; D().profile.forEach((q) => delete q.k); dChange(); editor.draw(); }, D().smoothing <= 0.4),
          h('span', { class: 'mxs-grow' }),
          ibtn('plus', 'Add point', () => { editor.addPoint(); }), ibtn('minus', 'Remove point', () => editor.removePoint()),
          ibtn('reset', 'Reset to outline', () => { const o = OUTLINES.find((x) => x.id === D().outline); if (o) { D().profile = structuredClone(o.pts); dChange(); editor.draw(); } })),
        h('p', { class: 'mxs-hint' }, 'Drag the points. Double-click the line to add one.')));
      // outline gallery
      const gal = h('div', { class: 'mxs-gallery' });
      for (const o of OUTLINES.filter((x) => x.families.includes(D().family))) {
        const c = h('canvas', { width: '72', height: '56' }) as HTMLCanvasElement; drawOutline(c, o.pts);
        const b = h('button', { class: `mxs-gi${D().outline === o.id ? ' on' : ''}` }, c, h('span', {}, o.name));
        b.onclick = () => { D().outline = o.id; D().profile = structuredClone(o.pts); if (o.h) D().height = o.h; if (o.d) D().maxDiameter = o.d; if (o.section) D().section = o.section; fitOpening(D()); dChange(); renderPanel(); };
        gal.append(b);
      }
      right.append(group('Outline · seen from the side', gal));
      const secs = h('div', { class: 'mxs-chips' });
      for (const s of SECTIONS) { const b = h('button', { class: `mxs-chip${D().section === s.id ? ' on' : ''}` }, sectionIcon(s.id), h('span', {}, s.name)); b.onclick = () => { D().section = s.id; if (s.id === 'fluted' && D().sides < 12) D().sides = 24; dChange(); renderPanel(); }; secs.append(b); }
      right.append(group('Outline · seen from above', secs,
        D().section !== 'round' ? row('Sides / lobes', num(() => D().sides, (v) => (D().sides = v), 3, 60, 1, '', dChange)) : null,
        D().section !== 'round' && D().section !== 'faceted' ? row('Depth', num(() => D().depth, (v) => (D().depth = v), 0.05, 0.5, 0.01, '', dChange)) : null));
      right.append(group('Size & shape',
        row('Height', num(() => D().height, (v) => (D().height = v), 30, 300, 1, 'mm', dChange)),
        row('Max Ø', num(() => D().maxDiameter, (v) => (D().maxDiameter = v), 30, 260, 1, 'mm', dChange)),
        row('Narrow at top', num(() => D().narrowTop, (v) => (D().narrowTop = v), -0.6, 0.6, 0.01, '', dChange), Math.abs(D().narrowTop) > 0.45 ? 'Strong taper: check the overhang.' : undefined),
        row('Twist', num(() => D().twist, (v) => (D().twist = v), 0, 360, 5, '°', dChange)),
        row('Twist shape', select([['linear', 'Even'], ['s', 'S-curve'], ['wave', 'Back and forth']], () => D().twistShape, (v) => (D().twistShape = v), dChange)),
        row('Wall lines', num(() => Math.max(1, Math.round(D().wall / S.slice.lineWidth)), (v) => (D().wall = Math.round(v) * S.slice.lineWidth), 1, 6, 1, '', dChange), `= ${D().wall.toFixed(2)} mm at ${S.slice.lineWidth} mm lines`),
        row('Wall thickness', num(() => D().wall, (v) => (D().wall = v), S.slice.lineWidth, 8, 0.05, 'mm', dChange), `${wallLines(D(), S.slice)} line${wallLines(D(), S.slice) > 1 ? 's' : ''} per layer`),
        row('Open bottom', toggle(() => D().openBottom, (v) => (D().openBottom = v), dChange))));
      {   // wall thickness along the height, and the base: both change the exact inner surface (CAD, preview and every export follow)
        const d = D(), pts = d.wallProfile ?? [], list = h('div', { class: 'mxs-regions' });
        const setProfile = (p: WallPoint[] | undefined) => { d.wallProfile = p; dChange(); renderPanel(); };
        pts.forEach((p, i) => list.append(h('div', { class: 'mxs-region' },
          row('Height', num(() => Math.round(p.t * 100), (v) => (p.t = v / 100), 0, 100, 1, '%', dChange)),
          row('Thickness', num(() => p.w, (v) => (p.w = v), MIN_WALL, 12, 0.05, 'mm', dChange)),
          ibtn('trash', 'Remove this point', () => { const rest = pts.filter((_, k) => k !== i); setProfile(rest.length ? rest : undefined); }))));
        const w = d.wall, preset = (label: string, p: WallPoint[] | undefined) => { const b = h('button', { class: 'mxs-btn mxs-sm' }, label); b.onclick = () => setProfile(p); return b; };
        const add = h('button', { class: 'mxs-btn mxs-sm' }, icon('plus', 12), 'Add point'); add.onclick = () => { const base = pts.length ? pts : [{ t: 0, w }, { t: 1, w }]; setProfile([...base, { t: 0.5, w: wallAt(d, 0.5) }]); };
        right.append(group('Wall profile', list,
          h('div', { class: 'mxs-btnrow mxs-wrap' }, preset('Even', undefined), preset('Thick base', [{ t: 0, w: w * 2 }, { t: 0.35, w }, { t: 1, w }]), preset('Thick rim', [{ t: 0, w }, { t: 0.7, w }, { t: 1, w: w * 2 }]), preset('Tapered', [{ t: 0, w: w * 1.8 }, { t: 1, w: w * 0.8 }]), add),
          h('p', { class: 'mxs-hint mxs-keep' }, pts.length ? 'Thickness is eased between the points, from the base (0 %) to the rim (100 %). The inner wall is rebuilt as exact CAD.' : 'One thickness everywhere. Use a preset or add points to vary it up the piece.'),
          d.openBottom ? null : row('Base thickness', num(() => floorOf(d), (v) => (d.floorThickness = v), 0.6, Math.max(1, d.height * 0.3), 0.1, 'mm', dChange))));
      }
      if (isLamp(D())) right.append(fittingGroup());
    } else if (S.designTab === 'relief') {
      const rl = D().relief;
      const search = h('input', { type: 'search', class: 'mxs-search', placeholder: `Search ${M ? ALL_RELIEFS.filter((r) => offers(D().family, r.id)).length : ALL_RELIEFS.length} reliefs…`, value: reliefQuery, 'aria-label': 'Search reliefs' }) as HTMLInputElement;
      if (M && reliefGroup && !ALL_RELIEFS.some((r) => r.group === reliefGroup && offers(D().family, r.id))) reliefGroup = '';   // a region with nothing offered for this piece would show an empty list
      const grpSel = select<string>([['', 'All regions & styles'], ...[...new Set(ALL_RELIEFS.filter((r) => !M || offers(D().family, r.id)).map((r) => r.group))].map((g) => [g, g] as [string, string])], () => reliefGroup, (v) => { reliefGroup = v; fillChips(); });
      const chips = h('div', { class: 'mxs-rlist' });
      const fillChips = () => {
        chips.innerHTML = '';
        const q = reliefQuery.toLowerCase();
        const list = ALL_RELIEFS.filter((r) => (!M || offers(D().family, r.id)) && (!reliefGroup || r.group === reliefGroup) && (!q || r.name.toLowerCase().includes(q) || r.group.toLowerCase().includes(q)));
        for (const g of [...new Set(list.map((r) => r.group))]) {
          chips.append(h('div', { class: 'mxs-cat' }, g));
          const grid = h('div', { class: 'mxs-chips mxs-chips-3' });
          for (const r of list.filter((x) => x.group === g)) {
            const b = h('button', { class: `mxs-chip mxs-rchip${rl.kind === r.id ? ' on' : ''}`, title: `${r.name} · ${r.group}${M && !VASE_RELIEFS.includes(r.id) && D().family !== 'coaster' && D().family !== 'keychain' ? ' · mesh only (no STEP)' : ''}` }, reliefIcon(r.id), h('span', {}, r.name));
            b.onclick = () => { const o = D().relief; D().relief = { ...o, kind: r.id, count: r.count, depth: r.depth, rot: undefined, swirl: undefined, spiral: undefined, aspect: undefined, slant: undefined, rowShift: undefined, sharp: undefined, invert: undefined }; sanitizeDesign(D()); dChange(); renderPanel(); };
            grid.append(b);
          }
          chips.append(grid);
        }
        if (!list.length) chips.append(h('p', { class: 'mxs-hint' }, 'No relief matches.'));
      };
      search.oninput = () => { reliefQuery = search.value; fillChips(); };
      fillChips();
      right.append(group('Relief / surface', h('div', { class: 'mxs-inl' }, search, grpSel), chips));
      requestAnimationFrame(() => chips.querySelector('.mxs-rchip.on')?.scrollIntoView({ block: 'nearest' }));
      if (rl.kind !== 'smooth') {
        const custom = !RELIEFS.some((x) => x.id === rl.kind);
        const KC = D().family === 'keychain' ? keychainSpec(D().keychain!) : null, flat = !!D().coaster || !!KC;
        const warpOk = !(M && flat && !warpable(rl));   // imported drawings and sharp-edged patterns are cut as exact outlines: only smooth patterns can be turned, swirled or stretched
        right.append(group(`Edit · ${ALL_RELIEFS.find((x) => x.id === rl.kind)?.name ?? (rl.kind === 'image' ? 'Imported' : rl.kind)}`,
          D().coaster ? row('Relief', seg<'emboss' | 'deboss' | 'through'>([['emboss', 'Raised'], ['deboss', 'Carved'], ...(M && (() => { try { const g = D().relief.kind === 'image' ? null : patternGeo(D().relief.kind, 1, 'x'); return (!!g && g.base > 0.06) || (D().relief.kind !== 'image' && !EXACT_PATTERNS.has(D().relief.kind)); } catch { return false; } })() ? [] : [['through', 'Cut through'] as ['through', string]])], () => D().coaster!.mode, (v) => { D().coaster!.mode = v; dChange(); renderPanel(); })) : null,
          D().coaster ? row('Plain border', num(() => D().coaster!.border, (v) => (D().coaster!.border = v), 0, 20, 0.5, 'mm', dChange)) : null,
          KC ? row('Relief', seg<'raised' | 'carved'>([['raised', 'Raised'], ['carved', 'Carved']], () => KC.patMode, (v) => { D().keychain!.patMode = v; dChange(); renderPanel(); })) : null,
          KC ? row('Plain border', num(() => KC.patBorder, (v) => (D().keychain!.patBorder = v), 0, 15, 0.5, 'mm', dChange), 'Plain plate round the edge, inside any raised border.') : null,
          flat ? null : row('Relief on', seg<'outside' | 'inside' | 'both'>([['outside', 'Outside'], ['inside', 'Inside'], ['both', 'Both']], () => rl.side ?? 'outside', (v) => { rl.side = v; dChange(); renderPanel(); })),
          flat ? null : row('Direction', seg<'raised' | 'carved'>([['raised', 'Raised'], ['carved', 'Carved']], () => (rl.depth < 0 ? 'carved' : 'raised'), (v) => { rl.depth = Math.abs(rl.depth) * (v === 'carved' ? -1 : 1); dChange(); renderPanel(); })),
          row(rl.kind === 'image' || flat ? (flat ? 'Repeats across' : 'Repeats around') : 'Count around', num(() => rl.count, (v) => (rl.count = v), 1, Math.max(2, Math.floor((Math.PI * D().maxDiameter) / (NZ().minFeature * 1.5))), 1, '', dChange), `Up to ${Math.max(2, Math.floor((Math.PI * D().maxDiameter) / (NZ().minFeature * 1.5)))} round this piece with a ${NZ().d} mm nozzle`),
          row('Depth', num(() => rl.depth, (v) => (rl.depth = v), -8, 8, 0.1, 'mm', dChange), Math.abs(rl.depth) > D().wall * 1.5 ? `Deeper than ${(D().wall * 1.5).toFixed(1)} mm thins the wall.` : 'Negative depth carves in.'),
          custom ? row('Edge softness', num(() => rl.edge ?? 0.15, (v) => (rl.edge = v), 0, 1, 0.01, '', dChange), '0 = knife-sharp edges.') : null,
          M && !flat ? row('Spiral', num(() => rl.spiral ?? 0, (v) => (rl.spiral = v || undefined), -3, 3, 0.05, 'turns', dChange), 'Leans the whole pattern into a spiral up the piece.') : null,
          M && flat && warpOk ? row('Rotate', num(() => rl.rot ?? 0, (v) => (rl.rot = v || undefined), -180, 180, 1, '°', dChange)) : null,
          M && flat && warpOk ? row('Swirl', num(() => rl.swirl ?? 0, (v) => (rl.swirl = v || undefined), -45, 45, 0.5, '°/cell', dChange), 'Turns the pattern more the further it is from the centre.') : null,
          custom && warpOk ? row('Cell height', num(() => rl.aspect ?? 1, (v) => (rl.aspect = v), 0.2, 5, 0.05, '×', dChange)) : null,
          custom && warpOk ? row('Slant', num(() => rl.slant ?? 0, (v) => (rl.slant = v), -60, 60, 1, '°', dChange)) : null,
          custom && warpOk ? row('Row offset', num(() => rl.rowShift ?? 0, (v) => (rl.rowShift = v), 0, 1, 0.05, '', dChange)) : null,
          custom ? row('Sharpness', num(() => rl.sharp ?? 1, (v) => (rl.sharp = v), 0.2, 4, 0.05, '', dChange)) : null,
          custom && !(M && rl.kind === 'image') ? row('Invert', toggle(() => !!rl.invert, (v) => (rl.invert = v), dChange)) : null,
          M ? (() => { const b = h('button', { class: 'mxs-btn mxs-reset' }, 'Reset pattern edits') as HTMLButtonElement; b.onclick = () => { Object.assign(rl, { rot: undefined, swirl: undefined, spiral: undefined, aspect: undefined, slant: undefined, rowShift: undefined, sharp: undefined, invert: undefined, edge: undefined, seed: undefined }); dChange(); renderPanel(); }; return b; })() : null,
          NOISE_RELIEFS.has(rl.kind) ? row('Variation', num(() => rl.seed ?? 1, (v) => (rl.seed = v), 1, 99, 1, '', dChange)) : null,
          rl.kind === 'image' && !M ? row('Style', seg<'vector' | 'shades'>([['vector', 'Sharp outline'], ['shades', 'Shades (photo)']], () => (rl.mapVector === false ? 'shades' : 'vector'), (v) => { rl.mapVector = v === 'vector'; dChange(); renderPanel(); })) : null,
          rl.kind === 'image' ? row('Placement', select<'tile' | 'band'>([['tile', 'Tile (square cells)'], ['band', 'Fit the range height']], () => rl.mapMode ?? 'tile', (v) => (rl.mapMode = v), () => { dChange(); renderPanel(); })) : null,
          rl.kind === 'image' && rl.mapMode === 'band' ? row('Repeats up', num(() => rl.tilesUp ?? 1, (v) => (rl.tilesUp = v), 1, 50, 1, '', dChange)) : null,
          flat ? null : h('div', { class: 'mxs-sub' }, h('b', {}, 'Range (where it applies)'),
            row('Start', num(() => rl.start * 100, (v) => (rl.start = v / 100), 0, 100, 1, '%', dChange)),
            row('End', num(() => rl.end * 100, (v) => (rl.end = v / 100), 0, 100, 1, '%', dChange)),
            row('Transition', num(() => rl.transition * 100, (v) => (rl.transition = v / 100), 0, 30, 1, '%', dChange)))));
      }
      // import
      const fileIn = h('input', { type: 'file', accept: M ? '.svg,.dxf' : '.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg,.dxf,image/*', hidden: true }) as HTMLInputElement;
      const status = h('p', { class: 'mxs-hint mxs-live' });
      const useMap = (m: HeightMap, vec?: { loops: import('../cad/curves').Loop[]; notes?: string[] }) => { D().relief = { ...D().relief, kind: 'image', map: m, vec, count: D().relief.kind === 'image' ? D().relief.count : 6, depth: D().relief.kind === 'image' ? D().relief.depth : 1.5, mapMode: D().relief.mapMode ?? 'tile' }; dChange(); renderPanel(); };
      fileIn.onchange = async () => { const f = fileIn.files?.[0]; if (!f) return; status.textContent = `Reading ${f.name}…`; try { const vec = await fileToVector(f); useMap(await fileToMap(f, importOpts), vec ?? undefined); if (vec?.notes?.length) status.textContent = vec.notes.join('. '); else if (vec) status.textContent = `${f.name}: exact outline kept (${vec.loops.length} closed shape${vec.loops.length > 1 ? 's' : ''}).`; else if (/\.(svg|dxf)$/i.test(f.name)) status.textContent = `${f.name}: no closed shapes found: the CAD model needs closed outlines.`; else status.textContent = `${f.name} is a bitmap: it shapes the preview, but an exact CAD model needs an SVG or DXF drawing.`; } catch (e) { status.textContent = `Could not read ${f.name}: ${String((e as Error)?.message ?? e)}`; } };
      const up = h('button', { class: 'mxs-btn mxs-wide' }, icon('export'), 'Upload image, SVG or DXF…'); up.onclick = () => fileIn.click();
      const txt = h('input', { type: 'text', placeholder: 'Text or monogram', value: importText, 'aria-label': 'Relief text' }) as HTMLInputElement; txt.oninput = () => (importText = txt.value);
      const font = select<string>([['Georgia, serif', 'Serif'], ['system-ui, sans-serif', 'Sans'], ['"Courier New", monospace', 'Mono'], ['"Brush Script MT", cursive', 'Script'], ['Impact, sans-serif', 'Bold']], () => importFont, (v) => (importFont = v));
      const useTxt = h('button', { class: 'mxs-btn mxs-sm' }, 'Use text'); useTxt.onclick = () => { if (importText.trim()) { useMap(textToMap(importText, importFont, importOpts), textToVector(importText, importFont) ?? undefined); status.textContent = 'Text kept as exact letter outlines.'; } };
      const prev = rl.kind === 'image' && rl.map ? mapPreview(rl.map) : null;
      right.append(group('Your own relief', fileIn, prev, up, h('div', { class: 'mxs-inl' }, txt, font, useTxt),
        M ? null : row('Soften edges', num(() => importOpts.soften, (v) => (importOpts.soften = v), 0, 8, 0.5, 'px')),
        M ? null : row('DXF line width', num(() => importOpts.lineWidth * 100, (v) => (importOpts.lineWidth = v / 100), 0.2, 6, 0.1, '%')),
        M ? null : row('Fill closed DXF shapes', toggle(() => importOpts.fillClosed, (v) => (importOpts.fillClosed = v))),
        status,
        h('p', { class: 'mxs-hint' }, 'Dark parts are raised (use Invert to carve them). Photos work best with strong contrast; logos and line art give crisp reliefs. Settings above apply to the next import.')));
    } else if (M && S.designTab === 'layers') {
      layersPanel();
    } else if (M) {
      paintPanel();
    } else {
      const c = h('input', { type: 'color', value: S.color, 'aria-label': 'Colour' }) as HTMLInputElement;
      c.oninput = () => { S.color = c.value; persist(); view.setDesign(S.design, S.color); };
      const sw = h('div', { class: 'mxs-swatches' });
      for (const col of ['#ece6dc', '#f7f7f4', '#d8b48a', '#c96f4a', '#8aa58f', '#6b7fa8', '#2e3138', '#e7c9cf']) { const b = h('button', { class: 'mxs-sw', style: `background:${col}`, 'aria-label': col }); b.onclick = () => { S.color = col; c.value = col; persist(); view.setDesign(S.design, S.color); }; sw.append(b); }
      right.append(group('Render', row('Colour', c), sw));
    }
  }
  /** Modeller: one layer per colour, like an image editor. Hide and Lock are saved and every export follows them; Solo only changes the view. */
  const layerView = { solo: 0 };
  function layersPanel() {
    const d = D(), P = d.paint ?? (d.paint = defaultPaint());
    const show = () => view.setLayerView(layerView.solo ? { solo: layerView.solo, hidden: [] } : null);
    const redo = () => { if (paintActive(d)) colourFmt(); changed(true); renderPanel(); renderTools(); };
    const label = (j: number) => P.names?.[j] ?? (j === 0 ? 'Body' : `Colour ${j + 1}`);
    const flip = (key: 'hidden' | 'locked', slot: number) => { const a = P[key] ?? []; P[key] = a.includes(slot) ? a.filter((x) => x !== slot) : [...a, slot]; if (!P[key]!.length) delete P[key]; redo(); };
    // stacking: a layer's regions moved to the end of the list paint over everything else, to the start under everything
    const stack = (slot: number, top: boolean) => { const mine = P.regions.filter((r) => r.slot === slot), rest = P.regions.filter((r) => r.slot !== slot); P.regions = top ? [...rest, ...mine] : [...mine, ...rest]; redo(); };
    const list = h('div', { class: 'mxs-regions' });
    P.palette.forEach((c, i) => {
      const slot = i + 1, n = P.regions.filter((r) => r.slot === slot).length, active = brushSlot === slot, hid = !!P.hidden?.includes(slot), lock = !!P.locked?.includes(slot);
      const name = h('input', { type: 'text', value: label(i), 'aria-label': `Layer ${slot} name`, maxlength: '24' }) as HTMLInputElement;
      name.onchange = () => { (P.names ??= [])[i] = name.value; persist(); };
      const eye = ibtn('eye', hid ? 'Show layer (exports carry it again)' : 'Hide layer: left out of the view and of every export', () => flip('hidden', slot));
      eye.setAttribute('aria-pressed', String(!hid));
      const lk = h('button', { class: `mxs-btn mxs-sm${lock ? ' mxs-accent' : ''}`, title: 'Lock: no other colour paints over this layer, and it cannot be cleared or merged', 'aria-pressed': String(lock) }, lock ? 'Locked' : 'Lock');
      lk.onclick = () => flip('locked', slot);
      const solo = h('button', { class: `mxs-btn mxs-sm${layerView.solo === slot ? ' mxs-accent' : ''}`, title: 'Solo: show only this colour, everything else greyed (view only)', 'aria-pressed': String(layerView.solo === slot) }, 'Solo');
      solo.onclick = () => { layerView.solo = layerView.solo === slot ? 0 : slot; show(); renderPanel(); };
      const pick = h('button', { class: `mxs-btn mxs-sm${active ? ' mxs-accent' : ''}`, title: 'Paint with this layer: the brush, fill and eraser tools use it' }, active ? 'Painting' : 'Paint');
      pick.onclick = () => { brushSlot = slot; renderPanel(); renderTools(); };
      const up = i > 0 && n ? ibtn('chev', 'Bring to front: paints over the other layers', () => stack(slot, true)) : null;
      const down = i > 0 && n ? ibtn('chev', 'Send to back: the other layers paint over it', () => stack(slot, false)) : null;
      if (up) up.style.transform = 'rotate(-90deg)'; if (down) down.style.transform = 'rotate(90deg)';
      const dup = i > 0 && P.palette.length < MAX_COLOURS ? h('button', { class: 'mxs-btn mxs-sm', title: 'Duplicate: a new layer painting the same places, on top' }, 'Duplicate') : null;
      if (dup) dup.onclick = () => { P.palette.push(c); const to = P.palette.length; (P.names ??= [])[to - 1] = `${label(i)} copy`; P.regions.push(...P.regions.filter((r) => r.slot === slot).map((r) => ({ ...structuredClone(r), id: `${r.id}-${to}-${Date.now().toString(36)}`, slot: to }))); brushSlot = to; redo(); };
      const merge = P.palette.length > 1 && !lock ? h('select', { title: 'Merge this layer into another: its regions take that colour and this layer goes', 'aria-label': 'Merge into' }, h('option', { value: '' }, 'Merge into…'), ...P.palette.map((_, j) => (j === i ? null : h('option', { value: String(j + 1) }, label(j))))) as HTMLSelectElement : null;
      if (merge) merge.onchange = () => { const to = +merge.value; if (!to) return; for (const r of P.regions) { if (r.slot === slot) r.slot = to; } removeLayer(slot, to); };
      const clear = i > 0 && !lock ? h('button', { class: 'mxs-btn mxs-sm', title: 'Erase everything painted with this colour (the colour stays)' }, 'Clear') : null;
      if (clear) clear.onclick = () => { P.regions = P.regions.filter((r) => r.slot !== slot); redo(); };
      const del = i > 0 && !lock ? ibtn('trash', 'Delete layer: what it painted goes back to the body colour', () => removeLayer(slot, 1)) : null;
      list.append(h('div', { class: `mxs-region${hid ? ' off' : ''}` }, h('div', { class: 'mxs-region-h' }, h('span', { class: 'mxs-slot', style: `background:${c}` }), name, h('span', { class: 'mxs-grow' }), up, down, eye, del),
        h('div', { class: 'mxs-btnrow mxs-wrap' }, pick, solo, lk, dup, clear, merge), h('p', { class: 'mxs-hint mxs-keep' }, i === 0 ? 'The body: shows wherever nothing else is painted.' : `${n} region${n === 1 ? '' : 's'} paint this colour${hid ? ' (hidden: not exported)' : ''}.`)));
    });
    const removeLayer = (slot: number, to: number) => {
      P.palette.splice(slot - 1, 1); P.names?.splice(slot - 1, 1);
      const map = (s: number) => (s === slot ? Math.max(1, to > slot ? to - 1 : to) : s > slot ? s - 1 : s);
      for (const r of P.regions) r.slot = map(r.slot);
      for (const key of ['hidden', 'locked'] as const) { if (P[key]) { P[key] = [...new Set(P[key]!.filter((s) => s !== slot).map(map))]; if (!P[key]!.length) delete P[key]; } }
      layerView.solo = layerView.solo === slot ? 0 : layerView.solo > slot ? layerView.solo - 1 : layerView.solo;
      brushSlot = Math.min(brushSlot > slot ? brushSlot - 1 : brushSlot, P.palette.length) || 1; show(); redo();
    };
    const hidden = P.hidden?.length ?? 0;
    right.append(group('Layers', list, hidden ? h('p', { class: 'mxs-hint mxs-amber mxs-keep' }, `${hidden} hidden layer${hidden === 1 ? ' is' : 's are'} left out of exports.`) : null,
      h('p', { class: 'mxs-hint mxs-keep' }, 'One layer per colour. Pick a layer, then paint on the model: the paint goes onto that layer. Arrows change which layer is on top. Lock protects a layer; Hide leaves it out of the view and the exports; Solo only greys the rest on screen.')));
  }
  let pendingCad: { p: [number, number, number]; n: [number, number, number]; ox: number; oy: number } | null = null;
  /** Colour (or, on a second click, uncolour) one B-rep face with the active colour. */
  function applyCadFace(id: number) {
    const P = D().paint ?? (D().paint = defaultPaint()); let fr = P.regions[P.regions.length - 1];
    if (fr && fr.kind === 'cadface' && fr.faces!.includes(id)) fr.faces = fr.faces!.filter((x) => x !== id);   // a second click on a face takes it back
    else { if (!fr || fr.kind !== 'cadface' || fr.slot !== brushSlot || !fr.on) { fr = { ...newRegion('cadface', S.design, brushSlot) }; P.regions.push(fr); } fr.faces!.push(id); }
    P.regions = P.regions.filter((x) => x.kind !== 'cadface' || x.faces!.length);
    colourFmt(); changed(true); renderPanel();
  }
  function paintPanel() {
    const d = D(); let P = d.paint;
    if (!P) { P = d.paint = defaultPaint(); P.palette[0] = S.color; }
    const ch = () => { if (paintActive(d)) colourFmt(); changed(true); };
    const redo = () => { ch(); renderPanel(); };
    const pal = h('div', { class: 'mxs-pal' });
    P.palette.forEach((c, i) => {
      const inp = h('input', { type: 'color', value: c, 'aria-label': `Colour ${i + 1}`, title: i === 0 ? 'Body colour (colour 1)' : `Colour ${i + 1}` }) as HTMLInputElement;
      inp.oninput = () => { P.palette[i] = inp.value; if (i === 0) { S.color = inp.value; } ch(); };
      const del = i > 0 ? h('button', { class: 'mxs-ib', title: `Remove colour ${i + 1}`, 'aria-label': `Remove colour ${i + 1}` }, icon('trash', 12)) : null;
      if (del) del.onclick = () => { P.palette.splice(i, 1); for (const r of P.regions) { if (r.slot === i + 1) r.slot = 1; else if (r.slot > i + 1) r.slot--; } redo(); };
      pal.append(h('div', { class: 'mxs-palc' }, h('b', {}, String(i + 1)), inp, del));
    });
    const add = h('button', { class: 'mxs-btn mxs-sm', disabled: P.palette.length >= MAX_COLOURS }, icon('plus', 13), 'Add colour');
    add.onclick = () => { P.palette.push(DEFAULT_PALETTE.find((c) => !P.palette.includes(c)) ?? '#888888'); redo(); };
    const used = slotsUsed(d);
    right.append(group('Palette', pal, h('div', { class: 'mxs-btnrow' }, add),
      h('p', { class: 'mxs-hint mxs-keep' }, 'Colour 1 is the body. Each colour becomes one filament in the 3MF, so it shows up as a colour on the model in Bambu Studio and Orca.'),
      used > 4 ? h('p', { class: 'mxs-hint mxs-amber mxs-keep' }, `${used} colours: a single AMS holds 4, so this print needs more than one AMS or manual changes.`) : null));
    {   // choosing colours: basic swatches, any hex code, the screen eyedropper, and the colours used recently
      const BASIC = ['#ffffff', '#000000', '#7f7f7f', '#e53935', '#fb8c00', '#fdd835', '#43a047', '#00897b', '#1e88e5', '#3949ab', '#8e24aa', '#d81b60', '#6d4c41', '#f4c7a1', '#cfd8dc', '#ece6dc'];
      const REC_KEY = 'motionex.paint.recent', recent = ls.get<string[]>(REC_KEY, []);
      const norm = (v: string) => { const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim()); if (!m) return null; const x = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]; return `#${x.toLowerCase()}`; };
      const use = (raw: string) => {
        const c = norm(raw); if (!c) { toast('Type a colour like #c8452d'); return; }
        let i = P.palette.indexOf(c); if (i < 0) { if (P.palette.length >= MAX_COLOURS) { toast(`${MAX_COLOURS} colours is the most`); return; } P.palette.push(c); i = P.palette.length - 1; }
        brushSlot = i + 1; ls.set(REC_KEY, [c, ...recent.filter((x) => x !== c)].slice(0, 12)); redo(); renderTools();
      };
      const swatches = (list: string[]) => { const w = h('div', { class: 'mxs-slots' }); for (const c of list) { const b = h('button', { class: 'mxs-slot', style: `background:${c}`, title: c, 'aria-label': `Use ${c}` }); b.onclick = () => use(c); w.append(b); } return w; };
      const hex = h('input', { type: 'text', placeholder: '#c8452d', maxlength: '7', 'aria-label': 'Hex colour' }) as HTMLInputElement;
      const addHex = h('button', { class: 'mxs-btn mxs-sm' }, 'Add colour'); addHex.onclick = () => use(hex.value); hex.onkeydown = (e) => { if (e.key === 'Enter') use(hex.value); };
      const ED = (window as unknown as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
      const eye = ED ? h('button', { class: 'mxs-btn mxs-sm', title: 'Pick any colour on the screen' }, 'Eyedropper') : null;
      if (eye) eye.onclick = () => { void new ED!().open().then((r) => use(r.sRGBHex)).catch(() => undefined); };
      right.append(group('Pick colours', h('p', { class: 'mxs-hint mxs-keep' }, 'Basic colours: click to add and paint with it.'), swatches(BASIC), row('Hex code', hex), h('div', { class: 'mxs-btnrow' }, addHex, eye),
        recent.length ? h('p', { class: 'mxs-hint mxs-keep' }, 'Recent') : null, recent.length ? swatches(recent) : null));
    }

    const picker = (get: () => number, set: (v: number) => void) => {
      const w = h('div', { class: 'mxs-slots' });
      P.palette.forEach((c, i) => { const b = h('button', { class: `mxs-slot${get() === i + 1 ? ' on' : ''}`, style: `background:${c}`, title: `Colour ${i + 1}`, 'aria-label': `Colour ${i + 1}` }); b.onclick = () => { set(i + 1); redo(); }; w.append(b); });
      return w;
    };
    const parts: [string, string][] = d.family === 'coaster' && d.coaster ? [['plates', 'All plates'], ...(d.coaster.caseOn ? [['case', 'Case'] as [string, string]] : []), ...Array.from({ length: d.coaster.count }, (_, k) => [`plate-${k + 1}`, `Plate ${k + 1}`] as [string, string])] : [];
    const FACES: [PaintFace, string][] = [['outer', 'Outside wall'], ['inner', 'Inside wall'], ['top', 'Top / rim'], ['bottom', 'Bottom / base']];
    const list = h('div', { class: 'mxs-regions' });
    const TITLE: Record<PaintKind, string> = { band: 'Height band', stripes: 'Stripes', face: 'Face', relief: 'Relief', part: 'Part', brush: 'Brush', fill: 'Fill', cadface: 'CAD face' };
    const unit = d.family === 'coaster' && d.coaster ? d.coaster.thickness : d.height;
    P.regions.forEach((r: PaintRegion, i: number) => {
      const on = toggle(() => r.on, (v) => (r.on = v), ch);
      const move = (dir: number) => { const j = i + dir; if (j < 0 || j >= P.regions.length) return; [P.regions[i], P.regions[j]] = [P.regions[j], P.regions[i]]; redo(); };
      const del = ibtn('trash', 'Delete region', () => { P.regions.splice(i, 1); redo(); });
      const body: (HTMLElement | null)[] = [row('Colour', picker(() => r.slot, (v) => (r.slot = v)))];
      if (r.kind === 'band' || r.kind === 'stripes') {
        const lo = r.kind === 'band' ? 0 : 0;
        body.push(row(r.kind === 'band' ? 'From height' : 'Only from', num(() => r.from ?? lo, (v) => (r.from = v), 0, unit, 0.5, 'mm', ch)), row(r.kind === 'band' ? 'To height' : 'Only to', num(() => r.to ?? unit, (v) => (r.to = v), 0, unit, 0.5, 'mm', ch)));
      }
      if ((r.kind === 'band' || r.kind === 'stripes') && d.family !== 'coaster' && !isStandPart(d)) body.push(row('Which side', select<'both' | 'outer' | 'inner'>([['both', 'Outside and inside'], ['outer', 'Outside only'], ['inner', 'Inside only']], () => r.only ?? 'both', (v) => { if (v === 'both') delete r.only; else r.only = v; }, ch)));
      if (r.kind === 'stripes') body.push(row('Stripes', num(() => r.count ?? 12, (v) => (r.count = Math.round(v)), 1, 96, 1, '', ch)), row('Stripe width', num(() => (r.duty ?? 0.5) * 100, (v) => (r.duty = v / 100), 5, 95, 1, '%', ch)), row('Turn', num(() => r.phase ?? 0, (v) => (r.phase = v), 0, 360, 1, '°', ch)), d.family !== 'coaster' && d.twist ? row('Follow twist', toggle(() => !!r.follow, (v) => (r.follow = v), ch)) : null);
      if ((r.kind === 'band' || r.kind === 'stripes' || r.kind === 'face') && parts.length) body.push(row('Only on', select<string>([['', 'Whole piece'], ...parts], () => r.part ?? '', (v) => { if (v) r.part = v; else delete r.part; }, ch)));
      if (r.kind === 'face') body.push(row('Face', select(FACES, () => r.face ?? 'outer', (v) => (r.face = v), ch)));
      if (r.kind === 'relief') body.push(row('Which part of the relief', select<'raised' | 'recessed'>([['raised', 'Raised'], ['recessed', 'Carved in']], () => r.relief ?? 'raised', (v) => (r.relief = v), ch)));
      if (r.kind === 'cadface') body.push(h('p', { class: 'mxs-hint mxs-keep' }, `${r.faces?.length ?? 0} face${r.faces?.length === 1 ? '' : 's'} of the exact model. Click a face with the CAD face tool; click it again to take its colour away.`));
      if (r.kind === 'fill') body.push(h('p', { class: 'mxs-hint mxs-keep' }, `${r.strokes?.length ?? 0} fill${r.strokes?.length === 1 ? '' : 's'}. Use Fill in the brush tool bar, then click a surface.`));
      if (r.kind === 'brush') body.push(h('p', { class: 'mxs-hint mxs-keep' }, `${r.strokes?.length ?? 0} stroke${r.strokes?.length === 1 ? '' : 's'} painted by hand. Paint more with the brush tool on the model.`));
      if (r.kind === 'part') body.push(row('Part', select(parts, () => r.part ?? 'plates', (v) => (r.part = v), ch)));
      const card = h('div', { class: `mxs-region${r.on ? '' : ' off'}` }, h('div', { class: 'mxs-region-h' }, on, h('b', {}, TITLE[r.kind]), h('span', { class: 'mxs-grow' }), ibtn('chev', 'Move up', () => move(-1)), ibtn('chev', 'Move down', () => move(1)), del), ...body);
      list.append(card);
    });
    const addBtn = (kind: PaintKind, label: string, tip: string) => { const b = h('button', { class: 'mxs-btn mxs-sm', title: tip }, icon('plus', 12), label); b.onclick = () => { if (P.palette.length < 2) P.palette.push(DEFAULT_PALETTE[1]); P.regions.push(newRegion(kind, d, 2 + (P.regions.length % (P.palette.length - 1)))); redo(); }; return b; };
    const brushBtn = h('button', { class: `mxs-btn mxs-sm${S.tool === 'brush' ? ' mxs-accent' : ''}`, title: 'Paint by hand on the model' }, icon('brush', 12), 'Brush'); brushBtn.onclick = () => { S.tool = S.tool === 'brush' ? 'orbit' : 'brush'; if (P.palette.length < 2) { P.palette.push(DEFAULT_PALETTE[1]); changed(true); } renderTools(); renderPanel(); };
    const kinds = h('div', { class: 'mxs-btnrow mxs-wrap' }, brushBtn, addBtn('band', 'Height band', 'Colour a band of heights'), addBtn('stripes', 'Stripes', 'Vertical stripes round the piece'), addBtn('face', 'Face', 'Outside, inside, top or bottom'), ...(d.family !== 'shade' || !isStandPart(d) ? [addBtn('relief', 'Relief', 'Colour the raised or carved pattern')] : []), ...(parts.length ? [addBtn('part', 'Part', 'Colour a whole plate or the case')] : []));
    const clear = h('button', { class: 'mxs-btn mxs-sm' }, 'Clear colours'); clear.onclick = () => { P.regions = []; redo(); };
    right.append(group('Colour regions', P.regions.length ? list : h('p', { class: 'mxs-hint mxs-keep' }, 'Nothing painted yet. Add a region: later ones paint over earlier ones.'), kinds, P.regions.length ? h('div', { class: 'mxs-btnrow' }, clear) : null,
      h('p', { class: 'mxs-hint mxs-keep' }, `Heights are in mm from the bottom of the ${d.family === 'coaster' ? 'plate' : 'piece'}. Painting follows the real surface, so stripes, relief and layers stay exact at any detail.`)));
  }

  /** Modeller: file format, what to include, and the download. */
  // ───────── Export: the top-right button opens this: pick the format, then Download
  const exportDlg = h('div', { class: 'mxs-modal', hidden: true, role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Export' });
  root.append(exportDlg);
  exportDlg.onmousedown = (e) => { if (e.target === exportDlg) closeExport(); };
  function closeExport() { exportDlg.hidden = true; topExport.focus(); }
  function openExport() {
    S.rail = 'studio'; renderAll();
    if (S.fmt === '3mf' && !paintActive(D())) S.fmt = 'stl';
    if (S.fmt === 'stl-ascii') S.fmt = 'stl';
    renderExport(); exportDlg.hidden = false; exportB.focus();
  }
  function renderExport() {
    const d = D(), coaster = d.family === 'coaster' && !!d.coaster, painted = paintActive(d);
    const meshOnly = M ? relieflistAllowed(d) : null;   // this relief has no exact CAD: STEP is off
    if (meshOnly && isCadFormat(S.fmt)) S.fmt = 'stl';
    exportDlg.innerHTML = '';
    const fmts = h('div', { class: 'mxs-dlg-fmts' });
    for (const kind of ['cad', 'mesh'] as const) {
      const chips = h('div', { class: 'mxs-chips mxs-chips-3' });
      for (const f of FORMATS.filter((x) => x.kind === kind && x.id !== 'stl-ascii' && (x.id !== '3mf' || painted))) {
        const b = h('button', { class: `mxs-chip${S.fmt === f.id ? ' on' : ''}`, 'aria-pressed': String(S.fmt === f.id) }, h('span', {}, f.label));
        if (meshOnly && kind === 'cad') { (b as HTMLButtonElement).disabled = true; b.title = meshOnly; }
        b.onclick = () => { S.fmt = f.id; persist(); renderExport(); exportB.focus(); }; chips.append(b);
      }
      fmts.append(h('div', { class: 'mxs-dlg-h' }, kind === 'cad' ? 'CAD' : 'Mesh'), chips);
    }
    const detail = isCadFormat(S.fmt) ? null : h('div', { class: 'mxs-chips mxs-chips-3', role: 'group', 'aria-label': 'Detail' });
    if (detail) for (const [id, label] of [['fast', 'Fast'], ['standard', 'Standard'], ['fine', 'Fine']] as const) {
      const b = h('button', { class: `mxs-chip${S.detail === id ? ' on' : ''}`, 'aria-pressed': String(S.detail === id) }, h('span', {}, label));
      b.onclick = () => { S.detail = id; persist(); renderExport(); exportB.focus(); }; detail.append(b);
    }
    const detailHint = { fast: 'Smallest, quickest files (about 10 MB). Best for slicing.', standard: 'Balanced: smooth surfaces, files up to about 40 MB.', fine: 'Smoothest surface. Very large files and a long build for dense reliefs.' }[S.detail];
    const parts = coaster ? select<ExportScope>([['all', d.coaster!.caseOn ? `Whole set (case + ${d.coaster!.count} plates)` : `All ${d.coaster!.count} plates`], ['plate', 'One plate'], ...(d.coaster!.caseOn ? [['case', 'Case only'] as [ExportScope, string]] : [])], () => (d.coaster!.caseOn || S.scope !== 'case' ? S.scope : 'all'), (v) => { S.scope = v; persist(); }) : null;
    const close = h('button', { class: 'mxs-ib mxs-dlg-x', 'aria-label': 'Close' }, icon('x', 14)); close.onclick = closeExport;
    const cancel = h('button', { class: 'mxs-btn' }, 'Cancel'); cancel.onclick = closeExport;
    exportDlg.append(h('div', { class: 'mxs-dlg' },
      h('div', { class: 'mxs-dlg-top' }, h('b', {}, 'Export'), close),
      fmts,
      parts ? h('div', { class: 'mxs-row' }, h('label', {}, 'Include'), parts) : null,
      meshOnly ? h('p', { class: 'mxs-amber mxs-dlg-w' }, `Mesh only: ${meshOnly}. STEP is off for this relief.`) : null,
      detail ? h('div', { class: 'mxs-row' }, h('label', {}, 'Detail'), detail) : null,
      detail ? h('p', { class: 'mxs-muted mxs-dlg-w' }, detailHint) : null,
      painted && isCadFormat(S.fmt) ? h('p', { class: `mxs-hint mxs-dlg-w${stepPaint(d)!.skipped ? ' mxs-amber' : ''}` }, stepPaint(d)!.skipped ? `STEP keeps whole parts, faces, CAD faces, and (vase family) height bands and stripes. ${stepPaint(d)!.skipped} other region${stepPaint(d)!.skipped > 1 ? 's' : ''} (brush, fill, relief, or bands and stripes on coasters) cut across faces: they stay in 3MF, FBX, GLB, DAE, OBJ and PLY.` : 'The colours are kept on the faces and parts of the STEP file.') : null,
      painted && !COLOUR_FMTS.includes(S.fmt) && !isCadFormat(S.fmt) ? h('p', { class: 'mxs-amber mxs-dlg-w' }, 'This format has no colours. Use 3MF (printing), FBX, GLB or DAE (Blender, SketchUp), OBJ or PLY.') : null,
      h('div', { class: 'mxs-dlg-foot' }, cancel, exportB)));
  }
  const btn = (label: string, fn: () => void, on = false) => { const b = h('button', { class: `mxs-btn mxs-sm${on ? ' on' : ''}` }, label); b.onclick = fn; return b; };
  const ibtn = (ic: string, label: string, fn: () => void) => { const b = h('button', { class: 'mxs-ib', title: label, 'aria-label': label }, icon(ic, 14)); b.onclick = fn; return b; };

  /** NexSpiro 'Lines to change' for wall lines: outer wall and inner wall lines from..to of N. */
  function innerRange(get: () => { innerFrom?: number; innerTo?: number }, after: () => void) {
    const N = Math.max(1, wallLines(S.design, S.slice) - 1), L = get();
    const f = h('input', { type: 'number', min: '1', max: String(N), step: '1', value: String(Math.min(N, L.innerFrom ?? 1)), 'aria-label': 'Inner line from' }) as HTMLInputElement;
    const t = h('input', { type: 'number', min: '1', max: String(N), step: '1', value: String(Math.min(N, L.innerTo ?? N)), 'aria-label': 'Inner line to' }) as HTMLInputElement;
    const upd = () => { const a = Math.max(1, Math.min(N, +f.value || 1)), b = Math.max(a, Math.min(N, +t.value || N)); L.innerFrom = a; L.innerTo = b >= N ? 99 : b; after(); };
    f.onchange = t.onchange = upd;
    return h('div', { class: 'mxs-row' }, h('label', {}, 'Inner lines'), h('div', { class: 'mxs-inl mxs-range' }, f, h('span', {}, 'to'), t, h('span', { class: 'mxs-muted' }, `of ${N}`)));
  }
  function linesPicker(get: () => { outer: boolean; inner: boolean; innerFrom: number; innerTo: number }, after: () => void) {
    const L = get(), N = wallLines(S.design, S.slice);
    const box = (label: string, g: () => boolean, set: (v: boolean) => void) => h('label', { class: 'mxs-check' }, toggle(g, set, () => { after(); renderPanel(); }), label);
    return h('div', { class: 'mxs-sub' }, h('b', {}, 'Lines to change'),
      h('div', { class: 'mxs-checks' }, box('Outer wall', () => L.outer, (v) => (L.outer = v)), N > 1 ? box('Inner walls', () => L.inner, (v) => (L.inner = v)) : h('span', { class: 'mxs-muted' }, 'Single-line wall: thicken the wall for inner lines')),
      N > 1 && L.inner ? innerRange(() => L, after) : null);
  }
  function motionPanel() {
    right.append(seg([['body', 'Select & apply'], ['layers', 'By layer']], () => S.motionTab, (v) => { S.motionTab = v; renderAll(); }));
    right.append(dimsRow());
    if (S.motionTab === 'body') { bodyPanel(); return; }
    const H = S.design.height;
    const list = h('div', { class: 'mxs-zones' });
    S.zones.forEach((z, i) => {
      const b = brushOf(z.brushId);
      const th = h('canvas', { class: 'mxs-thumb', width: '96', height: '32' }) as HTMLCanvasElement; if (b) drawThumb(th, b);
      const en = toggle(() => z.enabled, (v) => (z.enabled = v), () => changed(false));
      en.onclick = (e) => e.stopPropagation();
      const item = h('div', { class: `mxs-zone${S.activeZone === z.id ? ' on' : ''}`, role: 'button', tabindex: '0' }, en, th,
        h('span', {}, h('b', {}, b?.name ?? 'Missing motion'), h('small', {}, `${(z.from * H).toFixed(0)}–${(z.to * H).toFixed(0)} mm · ×${z.size}`)),
        ibtn('trash', 'Delete zone', () => { S.zones.splice(i, 1); if (S.activeZone === z.id) S.activeZone = S.zones[0]?.id ?? null; changed(false); renderAll(); }));
      item.onclick = () => { S.activeZone = z.id; renderStrip(); renderPanel(); };
      list.append(item);
    });
    const add = h('button', { class: 'mxs-btn mxs-sm' }, icon('plus', 13), 'Add zone');
    add.onclick = () => {
      const last = S.zones[S.zones.length - 1];
      const from = last ? Math.min(0.95, last.to) : 0;
      if (last && last.to > 0.5 && from >= 0.95) last.to = 0.5;
      const z = newZone(last?.brushId ?? PRESETS[0].id, last ? Math.min(last.to, 0.5) : 0, 1);
      if (last && last.to > z.from) last.to = z.from;
      S.zones.push(z); S.activeZone = z.id; changed(false); renderAll();
    };
    right.append(group('Motion zones (layer by layer)', S.zones.length ? list : h('p', { class: 'mxs-hint mxs-keep' }, 'No motion yet. Pick one from the library on the left, or add a zone.'), h('div', { class: 'mxs-btnrow' }, add),
      h('p', { class: 'mxs-hint' }, 'Each zone is a band of layers with its own motion. Where zones overlap, the upper one in this list wins.')));
    const z = S.zones.find((x) => x.id === S.activeZone);
    if (!z) return;
    const b = brushOf(z.brushId);
    const zc = () => { changed(false); const sm = right.querySelector('.mxs-zone.on small'); if (sm) sm.textContent = `${(z.from * H).toFixed(0)}–${(z.to * H).toFixed(0)} mm · ×${z.size}`; renderStrip(); };
    right.append(group(`Zone · ${b?.name ?? ''}`,
      b ? h('p', { class: 'mxs-picked' }, `${(b.amplitude * z.size).toFixed(2)} mm deep · every ${(b.period_mm * z.spacing).toFixed(1)} mm`) : null,
      row('From', num(() => +(z.from * H).toFixed(1), (v) => (z.from = Math.min(v / H, z.to)), 0, H, 0.2, 'mm', zc)),
      row('To', num(() => +(z.to * H).toFixed(1), (v) => (z.to = Math.max(v / H, z.from)), 0, H, 0.2, 'mm', zc)),
      row('Size', num(() => z.size, (v) => (z.size = v), 0, 4, 0.05, '×', zc)),
      row('Spacing', num(() => z.spacing, (v) => (z.spacing = v), 0.2, 5, 0.05, '×', zc)),
      row('Phase', num(() => z.phase, (v) => (z.phase = v), 0, 360, 5, '°', zc)),
      row('Fade in/out', num(() => z.fade, (v) => (z.fade = v), 0, 20, 0.5, 'mm', zc)),
      linesPicker(() => (z.lines ??= { outer: true, inner: false, innerFrom: 1, innerTo: 99 }), () => { changed(false); previewSoon(); })));
    // layer stacking
    const eff = z.useBrushLayers ? b?.layers ?? null : z.layers;
    const presets = h('div', { class: 'mxs-chips mxs-chips-4' });
    for (const p of STACKS) {
      const on = !z.useBrushLayers && JSON.stringify(z.layers) === JSON.stringify(p.make());
      const pb = h('button', { class: `mxs-chip${on ? ' on' : ''}` }, h('span', {}, p.label));
      pb.onclick = () => { z.useBrushLayers = false; z.layers = p.make(); changed(false); renderPanel(); };
      presets.append(pb);
    }
    const lg = group('Layer stacking',
      row("Use motion's own", toggle(() => z.useBrushLayers, (v) => { z.useBrushLayers = v; if (!v && !z.layers) z.layers = b?.layers ? structuredClone(b.layers) : null; }, () => { changed(false); renderPanel(); })),
      presets, layerGraph(eff, H, S.slice.layerHeight));
    if (!z.useBrushLayers && z.layers) {
      const L = z.layers;
      const lc = () => { changed(false); const g = right.querySelector('.mxs-lgraph') as HTMLCanvasElement | null; if (g) drawLayerGraph(g, L, H, S.slice.layerHeight); };
      addKids(lg, 
        row('Mode', select(MODES, () => L.mode, (v) => (L.mode = v), () => { changed(false); renderPanel(); })),
        row('Shift per step', num(() => L.shift_deg, (v) => (L.shift_deg = v), -180, 180, 1, '°', lc)),
        L.mode === 'wave' || L.mode === 'alternate' ? row('Lag', num(() => L.lag_deg ?? 0, (v) => (L.lag_deg = v), 0, 180, 1, '°', lc)) : null,
        L.mode === 'wave' ? row('Wave shape', select(WAVES, () => L.wave_shape ?? 'sine', (v) => (L.wave_shape = v), lc)) : null,
        row(L.mode === 'wave' ? 'Layers per swing' : 'Layers per step', num(() => L.every, (v) => (L.every = v), 1, 200, 1, '', lc)),
        row('Motion on', num(() => L.band_on, (v) => (L.band_on = v), 0, 200, 1, 'layers', lc)),
        row('Then plain', num(() => L.band_off, (v) => (L.band_off = v), 0, 200, 1, 'layers', lc)),
        row('Cross both ways', toggle(() => !!L.cross, (v) => (L.cross = v), lc)));
    }
    right.append(lg);
  }

  // ───────── body rules (NexSpiro select & apply)
  const lhNow = () => S.slice.layerHeight;
  const activeRule = () => S.rules.find((r) => r.id === S.activeRule) ?? null;
  const ensureRule = () => { let r = activeRule(); if (!r) { r = newRule(S.rules.length + 1); S.rules.push(r); S.activeRule = r.id; renderPanel(); } return r; };
  function paintRules() {
    if (S.step !== 'motion' || S.motionTab !== 'body' || !S.rules.some((r) => r.enabled && r.rects.length)) { view.setHighlight(null); return; }
    const base = hexRgb(S.color);
    const cols = new Map(S.rules.map((r) => [r.id, hexRgb(r.color)]));
    let lastZ = NaN, prep: ReturnType<typeof prepareRules> = [];
    view.setHighlight((z, a, r) => {
      if (z !== lastZ) { lastZ = z; prep = prepareRules(S.rules, z, lhNow()); }
      if (!prep.length) return null;
      let out: [number, number, number] | null = null;
      for (const p of prep) {
        const w = ruleWeight(p, z, a, r); if (w <= 0) continue;
        const c = cols.get(p.rule.id)!, k = w * (p.rule.id === S.activeRule ? 0.9 : 0.55), b: [number, number, number] = out ?? base;
        out = [b[0] + (c[0] - b[0]) * k, b[1] + (c[1] - b[1]) * k, b[2] + (c[2] - b[2]) * k];
      }
      return out;
    });
  }
  let paintRaf = 0;
  const paintSoon = () => { cancelAnimationFrame(paintRaf); paintRaf = requestAnimationFrame(paintRules); };

  // tools in the 3D view
  const toolBar = h('div', { class: 'mxs-tools' });
  const marquee = h('div', { class: 'mxs-marquee' }); marquee.hidden = true;
  const lassoSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); lassoSvg.setAttribute('class', 'mxs-lasso');
  const lassoPath = document.createElementNS('http://www.w3.org/2000/svg', 'polyline'); lassoSvg.append(lassoPath);
  stage.append(toolBar, marquee, lassoSvg);
  const TOOLS: [Tool, string, string][] = [
    ['orbit', 'Orbit', 'Turn the view (left drag). In the other tools, right drag turns.'],
    ['line', 'Line', 'Click a printed line to select the whole line. Alt+click selects just that segment.'],
    ['segment', 'Segment', 'Click to select a short segment of one line.'],
    ['brush', 'Brush', 'Paint over the surface.'],
    ['box', 'Box', 'Drag a box: selects the visible surface inside it.'],
    ['lasso', 'Lasso', 'Draw round an area: selects the visible surface inside it.'],
    ['band', 'Band', 'Drag up or down the piece: selects every line in that height band.'],
  ];
  const COLOUR_FMTS = ['3mf', 'glb', 'dae', 'fbx', 'obj', 'ply'];
  const colourFmt = () => { if (!COLOUR_FMTS.includes(S.fmt)) S.fmt = '3mf'; };   // painting moves the export to a format that keeps colours, unless one already does
  function renderTools() {
    if (M && S.step === 'design') {
      const show = S.rail === 'studio' && (S.designTab === 'look' || S.designTab === 'layers');
      toolBar.hidden = !show;
      const on = show && S.tool === 'brush';
      view.setToolMode(on); view.canvas.style.cursor = on ? 'crosshair' : '';
      if (!show) return;
      toolBar.innerHTML = '';
      const P = S.design.paint ?? defaultPaint();
      for (const [id, label, tip] of [['orbit', 'Orbit', 'Drag to turn the model'], ['brush', 'Brush', 'Paint on the model: drag over it']] as const) {
        const b = h('button', { class: `mxs-tool${S.tool === id ? ' on' : ''}`, title: `${label}: ${tip}`, 'aria-label': label }, icon(id, 16)); b.onclick = () => { S.tool = id; renderTools(); if (S.designTab === 'look') renderPanel(); }; toolBar.append(b);
      }
      if (S.tool === 'brush') {
        if (brushSlot > P.palette.length) brushSlot = Math.min(2, P.palette.length);
        toolBar.append(h('span', { class: 'mxs-tsep' }));
        P.palette.forEach((c, i) => { const b = h('button', { class: `mxs-slot${brushSlot === i + 1 ? ' on' : ''}`, style: `background:${c}`, title: i === 0 ? 'Colour 1: the body colour (paints over to erase)' : `Colour ${i + 1}`, 'aria-label': `Brush colour ${i + 1}` }); b.onclick = () => { brushSlot = i + 1; renderTools(); }; toolBar.append(b); });
        const TOOLS: [PaintTool, string, string][] = [['circle', 'Circle', 'A round dab that follows the surface'], ['sphere', 'Sphere', 'A 3D ball: reaches round edges and corners, never through to the other side of a wall'], ['point', 'Fine point', 'A very small dab for exact detail'], ['height', 'Height range', 'Click to colour a band of the piece'], ['fill', 'Fill', 'Colour a connected area'], ['face', 'CAD face', 'Click a face of the exact model: the whole face takes the colour, and it stays the same face in every export']];
        toolBar.append(h('span', { class: 'mxs-tsep' }));
        for (const [id, label, tip] of TOOLS) { const bt = h('button', { class: `mxs-btn mxs-sm${paintTool === id ? ' mxs-accent' : ''}`, title: tip, 'aria-pressed': String(paintTool === id) }, label); bt.onclick = () => { paintTool = id; if (id === 'face' && !view.actualOn()) view.showActual(); renderTools(); }; toolBar.append(bt); }
        const slider = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, unit: string, shortLabel = '') => {
          const r = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(get()), 'aria-label': label, title: label }) as HTMLInputElement, l = h('span', { class: 'mxs-tlbl' }, `${r.value}${unit}`);
          r.oninput = () => { set(+r.value); l.textContent = `${r.value}${unit}`; }; toolBar.append(h('span', { class: 'mxs-tsep' }), h('span', { class: 'mxs-tlbl' }, shortLabel), r, l);
        };
        if (paintTool === 'circle' || paintTool === 'sphere') {
          slider('Pen size (mm)', 1, 40, 0.5, () => S.brushR, (v) => (S.brushR = v), ' mm', 'Size');
          for (const [id, label, tip] of (S.design.family === 'coaster' ? [] : [['free', 'Free', 'Round dabs'], ['col', 'Vertical', 'Each dab becomes a stripe the full height of the piece'], ['ring', 'Horizontal', 'Each dab becomes a band all the way round']]) as readonly (readonly ['free' | 'col' | 'ring', string, string])[]) { const bt = h('button', { class: `mxs-btn mxs-sm${paintDir === id ? ' mxs-accent' : ''}`, title: tip, 'aria-pressed': String(paintDir === id) }, label); bt.onclick = () => { paintDir = id; renderTools(); }; toolBar.append(bt); }
        }
        if (paintTool === 'height') slider('Height range (mm)', 0.5, Math.max(2, Math.round(S.design.height)), 0.5, () => heightRange, (v) => (heightRange = v), ' mm', 'Range');
        if (paintTool === 'fill') {
          for (const [id, label, tip] of [['edge', 'Edge detection', 'Stops at edges sharper than the angle'], ['same', 'Connected same colour', 'Spreads over every connected surface that has the same colour']] as const) { const bt = h('button', { class: `mxs-btn mxs-sm${fillMode === id ? ' mxs-accent' : ''}`, title: tip, 'aria-pressed': String(fillMode === id) }, label); bt.onclick = () => { fillMode = id; renderTools(); }; toolBar.append(bt); }
          if (fillMode === 'edge') slider('Fill stops at edges sharper than (degrees)', 5, 90, 1, () => fillAngle, (v) => (fillAngle = v), '°', 'Edge');
        }
        {   // gap fill: small patches of one colour take the colour around them (applied to the whole piece, on release)
          const P2 = (S.design.paint ??= defaultPaint()), gl = h('span', { class: 'mxs-tlbl' }, `${P2.gapArea ?? 0} mm²`);
          const gr = h('input', { type: 'range', min: '0', max: '60', step: '1', value: String(P2.gapArea ?? 0), 'aria-label': 'Gap fill: patches smaller than this take the surrounding colour', title: 'Gap fill: patches smaller than this (mm²) take the surrounding colour. 0 = off' }) as HTMLInputElement;
          gr.oninput = () => { gl.textContent = `${gr.value} mm²`; }; gr.onchange = () => { P2.gapArea = +gr.value || undefined; colourFmt(); changed(true); renderPanel(); };
          toolBar.append(h('span', { class: 'mxs-tsep' }), h('span', { class: 'mxs-tlbl' }, 'Gap fill'), gr, gl);
        }
        slider('Section view: cut the near part away to paint the inside', 0, 1, 0.01, () => sectionV, (v) => { sectionV = v; view.setSection(v); }, '', 'Section');
      }
      return;
    }
    const show = S.rail === 'studio' && S.step === 'motion' && S.motionTab === 'body';
    toolBar.hidden = !show;
    view.setToolMode(show && S.tool !== 'orbit');
    view.canvas.style.cursor = show && S.tool !== 'orbit' ? 'crosshair' : '';
    if (!show) return;
    toolBar.innerHTML = '';
    for (const [id, label, tip] of TOOLS) { const b = h('button', { class: `mxs-tool${S.tool === id ? ' on' : ''}`, title: `${label}: ${tip}`, 'aria-label': label }, icon(id, 16)); b.onclick = () => { S.tool = id; renderTools(); }; toolBar.append(b); }
    const er = h('button', { class: `mxs-tool${S.erase ? ' on mxs-erase' : ''}`, title: 'Erase: take away from the selection (or hold Ctrl)', 'aria-label': 'Erase' }, icon('erase', 16)); er.onclick = () => { S.erase = !S.erase; renderTools(); };
    toolBar.append(h('span', { class: 'mxs-tsep' }), er);
    if (S.tool === 'brush' || S.tool === 'segment') {
      const r = h('input', { type: 'range', min: '1', max: '40', step: '0.5', value: String(S.brushR), 'aria-label': 'Brush size', title: 'Brush size (mm)' }) as HTMLInputElement;
      const lbl = h('span', { class: 'mxs-tlbl' }, `${S.brushR} mm`);
      r.oninput = () => { S.brushR = +r.value; lbl.textContent = `${S.brushR} mm`; };
      toolBar.append(h('span', { class: 'mxs-tsep' }), r, lbl);
    }
    const rule = activeRule();
    toolBar.append(h('span', { class: 'mxs-tsep' }), h('span', { class: 'mxs-tlbl' }, rule ? h('i', { class: 'mxs-rdot', style: `background:${rule.color}` }) : '', rule ? rule.name : 'New selection'));
  }
  const ring = (z: number, neg: boolean) => ({ z0: z - lhNow() / 2, z1: z + lhNow() / 2, a0: 0, a1: 1, ...(neg ? { neg } : {}) });
  const dab = (hit: { z: number; a: number; r: number }, R: number, neg: boolean) => { const da = R / (Math.PI * 2 * Math.max(1, hit.r)); return { z0: hit.z - R, z1: hit.z + R, a0: hit.a - da, a1: hit.a + da, ...(neg ? { neg } : {}) }; };
  type LK = 'outer' | 'inner' | 'base' | 'top';
  const kindOf = (k: string): LK => (k === 'inner' ? 'inner' : k === 'base' ? 'base' : k === 'top' ? 'top' : 'outer');
  /** Design-space height of a printed layer. */
  const layerDesignZ = (res: GenResult, layer: number) => (S.slice.flip ? S.design.height - res.layerZ[layer] : res.layerZ[layer]);
  /** What is under the pointer: a printed line when lines are shown, else the model surface. */
  function hitAt(x: number, y: number): { z: number; a: number; r: number; kind?: LK; seg?: number } | null {
    const res = view.toolpath;
    if (view.pathOn && res) {
      const i = view.pickSeg(x, y); if (i < 0) return null;
      const g = res.segs[i], mx = (g.x + g.x0) / 2 - S.slice.bedX / 2, my = (g.y + g.y0) / 2 - S.slice.bedY / 2;
      return { z: layerDesignZ(res, g.layer), a: ((Math.atan2(my, mx) / (Math.PI * 2)) + 1) % 1, r: Math.hypot(mx, my), kind: kindOf(g.kind), seg: i };
    }
    return view.pick(x, y);
  }
  /** First selection of a rule decides which kinds of line it changes (as NexSpiro). */
  function claimKinds(rule: Rule, kinds: Set<LK>, neg: boolean) {
    if (neg || !kinds.size) return;
    if (!rule.rects.some((q) => !q.neg)) rule.lines = { outer: kinds.has('outer'), inner: kinds.has('inner'), base: kinds.has('base'), top: kinds.has('top') };
    else for (const k of kinds) rule.lines[k] = true;
  }
  function segsToRects(idx: number[], neg: boolean) {
    const res = view.toolpath!; const N = 720, byLayer = new Map<number, boolean[]>(); const kinds = new Set<LK>();
    for (const i of idx) {
      const g = res.segs[i]; kinds.add(kindOf(g.kind));
      let cells = byLayer.get(g.layer); if (!cells) { cells = new Array<boolean>(N).fill(false); byLayer.set(g.layer, cells); }
      for (const [x, y] of [[g.x0, g.y0], [g.x, g.y]]) { const a = ((Math.atan2(y - S.slice.bedY / 2, x - S.slice.bedX / 2) / (Math.PI * 2)) + 1) % 1; cells[Math.floor(a * N) % N] = true; }
    }
    // close one-cell gaps so a run of picked segments stays one patch
    for (const cells of byLayer.values()) for (let j = 0; j < N; j++) if (!cells[j] && cells[(j + N - 1) % N] && cells[(j + 1) % N]) cells[j] = true;
    const rows = [...byLayer.entries()].map(([l, cells]) => ({ z: layerDesignZ(res, l), dz: lhNow() / 2, cells }));
    return { rects: rowsToRects(rows, neg), kinds };
  }
  // Modeller brush: drag over the model; dabs show at once, the stroke is stored when you let go
  let mStroke: { region: PaintRegion; stroke: BrushStroke; last: [number, number, number] } | null = null;
  const brushOn = () => M && S.step === 'design' && !toolBar.hidden && S.tool === 'brush';
  const mDab = (e: PointerEvent) => {
    if (!mStroke || view.pinching()) return;
    const hit = view.pickSurface(e.clientX, e.clientY); if (!hit) return;
    const P = S.design.paint!, [x, y, z] = hit.p, r = brushRadius();
    if (mStroke.stroke.p.length && Math.hypot(x - mStroke.last[0], y - mStroke.last[1], z - mStroke.last[2]) < Math.max(0.6, r * 0.3)) return;
    if (mStroke.stroke.part !== hit.part && mStroke.stroke.p.length) { mStroke.region.strokes!.push(mStroke.stroke = { r, part: hit.part, p: [], s: mStroke.stroke.s, v: mStroke.stroke.v }); }
    else if (!mStroke.stroke.p.length) mStroke.stroke.part = hit.part;
    const q = (v: number) => Math.round(v * 100) / 100;
    mStroke.stroke.p.push(q(x), q(y), q(z), q(hit.n[0]), q(hit.n[1]), q(hit.n[2])); mStroke.last = [x, y, z];
    view.dab(hit, r, P.palette[mStroke.region.slot - 1] ?? P.palette[0], !!mStroke.stroke.s, mStroke.stroke.v);
  };
  view.canvas.addEventListener('pointerdown', (e) => {
    if (!brushOn() || e.button !== 0 || !e.isPrimary) return;
    const P = (S.design.paint ??= defaultPaint());
    if (brushSlot > P.palette.length) brushSlot = 1;
    if (paintTool === 'fill') {   // bucket fill: one click stores a seed; every mesh (view, export) floods from it the same way
      const hit = view.pickSurface(e.clientX, e.clientY); if (!hit) return;
      let fr = P.regions[P.regions.length - 1];
      if (!fr || fr.kind !== 'fill' || fr.slot !== brushSlot || !fr.on) { fr = { ...newRegion('fill', S.design, brushSlot) }; P.regions.push(fr); }
      const q = (v: number) => Math.round(v * 100) / 100;
      fr.strokes!.push({ r: fillAngle, part: hit.part, p: [q(hit.p[0]), q(hit.p[1]), q(hit.p[2]), q(hit.n[0]), q(hit.n[1]), q(hit.n[2])], ...(fillMode === 'same' ? { same: true } : {}) });
      colourFmt(); changed(true); renderPanel(); return;
    }
    if (paintTool === 'face') {   // CAD face: a whole B-rep face, the same one in the view and in every export (vase family; the exact model must be showing)
      const hit = view.pickSurface(e.clientX, e.clientY); if (!hit) return;
      const id = view.faceIdOf(hit.tri);
      if (id === null) { pendingCad = { p: hit.p, n: hit.n, ox: hit.ox, oy: hit.oy }; if (!view.actualOn()) view.showActual(); toast('Building the exact model: the face is coloured as soon as it appears. (CAD faces: vase, pendant, shade, bowl, coasters.)'); return; }
      applyCadFace(id); return;
    }
    if (paintTool === 'height') {   // height range: one click colours a band of the piece around the clicked height
      const hit = view.pickSurface(e.clientX, e.clientY); if (!hit) return;
      const H = S.design.family === 'coaster' ? Infinity : S.design.height, z = hit.p[2], band = newRegion('band', S.design, brushSlot);   // a coaster's case is taller than its plates, so the band is not cut off at the plate thickness
      band.from = Math.max(0, Math.round((z - heightRange / 2) * 10) / 10); band.to = Math.min(H, Math.round((z + heightRange / 2) * 10) / 10);
      const only = sideOfHit(S.design, hit.p, hit.n); if (only) band.only = only;   // a click on the outside colours the outside only; the inside keeps its colour
      if (S.design.family === 'coaster') band.part = hit.part.startsWith('plate-') ? 'plates' : hit.part.startsWith('case') ? 'case' : undefined;   // on a set: the plates or the case, not both
      P.regions.push(band);
      colourFmt(); changed(true); renderPanel(); return;
    }
    let region = P.regions[P.regions.length - 1];
    if (!region || region.kind !== 'brush' || region.slot !== brushSlot || !region.on) { region = { ...newRegion('brush', S.design, brushSlot) }; P.regions.push(region); }
    const stroke: BrushStroke = { r: brushRadius(), part: 'piece', p: [], ...(paintTool === 'sphere' ? { s: true } : {}), ...(paintDir !== 'free' ? { v: paintDir } : {}) };
    region.strokes!.push(stroke);
    mStroke = { region, stroke, last: [0, 0, 0] };
    view.canvas.setPointerCapture(e.pointerId); mDab(e);
  });
  view.canvas.addEventListener('pointermove', (e) => { if (mStroke) mDab(e); });
  const endStroke = () => {
    if (!mStroke) return;
    const { region, stroke } = mStroke; mStroke = null;
    if (!stroke.p.length) { region.strokes = region.strokes!.filter((s) => s !== stroke); if (!region.strokes.length) S.design.paint!.regions = S.design.paint!.regions.filter((r) => r !== region); return; }
    colourFmt(); changed(true); renderPanel();
  };
  view.canvas.addEventListener('pointerup', endStroke); view.canvas.addEventListener('pointercancel', endStroke);
  let drag: { tool: Tool; x: number; y: number; neg: boolean; pts: [number, number][]; z0?: number; band?: number; last?: [number, number] } | null = null;
  const cv = view.canvas;
  cv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || toolBar.hidden || S.tool === 'orbit') return;
    const neg = S.erase || e.ctrlKey || e.metaKey;
    const hit = hitAt(e.clientX, e.clientY);
    const rule = ensureRule();
    const tool = S.tool === 'line' && e.altKey ? 'segment' : S.tool;
    const claim = () => { if (hit?.kind) claimKinds(rule, new Set([hit.kind]), neg); };
    if (tool === 'line') { if (hit) { claim(); rule.rects.push(ring(hit.z, neg)); commitSel(); } return; }
    if (tool === 'segment') { if (hit) { claim(); const d = dab(hit, Math.max(1.5, S.brushR / 2), neg); d.z0 = hit.z - lhNow() / 2; d.z1 = hit.z + lhNow() / 2; rule.rects.push(d); commitSel(); } return; }
    cv.setPointerCapture(e.pointerId);
    drag = { tool, x: e.clientX, y: e.clientY, neg, pts: [[e.clientX, e.clientY]] };
    if ((tool === 'brush' || tool === 'band') && hit) claim();
    if (tool === 'brush' && hit) { rule.rects.push(dab(hit, S.brushR, neg)); drag.last = [e.clientX, e.clientY]; paintSoon(); }
    if (tool === 'band' && hit) { drag.z0 = hit.z; rule.rects.push({ z0: hit.z - lhNow() / 2, z1: hit.z + lhNow() / 2, a0: 0, a1: 1, ...(neg ? { neg } : {}) }); drag.band = rule.rects.length - 1; paintSoon(); }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const rule = activeRule(); if (!rule) return;
    if (drag.tool === 'brush') {
      if (drag.last && Math.hypot(e.clientX - drag.last[0], e.clientY - drag.last[1]) < 5) return;
      const hit = hitAt(e.clientX, e.clientY); if (!hit) return;
      rule.rects.push(dab(hit, S.brushR, drag.neg)); drag.last = [e.clientX, e.clientY]; paintSoon();
    } else if (drag.tool === 'band' && drag.band != null && drag.z0 != null) {
      const hit = hitAt(e.clientX, e.clientY); if (!hit) return;
      const r = rule.rects[drag.band]; r.z0 = Math.min(drag.z0, hit.z) - lhNow() / 2; r.z1 = Math.max(drag.z0, hit.z) + lhNow() / 2; paintSoon();
    } else if (drag.tool === 'box') {
      const sr = stage.getBoundingClientRect();
      marquee.hidden = false;
      Object.assign(marquee.style, { left: `${Math.min(drag.x, e.clientX) - sr.left}px`, top: `${Math.min(drag.y, e.clientY) - sr.top}px`, width: `${Math.abs(e.clientX - drag.x)}px`, height: `${Math.abs(e.clientY - drag.y)}px` });
      marquee.classList.toggle('neg', drag.neg);
    } else if (drag.tool === 'lasso') {
      drag.pts.push([e.clientX, e.clientY]);
      const sr = stage.getBoundingClientRect();
      lassoPath.setAttribute('points', drag.pts.map(([x, y]) => `${x - sr.left},${y - sr.top}`).join(' '));
      lassoSvg.classList.add('on'); lassoSvg.classList.toggle('neg', drag.neg);
    }
  });
  cv.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    const rule = activeRule();
    if (rule && d.tool === 'box') {
      marquee.hidden = true;
      const x0 = Math.min(d.x, e.clientX), x1 = Math.max(d.x, e.clientX), y0 = Math.min(d.y, e.clientY), y1 = Math.max(d.y, e.clientY);
      const inBox = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
      if (x1 - x0 > 3 && y1 - y0 > 3) {
        if (view.pathOn) { const q = segsToRects(view.selectSegs(inBox), d.neg); claimKinds(rule, q.kinds, d.neg); rule.rects.push(...q.rects); }
        else rule.rects.push(...rowsToRects(view.selectScreen(inBox), d.neg));
      }
    } else if (rule && d.tool === 'lasso') {
      lassoSvg.classList.remove('on'); lassoPath.setAttribute('points', '');
      if (d.pts.length > 4) {
        const inL = (x: number, y: number) => inPoly(x, y, d.pts);
        if (view.pathOn) { const q = segsToRects(view.selectSegs(inL), d.neg); claimKinds(rule, q.kinds, d.neg); rule.rects.push(...q.rects); }
        else rule.rects.push(...rowsToRects(view.selectScreen(inL), d.neg));
      }
    }
    commitSel();
  });
  function commitSel() { changed(false); paintRules(); renderPanel(); previewSoon(); }

  function showLinesGroup() {
    const v = view.visible;
    const res = preview;
    const count = (k: LK) => (res ? new Set(res.segs.filter((g) => g.kind !== 'travel' && kindOf(g.kind) === k).map((g) => g.layer)).size : 0);
    const box = (k: LK, label: string) => { const n = count(k); return h('label', { class: `mxs-check${n ? '' : ' mxs-dim'}` }, toggle(() => v[k], (on) => view.setKindsVisible({ [k]: on }), () => renderTools()), `${label}`, h('small', { class: 'mxs-muted' }, n ? `${n} layers` : 'none')); };
    const all = h('button', { class: 'mxs-linkb' }, 'All'); all.onclick = () => { view.setKindsVisible({ outer: true, inner: true, base: true, top: true }); renderPanel(); };
    return group('Show lines', h('div', { class: 'mxs-checks mxs-checks-col' }, box('outer', 'Outer wall'), box('inner', 'Inner walls'), box('base', 'Bottom layers'), box('top', 'Top layers'), all),
      h('p', { class: 'mxs-hint' }, 'Hidden lines can’t be picked or brushed, so you can hide the rest and work on one kind at a time. Use the slider under the view to cut down to any layer.'),
      row('Wall thickness', num(() => S.design.wall, (x) => (S.design.wall = x), S.slice.lineWidth, 8, 0.05, 'mm', () => { changed(true); previewNow(); renderPanel(); }), `${wallLines(S.design, S.slice)} line${wallLines(S.design, S.slice) > 1 ? 's' : ''} per layer at ${S.slice.lineWidth} mm`),
      row('Bottom layers', num(() => S.slice.baseLayers, (x) => (S.slice.baseLayers = x), 0, 12, 1, '', () => { changed(false); previewNow(); renderPanel(); })),
      row('Top layers', num(() => S.slice.topLayers ?? 0, (x) => (S.slice.topLayers = x), 0, 12, 1, '', () => { changed(false); previewNow(); renderPanel(); }), 'Closes the top (lids, pendants printed upright).'));
  }
  function bodyPanel() {
    right.append(showLinesGroup());
    const list = h('div', { class: 'mxs-zones' });
    S.rules.forEach((r, i) => {
      const en = toggle(() => r.enabled, (v) => (r.enabled = v), () => { changed(false); paintRules(); });
      en.onclick = (e) => e.stopPropagation();
      const b = r.brushId ? brushOf(r.brushId) : null;
      const what = [b?.name, r.speed != null ? `speed ${r.speed}%` : '', r.flow != null ? `flow ${r.flow}%` : '', r.temp != null ? `${r.temp}°C` : ''].filter(Boolean).join(' · ') || 'nothing to change yet';
      const up = h('button', { class: 'mxs-linkb', disabled: i === 0 }, 'Up'); up.onclick = (e) => { e.stopPropagation(); [S.rules[i - 1], S.rules[i]] = [S.rules[i], S.rules[i - 1]]; changed(false); renderPanel(); paintRules(); };
      const dn = h('button', { class: 'mxs-linkb', disabled: i === S.rules.length - 1 }, 'Down'); dn.onclick = (e) => { e.stopPropagation(); [S.rules[i + 1], S.rules[i]] = [S.rules[i], S.rules[i + 1]]; changed(false); renderPanel(); paintRules(); };
      const del = h('button', { class: 'mxs-linkb' }, 'Delete'); del.onclick = (e) => { e.stopPropagation(); S.rules.splice(i, 1); if (S.activeRule === r.id) S.activeRule = S.rules[0]?.id ?? null; changed(false); renderAll(); paintRules(); };
      const item = h('div', { class: `mxs-zone mxs-rule${S.activeRule === r.id ? ' on' : ''}`, role: 'button', tabindex: '0', style: `--rc:${r.color}` }, en,
        h('span', {}, h('b', {}, r.name), h('small', {}, `${r.rects.filter((q) => !q.neg).length ? `${countSel(r)} · ` : 'no selection · '}${what}`), h('span', { class: 'mxs-rbtns' }, up, dn, del)));
      item.onclick = () => { S.activeRule = r.id; renderStrip(); renderPanel(); paintRules(); renderTools(); };
      list.append(item);
    });
    const add = h('button', { class: 'mxs-btn mxs-sm' }, icon('plus', 13), 'New rule');
    add.onclick = () => { const r = newRule(S.rules.length + 1); S.rules.push(r); S.activeRule = r.id; if (S.tool === 'orbit') S.tool = 'line'; changed(false); renderAll(); };
    right.append(group('Rules', S.rules.length ? list : h('p', { class: 'mxs-hint mxs-keep' }, 'Select parts of the piece with the tools above the view, then choose what changes there. Rules lower in the list win where two set the same thing.'), h('div', { class: 'mxs-btnrow' }, add)));
    const r = activeRule(); if (!r) return;
    const rc = () => { changed(false); const sm = right.querySelector('.mxs-rule.on small'); if (sm) sm.textContent = 'edited'; };
    const rp = () => { rc(); paintSoon(); };
    const name = h('input', { type: 'text', value: r.name, 'aria-label': 'Rule name' }) as HTMLInputElement; name.oninput = () => { r.name = name.value; rc(); };
    const color = h('input', { type: 'color', value: r.color, 'aria-label': 'Selection colour' }) as HTMLInputElement; color.oninput = () => { r.color = color.value; persist(); paintSoon(); };
    const clear = h('button', { class: 'mxs-btn mxs-sm' }, 'Clear'); clear.onclick = () => { r.rects = []; changed(false); paintRules(); renderPanel(); };
    const lineBox = (k: LK, label: string) => h('label', { class: 'mxs-check' }, toggle(() => !!r.lines[k], (v) => (r.lines[k] = v), () => { rp(); previewSoon(); }), label);
    right.append(group('Selected rule',
      row('Name', h('div', { class: 'mxs-inl' }, name, color)),
      row('Selection', h('div', { class: 'mxs-inl' }, h('span', { class: 'mxs-muted' }, r.rects.length ? countSel(r) : 'nothing selected'), clear)),
      h('div', { class: 'mxs-sub' }, h('b', {}, 'Reach up and down'),
        row('Layers above', num(() => r.reachUp, (v) => (r.reachUp = v), 0, 400, 1, 'layers', rp)),
        row('Layers below', num(() => r.reachDown, (v) => (r.reachDown = v), 0, 400, 1, 'layers', rp))),
      h('div', { class: 'mxs-sub' }, h('b', {}, 'Lines to change'), h('div', { class: 'mxs-checks' }, lineBox('outer', 'Outer wall'), lineBox('inner', 'Inner walls'), lineBox('base', 'Bottom layers'), lineBox('top', 'Top layers')),
        r.lines.inner ? innerRange(() => r.lines, () => { rc(); previewSoon(); }) : null,
        row('Wall shape', seg([['all', 'All'], ['curved', 'Curved parts'], ['straight', 'Straight parts']], () => r.wallShape, (v) => { r.wallShape = v; rc(); renderPanel(); })))));
    const opt = (label: string, get: () => number | null, set: (v: number | null) => void, def: number, min: number, max: number, step: number, unit: string) => {
      const on = get() != null;
      const ck = toggle(() => on, (v) => { set(v ? def : null); rc(); renderPanel(); });
      return h('div', { class: `mxs-row mxs-optrow${on ? '' : ' off'}` }, h('label', {}, ck, label), on ? num(() => get() ?? def, (v) => set(v), min, max, step, unit, rc) : h('span', { class: 'mxs-muted' }, 'keep as sliced'));
    };
    const brushSel = select<string>([['', 'None'], ...PRESETS.map((b) => [b.id, `${b.category ?? ''} · ${b.name}`] as [string, string])], () => r.brushId ?? '', (v) => (r.brushId = v || null), () => { rc(); renderStrip(); renderPanel(); });
    const b = r.brushId ? brushOf(r.brushId) : null;
    const ch = group('Change there',
      row('Motion', brushSel),
      b ? row('Size', num(() => r.size, (v) => (r.size = v), 0, 4, 0.05, '×', rc)) : null,
      b ? row('Spacing', num(() => r.spacing, (v) => (r.spacing = v), 0.2, 5, 0.05, '×', rc)) : null,
      b ? row('Phase', num(() => r.phase, (v) => (r.phase = v), 0, 360, 5, '°', rc)) : null,
      b ? row('Stacking', select<string>([['own', "Motion's own"], ...STACKS.map((p) => [p.id, p.label] as [string, string])], () => (r.useBrushLayers ? 'own' : STACKS.find((p) => JSON.stringify(p.make()) === JSON.stringify(r.layers))?.id ?? 'aligned'), (v) => { if (v === 'own') r.useBrushLayers = true; else { r.useBrushLayers = false; r.layers = STACKS.find((p) => p.id === v)!.make(); } }, rc)) : null,
      opt('Speed', () => r.speed, (v) => (r.speed = v), 60, 5, 300, 1, '%'),
      opt('Flow', () => r.flow, (v) => (r.flow = v), 110, 20, 300, 1, '%'),
      opt('Temperature', () => r.temp, (v) => (r.temp = v), S.slice.nozzleTemp, 150, 320, 1, '°C'),
      row('Soft edge', num(() => r.soft, (v) => (r.soft = v), 0, 30, 0.5, 'mm', rp)),
      h('p', { class: 'mxs-hint' }, 'Temperature changes apply per layer (the hotend cannot change within a line). Rules lower in the list win where two set the same.'));
    right.append(ch);
  }
  const countSel = (r: Rule) => { const pos = r.rects.filter((q) => !q.neg), neg = r.rects.length - pos.length; return `${pos.length} patch${pos.length === 1 ? '' : 'es'}${neg ? ` · ${neg} erased` : ''}`; };

  const simBox = h('div', { class: 'mxs-simbox' });
  function renderSimStats() {
    simBox.innerHTML = '';
    if (!sim || !result) return;
    const st = sim.stats, n = result.segs.length || 1;
    const pct = (k: number) => (k / n * 100 < 0.1 && k ? '<0.1' : (k / n * 100).toFixed(1));
    const item = (cls: string, label: string, k: number, mode: ColorBy) => { const b = h('button', { class: `mxs-defect ${cls}`, title: `Show ${label.toLowerCase()} in the view` }, h('i', {}), h('span', {}, label), h('b', {}, k ? `${pct(k)}%` : 'none')); b.onclick = () => { S.colorBy = mode; view.colorBy = mode; view.recolour(); persist(); renderViewBar(); }; return b; };
    simBox.append(h('div', { class: 'mxs-simh' }, h('b', {}, 'As it will print'), h('small', {}, `real time ${fmtTime(st.seconds)} · width ${(st.minRatio * 100).toFixed(0)}–${(st.maxRatio * 100).toFixed(0)}% · sag up to ${st.maxDroop.toFixed(2)} mm`)),
      item('blob', 'Blobs / extra', st.blobs, 'defects'), item('thin', 'Thin lines', st.thin, 'defects'), item('starve', 'Hotend can’t keep up', st.starve, 'defects'), item('sag', 'Sagging lines', st.sag, 'sag'));
  }
  function slicePanel() {
    const s = S.slice, sc = () => changed(false);
    right.append(dimsRow());
    const pname = S.printer ? (S.printer.kind === 'device' ? host?.printers().find((p) => p.id === S.printer!.id)?.name : PRINTERS.find((p) => p.id === S.printer!.id)?.name) ?? '—' : '—';
    const bed = bedOfPrinter();
    const sliceB = h('button', { class: 'mxs-btn mxs-accent mxs-wide' }, icon('slice'), result && !stale ? 'Slice again' : 'Slice');
    sliceB.onclick = doSlice;
    right.append(group('Printer', h('p', { class: 'mxs-picked' }, `${pname} · ${S.printer?.nozzle ?? 0.4} mm nozzle · bed ${bed[0]} × ${bed[1]} × ${bed[2]} mm`),
      row('Spiral vase', toggle(() => s.spiral, (v) => (s.spiral = v), sc), 'One continuous wall, no seam.'),
      (() => {
        const rf = requiredFlip(S.design), t = toggle(() => s.flip, (v) => (s.flip = v), sc);
        if (rf !== null) t.disabled = true;
        return row('Print upside down', t, rf === null ? (S.design.family === 'pendant' ? 'Pendants print best flipped.' : undefined) : isStandPart(S.design) ? 'The stand prints deck down, feet up.' : rf ? 'Fixed: the lamp holder seat prints first, on the bed.' : 'Fixed: the lamp holder seat is at the bottom, on the bed.');
      })()));
    right.append(group('Thickness & layer',
      row('Layer height', num(() => s.layerHeight, (v) => (s.layerHeight = v), NZ().layerMin, NZ().layerMax, 0.01, 'mm', sc), `${NZ().layerMin}–${NZ().layerMax} mm for a ${NZ().d} mm nozzle`),
      row('First layer', num(() => s.firstLayerHeight, (v) => (s.firstLayerHeight = v), NZ().layerMin, NZ().layerMax, 0.01, 'mm', sc)),
      row('Line width', num(() => s.lineWidth, (v) => (s.lineWidth = v), NZ().lineMin, NZ().lineMax, 0.01, 'mm', sc), `${NZ().lineMin}–${NZ().lineMax} mm · beads ${NZ().beadMin}–${NZ().beadMax} mm`),
      row('Bottom layers', num(() => s.baseLayers, (v) => (s.baseLayers = v), 0, 12, 1, '', sc)),
      row('Top layers', num(() => s.topLayers ?? 0, (v) => (s.topLayers = v), 0, 12, 1, '', sc)),
      row('Wall thickness', num(() => S.design.wall, (v) => (S.design.wall = v), S.slice.lineWidth, 8, 0.05, 'mm', () => { changed(true); renderPanel(); }), `${wallLines(S.design, s)} line${wallLines(S.design, s) > 1 ? 's' : ''} per layer${s.spiral && wallLines(S.design, s) > 1 ? ' · spiral vase needs 1 line' : ''}`)));
    right.append(group('Speed & temperature',
      row('Wall speed', num(() => s.speed, (v) => (s.speed = v), 5, 300, 5, 'mm/s', sc)),
      row('First layer', num(() => s.firstLayerSpeed, (v) => (s.firstLayerSpeed = v), 5, 100, 5, 'mm/s', sc)),
      row('Max volumetric', num(() => s.maxVolumetric, (v) => (s.maxVolumetric = v), 2, 40, 0.5, 'mm³/s', sc)),
      row('Flow ratio', num(() => s.flowRatio, (v) => (s.flowRatio = v), 0.8, 1.2, 0.01, '', sc)),
      row('Hotend', num(() => s.nozzleTemp, (v) => (s.nozzleTemp = v), 150, 320, 5, '°C', sc)),
      row('Bed', num(() => s.bedTemp, (v) => (s.bedTemp = v), 0, 120, 5, '°C', sc)),
      row('Fan', num(() => s.fan, (v) => (s.fan = v), 0, 100, 5, '%', sc)),
      row('Retraction', num(() => s.retract, (v) => (s.retract = v), 0, 8, 0.1, 'mm', sc)),
      row('Even out blobs', toggle(() => s.evenFlow !== false, (v) => (s.evenFlow = v), sc), 'Adjusts extrusion per move from the print physics so slow corners don’t blob.'),
      row('Even out thin lines', toggle(() => s.evenThin !== false, (v) => (s.evenThin = v), sc), 'Adds extrusion where melt pressure is still building (after moves, speed-ups) so lines don’t print thin.')));
    const sg = h('textarea', { rows: '4', spellcheck: 'false', 'aria-label': 'Start G-code' }) as HTMLTextAreaElement; sg.value = s.startGcode; sg.oninput = () => { s.startGcode = sg.value; sc(); };
    const eg = h('textarea', { rows: '4', spellcheck: 'false', 'aria-label': 'End G-code' }) as HTMLTextAreaElement; eg.value = s.endGcode; eg.oninput = () => { s.endGcode = eg.value; sc(); };
    const adv = h('details', { class: 'mxs-group mxs-adv' }, h('summary', {}, 'Start / end G-code'), h('label', {}, 'Start'), sg, h('label', {}, 'End'), eg);
    right.append(adv);
    const P = S.physics, pc = () => { persist(); if (result) { sim = simulate(result, S.slice, { ...S.physics, ooze: result.plan ? 0 : S.physics.ooze }, result.plan); view.setToolpath(result, [S.slice.bedX, S.slice.bedY], sim); renderSimStats(); } };
    const phys = h('details', { class: 'mxs-group mxs-adv' }, h('summary', {}, 'Print physics (preview)'),
      h('p', { class: 'mxs-hint' }, 'Used to show the print as it will come out: blobs where the nozzle slows, thin lines where it rushes or the hotend runs out of melt, sag on overhangs, seams. Set from your printer; tune after a test print.'),
      row('Acceleration', num(() => P.accel, (v) => (P.accel = v), 500, 30000, 100, 'mm/s²', pc)),
      row('Corner speed', num(() => P.scv, (v) => (P.scv = v), 1, 20, 0.5, 'mm/s', pc), 'Square corner velocity / junction speed.'),
      row('Pressure lag', num(() => P.lag * 1000, (v) => (P.lag = v / 1000), 0, 120, 1, 'ms', pc), '0 = perfect pressure advance.'),
      row('Hotend melt', num(() => P.hotendFlow, (v) => (P.hotendFlow = v), 2, 60, 0.5, 'mm³/s', pc)),
      row('Sag', num(() => P.sag, (v) => (P.sag = v), 0, 3, 0.05, '×', pc), 'Higher for hot or slow-cooling filament.'),
      row('Ooze at restarts', num(() => P.ooze, (v) => (P.ooze = v), 0, 2, 0.05, 'mm³', pc)),
      (() => { const b = h('button', { class: 'mxs-btn mxs-sm' }, 'Reset to printer'); b.onclick = () => { S.physics = physicsFor(S.slice.printer); pc(); renderPanel(); }; return b; })());
    right.append(phys);
    // output
    const outG = group('Output', sliceB);
    if (result) {
      const r = result.stats;
      outG.append(h('div', { class: 'mxs-metrics' }, ...([['Layers', String(result.layers)], ['Time', fmtTime(r.seconds)], ['Filament', `${(r.filamentMm / 1000).toFixed(1)} m · ${r.grams.toFixed(0)} g`], ['Motion', `${r.maxOffset.toFixed(2)} mm`]] as [string, string][]).map(([k, v]) => h('span', {}, h('small', {}, k), h('b', {}, v)))));
      outG.append(simBox);
      renderSimStats();
      if (result.warnings.length) outG.append(h('div', { class: 'mxs-warn' }, ...result.warnings.map((w) => h('div', {}, w))));
      if (stale) outG.append(h('p', { class: 'mxs-hint mxs-amber' }, 'You changed the piece since this slice. Slice again before printing.'));
      const dl = h('button', { class: 'mxs-btn mxs-wide' }, icon('export'), canDownload || opts.save ? 'Download G-code' : 'Copy G-code');
      dl.onclick = () => { if (!result) return; if (canDownload || opts.save) void saveOut(dl, `${fileBase()}.gcode`, new TextEncoder().encode(result.gcode)); else copy(dl, result.gcode); };
      outG.append(dl, exportB);
      // send to printer
      if (S.printer?.kind === 'device' && host) {
        const p = host.printers().find((x) => x.id === S.printer!.id);
        const prog = h('div', { class: 'mxs-prog' });
        const send = (start: boolean) => async () => {
          if (!result) return;
          try { prog.textContent = 'Uploading…'; await host.send(S.printer!.id, `${fileBase()}.gcode`, result.gcode, start, (f) => (prog.textContent = `Uploading ${Math.round(f * 100)}%`)); prog.textContent = start ? 'Print started.' : 'Uploaded.'; }
          catch (e) { prog.textContent = `Could not send: ${String((e as Error)?.message ?? e)}`; }
        };
        const sp = h('button', { class: 'mxs-btn mxs-accent mxs-wide', disabled: stale || !p || p.state === 'printing' }, icon('send'), 'Send & print'); sp.onclick = send(true);
        const up = h('button', { class: 'mxs-btn mxs-wide', disabled: !p }, 'Upload only'); up.onclick = send(false);
        outG.append(h('div', { class: 'mxs-sendbox' }, h('b', {}, p ? `${p.name} · ${p.state}${p.progress != null && p.state === 'printing' ? ` ${Math.round(p.progress * 100)}%` : ''}` : 'Printer not found'), sp, up, prog));
      } else if (host) {
        const c = h('button', { class: 'mxs-btn mxs-wide' }, icon('printer'), 'Connect a printer to send'); c.onclick = () => openPrinters();
        outG.append(c);
      }
    } else outG.append(h('p', { class: 'mxs-hint mxs-keep' }, 'Nothing is sliced yet. Shape the piece and add motions first; slicing runs only when you press Slice.'));
    right.append(outG);
  }

  function addPrinterForm(setup: PrinterSetup) {
    const f = { name: '', machine: PRINTERS[0].id, kind: 'bbl_lan', host: '', serial: '', accessCode: '', apiKey: '' };
    const kindFor = (m: string) => (m.startsWith('bbl-') ? 'bbl_lan' : 'moonraker');
    const box = h('section', { class: 'mxs-bridge' });
    const fields = h('div', { class: 'mxs-addform' });
    const status = h('p', { class: 'mxs-muted' });
    const input = (key: keyof typeof f, label: string, ph = '', type = 'text') => { const i = h('input', { type, value: f[key], placeholder: ph, 'aria-label': label, spellcheck: 'false' }) as HTMLInputElement; i.oninput = () => (f[key] = i.value); return h('label', { class: 'mxs-field' }, h('span', {}, label), i); };
    const draw = () => {
      fields.innerHTML = '';
      const mSel = select<string>(PRINTERS.map((m) => [m.id, m.name] as [string, string]), () => f.machine, (v) => { f.machine = v; f.kind = kindFor(v); }, draw);
      const kSel = select<string>([['bbl_lan', 'Bambu LAN (access code)'], ['moonraker', 'Klipper / Moonraker'], ['octoprint', 'OctoPrint']], () => f.kind, (v) => (f.kind = v), draw);
      fields.append(h('label', { class: 'mxs-field' }, h('span', {}, 'Machine'), mSel), h('label', { class: 'mxs-field' }, h('span', {}, 'Connection'), kSel), input('name', 'Name', PRINTERS.find((m) => m.id === f.machine)!.name), input('host', 'IP address', '192.168.1.50'));
      if (f.kind === 'bbl_lan') fields.append(input('serial', 'Serial number', 'from the printer: Settings → Device'), input('accessCode', 'Access code', 'Settings → LAN only / WLAN', 'password'));
      if (f.kind === 'octoprint') fields.append(input('apiKey', 'API key', 'OctoPrint → Settings → Application keys', 'password'));
    };
    draw();
    const find = h('button', { class: 'mxs-btn' }, 'Find printers on the network');
    const found = h('div', { class: 'mxs-found' });
    find.onclick = async () => {
      find.textContent = 'Searching (about 6 s)…'; found.innerHTML = '';
      try {
        const list = await setup.discover();
        if (!list.length) found.append(h('p', { class: 'mxs-muted' }, 'Nothing found. Enter the IP address yourself.'));
        for (const x of list) { const b = h('button', { class: 'mxs-btn mxs-sm' }, `${x.name ?? x.host} · ${x.host}`); b.onclick = () => { f.host = x.host; f.kind = x.kind; if (x.serial) f.serial = x.serial; if (x.name) f.name = x.name; if (x.kind === 'moonraker' && f.machine.startsWith('bbl-')) f.machine = 'elegoo-n4max'; draw(); }; found.append(b); }
      } catch (e) { found.append(h('p', { class: 'mxs-warn' }, String((e as Error).message))); }
      find.textContent = 'Find printers on the network';
    };
    const add = h('button', { class: 'mxs-btn mxs-accent' }, icon('plus', 13), 'Add printer');
    add.onclick = async () => {
      if (!f.host) { status.textContent = 'Enter the printer’s IP address.'; return; }
      if (f.kind === 'bbl_lan' && (!f.serial || !f.accessCode)) { status.textContent = 'Bambu printers need the serial number and access code.'; return; }
      status.textContent = 'Adding and connecting…';
      try { await setup.add({ ...f, name: f.name || PRINTERS.find((m) => m.id === f.machine)!.name }); renderPage(); } catch (e) { status.textContent = String((e as Error).message); }
    };
    box.append(h('div', { class: 'mxs-bridge-h' }, icon('plus', 15), h('b', {}, 'Add a printer')), h('div', { class: 'mxs-btnrow' }, find), found, fields, h('div', { class: 'mxs-btnrow' }, add), status);
    return box;
  }
  // ───────── pages (library / printers / help) replace the stage
  function renderPage() {
    page.innerHTML = '';
    if (S.rail === 'library') {
      void libGet().then((lib) => { if (S.rail !== 'library') return; page.innerHTML = '';
      const grid = h('div', { class: 'mxs-cards' });
      for (const f of FAMS) { const b = h('button', { class: 'mxs-card mxs-new' }, icon(f.id, 26), h('b', {}, `New ${f.name.toLowerCase()}`)); b.onclick = () => { S.design = defaultDesign(f.id); S.zones = []; S.rules = []; S.rail = 'studio'; S.step = 'design'; result = null; view.setToolpath(null, [0, 0]); changed(true); renderAll(); }; grid.append(b); }
      for (const p of lib.filter((x) => FAMS.some((f) => f.id === x.design.family))) {
        const c = h('canvas', { width: '120', height: '90' }) as HTMLCanvasElement; drawOutline(c, p.design.profile);
        const open = h('button', { class: 'mxs-btn mxs-sm' }, 'Open'); open.onclick = () => { S.design = structuredClone(p.design); adoptFitting(S.design); S.zones = structuredClone(p.zones); S.rules = structuredClone(p.rules ?? []); S.activeRule = S.rules[0]?.id ?? null; S.activeZone = S.zones[0]?.id ?? null; S.rail = 'studio'; result = null; view.setToolpath(null, [0, 0]); changed(true); renderAll(); };
        const del = h('button', { class: 'mxs-btn mxs-sm' }, 'Delete'); del.onclick = async () => { await libSet((await libGet()).filter((x) => x.id !== p.id)); renderPage(); };
        grid.append(h('div', { class: 'mxs-card' }, c, h('b', {}, p.name), h('small', {}, `${p.design.family} · ${new Date(p.at).toLocaleDateString()}`), h('div', { class: 'mxs-btnrow' }, open, del)));
      }
      const backup = M ? (() => {
        const out = h('button', { class: 'mxs-btn mxs-sm' }, icon('export', 13), 'Back up library');
        out.onclick = async () => { const l = await libGet(); void saveOut(out, `modeller-library-${new Date().toISOString().slice(0, 10)}.json`, new TextEncoder().encode(JSON.stringify({ app: 'modeller', version: 1, pieces: l }))); };
        const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': 'Restore library file' }) as HTMLInputElement;
        const inn = h('button', { class: 'mxs-btn mxs-sm' }, 'Restore from file'); inn.onclick = () => file.click();
        file.onchange = async () => {
          const f = file.files?.[0]; if (!f) return;
          try {
            const j = JSON.parse(await f.text()) as { app?: string; pieces?: Saved[] };
            if ((j.app !== 'modeller' && j.app !== 'motionex-modeller') || !Array.isArray(j.pieces)) throw new Error('not a Modeller backup');
            const have = await libGet(), ids = new Set(j.pieces.map((x) => x.id));
            await libSet([...j.pieces, ...have.filter((x) => !ids.has(x.id))].slice(0, 500)); renderPage();
          } catch { flash(inn, 'Not a Modeller backup'); }
        };
        return h('div', { class: 'mxs-btnrow' }, out, inn, file);
      })() : null;
      page.append(h('h2', {}, 'Library'), h('p', { class: 'mxs-hint' }, M ? 'Pieces are saved in this browser, on this computer, and work offline. Back them up to a file to move them or keep a copy.' : 'Pieces are saved in this browser, on this computer.'), ...(backup ? [backup] : []), grid);
      });
    } else if (S.rail === 'printers') {
      page.append(h('h2', {}, 'Printers'));
      if (!host) { page.append(h('p', { class: 'mxs-hint' }, 'Connecting, sending and controlling printers works in the Motionex desktop app and the Motionex web app with the printer bridge.')); return; }
      const setup = host.setup;
      // bridge (web app)
      if (setup) {
        const br = setup.bridge;
        const card = h('section', { class: 'mxs-bridge' });
        const dot = { ready: 'ok', connecting: 'busy', pairing: 'warn', error: 'err', off: 'warn' }[br.state];
        card.append(h('div', { class: 'mxs-bridge-h' }, h('i', { class: `mxs-sdot ${dot}` }), h('b', {}, 'Printer bridge'),
          h('small', {}, br.state === 'ready' ? `connected to ${br.info?.host ?? 'this computer'} · v${br.info?.version ?? ''}` : br.state === 'connecting' ? 'connecting…' : 'not connected')));
        if (br.state !== 'ready') {
          const url = h('input', { type: 'text', value: br.saved.url, 'aria-label': 'Bridge address', spellcheck: 'false' }) as HTMLInputElement;
          const code = h('input', { type: 'text', value: br.saved.code, placeholder: '6-digit code', inputmode: 'numeric', 'aria-label': 'Pairing code' }) as HTMLInputElement;
          const go = h('button', { class: 'mxs-btn mxs-accent' }, 'Connect');
          go.onclick = async () => { go.textContent = 'Connecting…'; if (await br.connect(url.value.trim(), code.value.trim())) await setup.reload(); renderPage(); };
          addKids(card,
            h('ol', { class: 'mxs-steps-list' },
              h('li', {}, 'Download the bridge: ', (() => { const a = h('a', { href: 'motionex-bridge.cjs', download: 'motionex-bridge.cjs' }, 'motionex-bridge.cjs'); return a; })(), ' (needs ', h('a', { href: 'https://nodejs.org', target: '_blank', rel: 'noopener' }, 'Node.js 18 or newer'), ').'),
              h('li', {}, 'On a computer on the same network as your printers, run ', h('code', {}, 'node motionex-bridge.cjs'), ' and keep that window open.'),
              h('li', {}, 'Type the pairing code it shows here, then Connect. If the browser asks to allow access to devices on your local network, allow it.')),
            h('div', { class: 'mxs-inl mxs-bridge-form' }, h('label', {}, 'Address'), url, h('label', {}, 'Code'), code, go),
            br.error ? h('p', { class: 'mxs-warn' }, br.error) : null);
        } else {
          const off = h('button', { class: 'mxs-btn mxs-sm' }, 'Disconnect'); off.onclick = () => { br.disconnect(); renderPage(); };
          card.append(h('div', { class: 'mxs-btnrow' }, off));
        }
        page.append(card);
      }
      const ps = host.printers();
      const grid = h('div', { class: 'mxs-cards' });
      for (const p of ps) {
        const ctl = (a: 'pause' | 'resume' | 'cancel' | 'connect', ic: string, label: string) => { const b = h('button', { class: 'mxs-btn mxs-sm' }, icon(ic, 13), label); b.onclick = () => void host.control(p.id, a).catch(() => {}); return b; };
        const mach = PRINTERS.find((m) => m.id === p.machine);
        grid.append(h('div', { class: `mxs-card mxs-pcard${S.printer?.id === p.id ? ' on' : ''}` }, icon('printer', 22), h('b', {}, p.name),
          h('small', {}, `${mach?.name ?? ''}${p.address ? ` · ${p.address}` : ''}`),
          h('small', {}, `${p.state}${p.progress != null && p.state === 'printing' ? ` · ${Math.round(p.progress * 100)}%` : ''}${p.detail ? ` · ${p.detail}` : ''}`),
          h('div', { class: 'mxs-btnrow' },
            p.state === 'offline' ? ctl('connect', 'play', 'Connect') : null,
            p.state === 'printing' ? ctl('pause', 'pause', 'Pause') : null,
            p.state === 'paused' ? ctl('resume', 'play', 'Resume') : null,
            p.state === 'printing' || p.state === 'paused' ? ctl('cancel', 'stop', 'Stop') : null,
            ...nozzlesOf('device', p.id, p.name).map((n) => { const b = h('button', { class: 'mxs-btn mxs-sm' }, `Use · ${n} mm`); b.onclick = () => { choosePrinter(`device:${p.id}:${n}`); S.rail = 'studio'; renderAll(); }; return b; }),
            setup ? (() => { const b = h('button', { class: 'mxs-btn mxs-sm', title: 'Remove this printer' }, icon('trash', 13)); b.onclick = async () => { if (confirm(`Remove ${p.name}?`)) { await setup.remove(p.id); renderPage(); } }; return b; })() : null)));
      }
      page.append(ps.length ? grid : h('p', { class: 'mxs-hint' }, setup && setup.bridge.state !== 'ready' ? 'Connect the bridge to see and add printers.' : 'No printers yet.'));
      if (setup && setup.bridge.state === 'ready') page.append(addPrinterForm(setup));
      else if (!setup) { const m = h('button', { class: 'mxs-btn' }, icon('plus', 13), 'Add or manage printers…'); m.onclick = () => host.manage(); page.append(m); }
    } else if (S.rail === 'help') {
      const qa: [string, string][] = M ? [
        ['What is the Modeller?', 'Modeller designs 3D-printable pieces: pick a family (vase, pendant, table shade, bowl, coasters), shape it, add a relief and colours, and download the model as STEP, 3MF, STL and more. It makes models only: no toolpaths, motions or G-code.'],
        ['Which formats?', 'STEP for CAD (exact surfaces), and 3MF, STL binary or text, OBJ, PLY and AMF for meshes. Every file is built at full quality when you press Download or choose File, Export as.'],
        ['Coasters', 'Make a case and N plates. In 3MF, OBJ and AMF each plate and the case are separate objects; in STL and PLY they are one mesh. You can also export one plate or only the case.'],
        ['Lamps', 'Pendants and table shades get a holder seat sized for real lamp holders and bulbs. A table shade also has a stand: switch Part to Stand under Lamp fitting and export it as its own file.'],
        ['Mouse', 'Left drag orbits, right drag pans, wheel zooms. Your work and library are kept in this browser.'],
        ['Keyboard shortcuts', 'Ctrl+S saves to the library. Ctrl+Z undoes, Ctrl+Shift+Z or Ctrl+Y redoes. Ctrl+E goes to the export options. Ctrl+0 fits the view.'],
        ['Menus', 'File: new piece, library, design files and every export format. Edit: undo, redo, surprise me, reset. View: fit, dark mode, hide the side panels, interface size. Move the pointer over anything to read what it does in the bar at the bottom.'],
      ] : [
        ['How does Motionex work?', 'Pick your printer, shape a piece in Design, add motions to bands of layers in Motion, then press Slice. The G-code is written only when you slice.'],
        ['What is a motion zone?', 'A band of layers (from / to height) with one motion from the library, its size, spacing, phase and how layers stack. Zones let a piece change motion as it grows.'],
        ['What does layer stacking do?', 'It shifts each layer’s motion against the one below: Twist climbs round the piece, Bricks offsets every few layers, Wavy snakes, Diamonds crosses both ways, Bands switches the motion on and off.'],
        ['Model or toolpath?', 'The buttons under the view show the model, the sliced toolpath, or both. The toolpath stays until you slice again; a dot on Slice means it is out of date.'],
        ['Mouse', 'Left drag orbits, right drag pans, wheel zooms. Ctrl+Z / Ctrl+Shift+Z undo and redo.'],
        ['Sending to a printer', 'In the desktop app, connect a printer under Printers (Bambu LAN, Klipper, OctoPrint, USB), choose it at the top right, slice, then Send & print.'],
      ];
      page.append(h('h2', {}, 'Help'), ...qa.map(([q, a]) => h('details', { class: 'mxs-qa', ...(q === helpFocus ? { open: true } : {}) }, h('summary', {}, q), h('p', {}, a))));
    }
  }

  // ───────── estimate + view bar + layer bar
  let estOpen = false;
  function renderEstimate() {
    if (M) {
      statusModel.innerHTML = '';
      const d = S.design, e = estimate(d, S.slice.lineWidth, S.slice.layerHeight, S.slice.speed), sz = partSize(d);
      const w = isStandPart(d) ? [] : fittingWarnings(d);
      const kz = d.family === 'keychain' && d.keychain ? keychainSize(d.keychain, d.relief) : null;
      const dims = kz ? `${kz.w.toFixed(1)} × ${kz.h.toFixed(1)} × ${kz.t.toFixed(1)} mm` : d.family === 'coaster' && d.coaster ? `${d.coaster.diameter} × ${d.coaster.diameter} × ${d.coaster.thickness} mm plate` : `${sz.diameter.toFixed(0)} Ø × ${sz.height.toFixed(0)} mm`;
      addKids(statusModel, ...([['Size', dims], ['Material', `≈ ${e.grams.toFixed(0)} g`]] as [string, string][]).map(([k, v]) => h('span', { class: 'mxs-st-pill' }, h('small', {}, k), h('b', {}, v))), ...w.map((t) => h('span', { class: 'mxs-st-w' }, t)));
      return;
    }
    const e = estimate(S.design, S.slice.lineWidth, S.slice.layerHeight, S.slice.speed);
    estCard.innerHTML = '';
    estCard.classList.toggle('open', estOpen);
    const ok = !e.warnings.length;
    const H = partSize(S.design).height, bed = bedOfPrinter();
    if (!isStandPart(S.design)) e.warnings.push(...fittingWarnings(S.design));
    const fits = e.maxDiameter <= Math.min(bed[0], bed[1]) - 4 && H <= bed[2];
    const sliced = result && !stale;
    const pill = h('button', { class: 'mxs-est-pill', title: 'Show estimate details' }, h('i', { class: ok && fits ? 'ok' : 'warn' }), icon('clock', 13), fmtTime(sliced ? result!.stats.seconds : e.seconds), icon('weight', 13), `${(sliced ? result!.stats.grams : e.grams).toFixed(0)} g`);
    pill.onclick = () => { estOpen = !estOpen; renderEstimate(); };
    estCard.append(pill);
    if (!estOpen) return;
    addKids(estCard, h('div', { class: 'mxs-est-h' }, sliced ? 'Estimate · sliced' : 'Estimate · design'),
      ...([['Height', `${H.toFixed(0)} mm`], ['Max Ø', `${e.maxDiameter.toFixed(0)} mm`], ['Time', fmtTime(result && !stale ? result.stats.seconds : e.seconds)], ['Filament', result && !stale ? `${(result.stats.filamentMm / 1000).toFixed(1)} m · ${result.stats.grams.toFixed(0)} g` : `${e.meters.toFixed(1)} m · ${e.grams.toFixed(0)} g`]] as [string, string][]).map(([k, v]) => h('div', { class: 'mxs-est-r' }, h('span', {}, k), h('b', {}, v))),
      !fits ? h('div', { class: 'mxs-est-w' }, `Does not fit the ${bed[0]}×${bed[1]}×${bed[2]} mm printer.`) : null,
      ...e.warnings.map((w) => h('div', { class: 'mxs-est-w' }, w)));
  }
  let paletteOpen = false;
  function renderViewBar() {
    viewBar.innerHTML = '';
    const palette = h('div', { class: 'mxs-pop' });
    const tog = (label: string, on: boolean, fn: () => void, disabled = false) => { const b = h('button', { class: `mxs-vt${on ? ' on' : ''}`, disabled, title: `${on ? 'Hide' : 'Show'} ${label.toLowerCase()}`, 'aria-label': label }, icon(label === 'Model' ? 'cube' : 'line', 15)); b.onclick = fn; return b; };
    viewBar.append(
      tog('Model', showModel, () => { showModel = !showModel; if (!showModel && !showToolpath) showToolpath = !!curPath(); view.setVisibility(showModel, showToolpath); renderViewBar(); renderTools(); }),
      ...(M ? [] : [tog(S.step === 'motion' ? 'Lines' : 'Toolpath', showToolpath, () => { showToolpath = !showToolpath; if (!showModel && !showToolpath) showModel = true; view.setVisibility(showModel, showToolpath); renderViewBar(); renderLayerBar(); renderTools(); }, !curPath())]));
    if (S.step === 'slice' && result && showToolpath) {
      const st = h('div', { class: 'mxs-seg mxs-vseg' });
      for (const [v, ic, tip] of [['lines', 'line', 'Lines (fastest)'], ['ribbons', 'beads', 'Beads: real width and height'], ['tubes', 'tubes', 'Tubes: round beads, close-up']] as [PathStyle, string, string][]) { const b = h('button', { class: S.pathStyle === v ? 'on' : '', title: tip, 'aria-label': tip }, icon(ic, 15)); b.onclick = () => { S.pathStyle = v; persist(); view.setStyle(v); renderViewBar(); }; st.append(b); }
      st.title = 'Lines: fastest · Beads: real width and height of every line · Tubes: round beads for close-up (last 40 layers)';
      const cb = select<ColorBy>([['feature', 'Colour: line kind'], ['width', 'Colour: real width'], ['flow', 'Colour: material vs plan'], ['speed', 'Colour: real speed'], ['sag', 'Colour: sag'], ['defects', 'Colour: defects'], ['rules', 'Colour: rules'], ['height', 'Colour: height']], () => S.colorBy, (v) => { S.colorBy = v; view.colorBy = v; persist(); view.recolour(); renderViewBar(); });
      cb.className = 'mxs-vsel';
      viewBar.append(st, cb);
      const legend: Partial<Record<ColorBy, [string, string][]>> = {
        width: [['#2f80ed', 'thinner'], ['#cdd0d6', 'as planned'], ['#e5383b', 'wider']], flow: [['#2f80ed', 'less'], ['#cdd0d6', 'as planned'], ['#e5383b', 'more']],
        defects: [['#e5383b', 'blob'], ['#2f80ed', 'thin'], ['#7a3cff', 'hotend limit'], ['#f2a31b', 'sag']], sag: [['#cdd0d6', 'supported'], ['#f2a31b', 'droops']],
      };
      const lg = legend[S.colorBy];
      if (lg) viewBar.append(h('span', { class: 'mxs-legend' }, ...lg.map(([c, t]) => h('span', {}, h('i', { style: `background:${c}` }), t))));
      if (S.colorBy === 'feature') {
        const pk = (k: keyof typeof view.pathColors, label: string) => { const i = h('input', { type: 'color', value: view.pathColors[k], title: `${label} colour`, 'aria-label': `${label} colour` }) as HTMLInputElement; i.onchange = () => { view.pathColors[k] = i.value; view.recolour(); }; return h('label', { class: 'mxs-pk' }, i, label); };
        palette.append(h('div', { class: 'mxs-pop-h' }, 'Line colours'), h('div', { class: 'mxs-legend' }, pk('wall', 'Wall'), pk('motion', 'Motion'), pk('inner', 'Inner'), pk('base', 'Base')));
      }
    }
    if (showModel) {
      const sw = h('span', { class: 'mxs-vsw', title: 'Model colour' });
      palette.append(h('div', { class: 'mxs-pop-h' }, 'Model colour'));
      for (const col of ['#ece6dc', '#f7f7f4', '#d8b48a', '#c96f4a', '#8aa58f', '#6b7fa8', '#2e3138']) { const b = h('button', { class: `mxs-sw${S.color === col ? ' on' : ''}`, style: `background:${col}`, 'aria-label': `Model colour ${col}` }); b.onclick = () => { S.color = col; persist(); view.setDesign(S.design, S.color); paintRules(); renderViewBar(); }; sw.append(b); }
      const cu = h('input', { type: 'color', value: S.color, 'aria-label': 'Custom model colour' }) as HTMLInputElement; cu.oninput = () => { S.color = cu.value; persist(); view.setDesign(S.design, S.color); paintRules(); };
      sw.append(cu); palette.append(sw);
    }
    if (palette.childElementCount) {
      const pb = h('button', { class: `mxs-vt${paletteOpen ? ' on' : ''}`, title: 'Colours', 'aria-label': 'Colours' }, icon('palette', 15));
      pb.onclick = () => { paletteOpen = !paletteOpen; renderViewBar(); };
      viewBar.append(h('span', { class: 'mxs-popwrap' }, pb, paletteOpen ? palette : null));
    }
    staleTag.hidden = !(result && stale && S.step === 'slice');
    staleTag.textContent = 'Toolpath is out of date: slice again';
    renderLayerBar();
  }
  function renderLayerBar() {
    layerBar.innerHTML = '';
    const r = curPath();
    layerBar.hidden = !(r && showToolpath);
    if (!r || !showToolpath) return;
    const sl = h('input', { type: 'range', min: '0', max: String(r.layers - 1), value: String(Math.min(view.maxLayer, r.layers - 1)), 'aria-label': 'Layer' }) as HTMLInputElement;
    const lbl = h('span', { class: 'mxs-lbl' });
    const upd = () => { const i = +sl.value; lbl.textContent = `layer ${i + 1}/${r.layers} · z ${r.layerZ[i].toFixed(2)}`; view.maxLayer = i; view.applyLayer(); };
    sl.oninput = upd; upd();
    layerBar.append(sl, lbl);
  }

  function renderAll() {
    updateTop(); renderRail(); renderStrip(); renderPrinterSel(); renderGate();
    const onStudio = S.rail === 'studio';
    stage.hidden = !onStudio; right.hidden = !onStudio; strip.hidden = !onStudio; page.hidden = onStudio;
    body.classList.toggle('mxs-paged', !onStudio); backB.hidden = onStudio;
    if (onStudio) syncPath();
    actualB.hidden = !M || !opts.cadWasm || S.step !== 'design';   // the exact CAD view belongs to the model, not the toolpath
    renderTools(); paintRules();
    if (onStudio) { renderPanel(); renderEstimate(); renderViewBar(); (stage.querySelector('.mxs-crumb') as HTMLElement).textContent = `${M ? 'Modeller' : 'Motionex'} · ${S.step === 'design' ? 'Design' : S.step === 'motion' ? 'Motion' : 'Slice'} · ${FAMILIES.find((f) => f.id === S.design.family)?.name}${isStandPart(S.design) ? ' · Stand' : ''}`; }
    else renderPage();
  }

  // ───────── profile editor (2D canvas)
  function profileEditor() {
    const W = 296; let Hh = 230;
    const c = h('canvas', { class: 'mxs-prof', width: String(W * 2), height: String(Hh * 2), style: `width:100%;aspect-ratio:${W}/${Hh}`, tabindex: '0', 'aria-label': 'Side profile: drag a point to reshape, double-click to add one, Delete removes the selected point' }) as HTMLCanvasElement;
    const rIn = h('input', { type: 'number', step: '0.5', 'aria-label': 'Point diameter' }) as HTMLInputElement;
    const zIn = h('input', { type: 'number', step: '0.5', 'aria-label': 'Point height' }) as HTMLInputElement;
    const tip = h('div', { class: 'mxs-hint mxs-keep' }, 'Drag a point to reshape · double-click to add · Delete removes · arrows nudge');
    const segB = h('button', { class: 'mxs-btn mxs-sm', title: 'Switch the stretch of the profile from the selected point up to the next one between a smooth curve and a straight line' }) as HTMLButtonElement;
    const el = h('div', { class: 'mxs-profwrap' }, c, h('div', { class: 'mxs-pnums' }, h('label', {}, 'Ø'), rIn, h('label', {}, 'height'), zIn, h('span', { class: 'mxs-unit' }, 'mm')), segB, tip);
    let sel = 0, drag = false, hover = -1;
    const pad = 24, maxR = () => D().maxDiameter / 2;
    // The axis sits in the middle of the canvas, so the radius gets only half its width. The canvas follows the piece's
    // proportions (low bowls get a short graph, tall vases a tall one) and every part of the profile always fits.
    const fit = () => {
      const sW = (W / 2 - pad) / (maxR() * 1.15), hh = Math.round(Math.max(170, Math.min(320, 2 * pad + D().height * sW)));
      if (hh !== Hh) { Hh = hh; c.height = Hh * 2; c.style.aspectRatio = `${W}/${Hh}`; }
    };
    const box = () => { fit(); const s = Math.min((W / 2 - pad) / (maxR() * 1.15), (Hh - 2 * pad) / D().height); return { s, ox: W / 2, oy: Hh - pad }; };
    const nk = (t: number) => 1 - D().narrowTop * t;   // points are drawn where the curve really is (after narrowing)
    const toPx = (p: ProfilePoint) => { const { s, ox, oy } = box(); return [ox + p.r * nk(p.t) * maxR() * s, oy - p.t * D().height * s]; };
    const fromPx = (x: number, y: number): ProfilePoint => { const { s, ox, oy } = box(); const t = Math.max(0, Math.min(1, (oy - y) / s / D().height)); return { r: Math.max(0.02, Math.min(1.15, (x - ox) / s / maxR() / Math.max(0.05, nk(t)))), t }; };
    const css = (n: string) => getComputedStyle(root).getPropertyValue(n).trim();
    const niceStep = (span: number) => { const raw = span / 4, m = 10 ** Math.floor(Math.log10(raw)), f = raw / m; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * m; };
    const draw = () => {
      const { s, ox, oy } = box(); const g = c.getContext('2d')!; g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, W, Hh);
      const line = css('--mxs-line'), muted = css('--mxs-muted'), accent = css('--mxs-accent');
      g.fillStyle = css('--mxs-soft'); g.fillRect(0, 0, W, Hh);
      g.lineWidth = 1; g.font = '10px system-ui';
      // rulers in mm: height up the left edge, radius along the base
      const sz = niceStep(D().height), sx = niceStep(maxR() * 1.1);
      g.strokeStyle = line; g.fillStyle = muted; g.textAlign = 'left';
      for (let z = 0; z <= D().height + 1e-6; z += sz) { const y = Math.round(oy - z * s) + 0.5; g.beginPath(); g.moveTo(26, y); g.lineTo(W - 6, y); g.stroke(); g.fillText(String(z), 3, y + 3.5); }
      g.textAlign = 'center';
      for (let r = sx; ox + r * s <= W - 8; r += sx) for (const sg of [1, -1]) { const x = Math.round(ox + sg * r * s) + 0.5; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(x, oy); g.lineTo(x, 8); g.stroke(); g.globalAlpha = 1; if (sg > 0) g.fillText(String(Math.round(r * 2)), x, Hh - 8); }
      g.fillText('Ø mm', ox, Hh - 8); g.textAlign = 'left';
      g.setLineDash([3, 3]); g.beginPath(); g.moveTo(ox + 0.5, 8); g.lineTo(ox + 0.5, oy); g.stroke(); g.setLineDash([]);
      g.fillStyle = muted; g.fillText('axis', ox + 4, 14);
      const curve = (sg: number) => { for (let i = 0; i <= 120; i++) { const t = i / 120, r = profileR(D(), t) * (1 - D().narrowTop * t) * maxR(), x = ox + sg * r * s, y = oy - t * D().height * s; if (i) g.lineTo(x, y); else g.moveTo(x, y); } };
      g.beginPath(); curve(1); g.lineTo(ox, oy - D().height * s); g.lineTo(ox, oy); g.closePath(); g.fillStyle = css('--mxs-accent-soft'); g.fill();
      g.beginPath(); curve(-1); g.strokeStyle = line; g.lineWidth = 1.5; g.stroke();            // mirrored half, as the piece is round
      g.beginPath(); curve(1); g.strokeStyle = accent; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
      D().profile.forEach((p, i) => { const [x, y] = toPx(p); g.beginPath(); g.arc(x, y, i === sel ? 6 : i === hover ? 5.5 : 4.5, 0, Math.PI * 2); g.fillStyle = i === sel ? accent : css('--mxs-panel'); g.fill(); g.strokeStyle = accent; g.lineWidth = 2; g.stroke(); });
      const p = D().profile[sel];
      if (p) {
        const [x, y] = toPx(p), txt = `Ø ${(p.r * nk(p.t) * maxR() * 2).toFixed(1)} · ${(p.t * D().height).toFixed(1)} mm`;
        g.font = '600 10px system-ui'; const tw = g.measureText(txt).width, tx = Math.max(4, Math.min(W - tw - 6, x + 9 + tw > W - 4 ? x - tw - 9 : x + 9)), ty = y - 9 < 12 ? y + 16 : y - 9;
        g.fillStyle = css('--mxs-text'); g.textAlign = 'left'; g.fillText(txt, tx, ty);
        const top = isEndPt(p) && p.t >= Math.max(...D().profile.map((q) => q.t));
        segB.disabled = top; segB.textContent = top ? 'Top point: no segment above' : p.k === 'line' ? 'Segment above: straight (click for curve)' : 'Segment above: curve (click for straight)';
        rIn.value = (p.r * nk(p.t) * maxR() * 2).toFixed(1); zIn.value = (p.t * D().height).toFixed(1);
      }
    };
    const pos = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * Hh]; };
    const nearest = (x: number, y: number, reach: number) => { let best = -1, bd = reach; D().profile.forEach((p, i) => { const [px, py] = toPx(p); const d = Math.hypot(px - x, py - y); if (d < bd) { bd = d; best = i; } }); return best; };
    const isEndPt = (p: ProfilePoint) => { const sorted = [...D().profile].sort((a, b) => a.t - b.t); return p === sorted[0] || p === sorted[sorted.length - 1]; };
    c.onpointerdown = (e) => {
      const [x, y] = pos(e), best = nearest(x, y, e.pointerType === 'touch' ? 20 : 13);
      c.focus({ preventScroll: true });
      if (best >= 0) { sel = best; drag = true; c.setPointerCapture(e.pointerId); c.style.cursor = 'grabbing'; draw(); }
    };
    c.onpointermove = (e) => {
      const [x, y] = pos(e);
      if (!drag) { const hv = nearest(x, y, 13); if (hv !== hover) { hover = hv; c.style.cursor = hv >= 0 ? 'grab' : 'crosshair'; draw(); } return; }
      const np = fromPx(x, y), pts = D().profile, p = pts[sel];
      p.r = np.r; if (!isEndPt(p) || pts.length < 2) p.t = np.t;
      draw(); liveMesh(); clearTimeout(meshTimer); meshTimer = window.setTimeout(renderEstimate, 60);
    };
    c.onpointerup = () => { if (drag) { drag = false; c.style.cursor = hover >= 0 ? 'grab' : 'crosshair'; const p = D().profile[sel]; D().profile.sort((a, b) => a.t - b.t); sel = Math.max(0, D().profile.indexOf(p)); changed(true); draw(); } };
    c.onpointerleave = () => { if (!drag && hover !== -1) { hover = -1; draw(); } };
    c.ondblclick = (e) => {
      const [x, y] = pos(e as unknown as PointerEvent), i = nearest(x, y, 13);
      if (i >= 0) { sel = i; draw(); return; }
      const np = fromPx(x, y); D().profile.push(np); D().profile.sort((a, b) => a.t - b.t); sel = D().profile.indexOf(np); dChange(); draw();
    };
    c.oncontextmenu = (e) => { e.preventDefault(); const [x, y] = pos(e as unknown as PointerEvent), i = nearest(x, y, 13); if (i >= 0) { sel = i; removePoint(); } };
    c.onkeydown = (e) => {
      const p = D().profile[sel]; if (!p) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removePoint(); return; }
      const d = e.shiftKey ? 5 : 0.5, mmR = (dd: number) => dd / 2 / maxR() / Math.max(0.05, nk(p.t));
      let hit = true;
      if (e.key === 'ArrowLeft') p.r = Math.max(0.02, p.r - mmR(d)); else if (e.key === 'ArrowRight') p.r = Math.min(1.15, p.r + mmR(d));
      else if (e.key === 'ArrowUp' && !isEndPt(p)) p.t = Math.min(1, p.t + d / D().height); else if (e.key === 'ArrowDown' && !isEndPt(p)) p.t = Math.max(0, p.t - d / D().height);
      else if (e.key === 'Tab') { const n = D().profile.length, k = (sel + (e.shiftKey ? n - 1 : 1)) % n; if ((e.shiftKey && sel === 0) || (!e.shiftKey && sel === n - 1)) return; sel = k; e.preventDefault(); draw(); return; }
      else hit = false;
      if (hit) { e.preventDefault(); dChange(); draw(); }
    };
    rIn.onchange = () => { const p = D().profile[sel]; if (p) { p.r = Math.max(0.02, Math.min(1.15, +rIn.value / 2 / maxR() / Math.max(0.05, nk(p.t)))); dChange(); draw(); } };
    zIn.onchange = () => { const p = D().profile[sel]; if (p && !isEndPt(p)) { p.t = Math.max(0, Math.min(1, +zIn.value / D().height)); D().profile.sort((a, b) => a.t - b.t); sel = D().profile.indexOf(p); dChange(); draw(); } else draw(); };
    const addPoint = () => { const pts = [...D().profile].sort((a, b) => a.t - b.t); let gi = 0, gap = 0; for (let i = 0; i < pts.length - 1; i++) if (pts[i + 1].t - pts[i].t > gap) { gap = pts[i + 1].t - pts[i].t; gi = i; } const t = (pts[gi].t + pts[gi + 1].t) / 2; const np = { r: profileR(D(), t), t }; D().profile.push(np); D().profile.sort((a, b) => a.t - b.t); sel = D().profile.indexOf(np); dChange(); draw(); };
    const removePoint = () => { if (D().profile.length <= 2) return; D().profile.splice(sel, 1); sel = Math.max(0, sel - 1); dChange(); draw(); };
    segB.onclick = () => { const p = D().profile[sel]; if (!p) return; if (p.k === 'line') delete p.k; else p.k = 'line'; dChange(); draw(); };
    requestAnimationFrame(draw);
    return { el, draw, addPoint, removePoint };
  }

  // ───────── boot
  view.setTheme(root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches));
  view.setDesign(S.design, S.color);
  renderAll();
  return () => { document.removeEventListener('mousedown', closeSettings); window.removeEventListener('resize', onWinResize); offBridge(); sliceWorker?.terminate(); offHost(); window.removeEventListener('keydown', onKey); view.dispose(); root.innerHTML = ''; root.classList.remove('mxs'); };
}

// ───────── helpers
function hexRgb(hex: string): [number, number, number] { const n = parseInt(hex.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
function inPoly(x: number, y: number, pts: [number, number][]) { let inside = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; } return inside; }
function addKids(el: HTMLElement, ...kids: (Node | string | null | false)[]) { for (const k of kids) if (k !== null && k !== false) el.append(k); }
function slug(s: string) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'modeller'; }
function download(name: string, blob: Blob) { const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); }
function flash(b: HTMLButtonElement, text: string) { const old = [...b.childNodes]; b.textContent = text; setTimeout(() => { b.textContent = ''; b.append(...old); }, 1400); }
async function copy(b: HTMLButtonElement, text: string) { try { await navigator.clipboard.writeText(text); flash(b, 'Copied'); } catch { flash(b, 'Copy blocked here'); } }

function drawThumb(c: HTMLCanvasElement, b: MotionBrush) {
  const g = c.getContext('2d'); if (!g) return;
  const pts = motionSamples(b, 120);
  g.strokeStyle = PAL.c; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
  pts.forEach(([u, v], i) => { const x = 4 + (u / 2) * (c.width - 8), y = c.height / 2 - v * (c.height / 2 - 5); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
  g.stroke();
}
function drawOutline(c: HTMLCanvasElement, pts: ProfilePoint[]) {
  const g = c.getContext('2d'); if (!g) return;
  const d = { ...defaultDesign('vase'), profile: pts, smoothing: 0.8 } as Design;
  const W = c.width, H = c.height, m = 6, s = Math.min((W - 2 * m) / 2.2, H - 2 * m);
  g.clearRect(0, 0, W, H); g.beginPath();
  for (let i = 0; i <= 40; i++) { const t = i / 40, r = profileR(d, t); const x = W / 2 + r * s, y = H - m - t * (H - 2 * m); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
  for (let i = 40; i >= 0; i--) { const t = i / 40, r = profileR(d, t); g.lineTo(W / 2 - r * s, H - m - t * (H - 2 * m)); }
  g.closePath(); g.fillStyle = PAL.f; g.fill(); g.strokeStyle = PAL.c; g.lineWidth = 1.5; g.stroke();
}
function sectionIcon(id: string) {
  const d = { ...defaultDesign('vase'), section: id, sides: id === 'fluted' ? 16 : 6, depth: 0.25 } as Design;
  const c = document.createElement('canvas'); c.width = 40; c.height = 40; const g = c.getContext('2d')!;
  // reuse the real surface at mid height for an exact icon
  {
    const f = makeSurface({ ...d, profile: [{ r: 1, t: 0 }, { r: 1, t: 1 }], maxDiameter: 32, relief: { ...d.relief, kind: 'smooth' } });
    g.beginPath(); for (let i = 0; i <= 120; i++) { const th = (i / 120) * Math.PI * 2, r = f(50, th); const x = 20 + r * Math.cos(th), y = 20 + r * Math.sin(th); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.strokeStyle = '#8a8f99'; g.lineWidth = 1.6; g.stroke();
  }
  return c;
}
const iconCache = new Map<string, HTMLCanvasElement>();
function reliefIcon(id: string) {
  let src = iconCache.get(id);
  if (!src) {
    const W = 48, H = 32; src = document.createElement('canvas'); src.width = W; src.height = H;
    const g = src.getContext('2d')!;
    const r = ALL_RELIEFS.find((x) => x.id === id);
    const n = Math.max(1, r?.count ?? 12), R = 50, cell = (Math.PI * 2 * R) / n;
    const d = { ...defaultDesign('vase'), height: cell * 2, relief: { kind: id, count: n, depth: 1, start: 0, end: 1, transition: 0.001 } } as Design;
    const vals = new Float32Array(W * H); let lo = Infinity, hi = -Infinity;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = reliefAt(d, 1 - (y + 0.5) / H, ((x + 0.5) / W) * (Math.PI * 2) * (3 / n), R, true); vals[y * W + x] = v; lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const img = g.createImageData(W, H);
    for (let i = 0; i < W * H; i++) { const t = hi > lo ? (vals[i] - lo) / (hi - lo) : 0.5; const c = 95 + t * 140; img.data[i * 4] = c; img.data[i * 4 + 1] = c * 0.97; img.data[i * 4 + 2] = c * 0.93; img.data[i * 4 + 3] = 255; }
    g.putImageData(img, 0, 0);
    iconCache.set(id, src);
  }
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height; c.className = 'mxs-ricon'; c.getContext('2d')!.drawImage(src, 0, 0); return c;
}
function mapPreview(m: HeightMap) {
  const c = document.createElement('canvas'); c.width = m.w; c.height = m.h; c.className = 'mxs-mapprev';
  const g = c.getContext('2d')!, img = g.createImageData(m.w, m.h), b = heightBytes(m);
  for (let i = 0; i < b.length; i++) { const v = 255 - b[i]; img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0); return c;
}
function layerGraph(eff: LayerEffect | null, H: number, lh: number) {
  const c = document.createElement('canvas'); c.className = 'mxs-lgraph'; c.width = 560; c.height = 120;
  drawLayerGraph(c, eff, H, lh); return c;
}
function drawLayerGraph(c: HTMLCanvasElement, eff: LayerEffect | null, H: number, lh: number) {
  {
    const g = c.getContext('2d')!; const W = c.width, Hh = c.height;
    g.clearRect(0, 0, W, Hh);
    const n = Math.min(400, Math.max(10, Math.round(H / lh)));
    // each layer: a short wave shifted by its phase; off layers drawn grey
    for (let i = 0; i < n; i++) {
      const ph = effectPhase(eff, i), y = Hh - 4 - (i / n) * (Hh - 8);
      g.beginPath();
      for (let x = 0; x <= W; x += 4) { const v = ph === null ? 0 : Math.sin(((x / W) * 4 + ph / 360) * Math.PI * 2); const yy = y - v * 1.6; if (x) g.lineTo(x, yy); else g.moveTo(x, yy); }
      g.strokeStyle = ph === null ? 'rgba(140,145,155,0.35)' : `hsla(${20 + (i / n) * 20},85%,55%,0.7)`; g.lineWidth = 1; g.stroke();
    }
  }
}

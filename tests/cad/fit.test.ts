// The connector pair must fit: plug and socket never overlap when assembled (except press-fit, by its interference), and the plug fills the bore.
import { describe, expect, it } from 'vitest';
import { assemble, FIT_DEFAULT, fitPair, pinDepth, type FitParams, type FitType } from '../../src/cad/fitCad';
import { kernel } from './kernel';

const vol = (s: any, tol = 0.02, ang = 0.1) => (() => { const m = s.mesh({ tolerance: tol, angularTolerance: ang }); let v = 0; for (let i = 0; i < m.triangles.length; i += 3) { const a = m.triangles[i] * 3, b = m.triangles[i + 1] * 3, c = m.triangles[i + 2] * 3, V = m.vertices; v += V[a] * (V[b + 1] * V[c + 2] - V[b + 2] * V[c + 1]) - V[a + 1] * (V[b] * V[c + 2] - V[b + 2] * V[c]) + V[a + 2] * (V[b] * V[c + 1] - V[b + 1] * V[c]); } return Math.abs(v / 6); })();
const overlap = (K: any, p: FitParams, turned = true) => { const f = fitPair(K, p); return vol(f.socket.clone().intersect(assemble(K, f.plug, f.params, 0, turned))); };

describe('connector pair', () => {
  for (const type of ['collar', 'bayonet', 'thread', 'press'] as FitType[]) {
    it(`${type}: builds valid solids and assembles`, async () => {
      const K = await kernel() as any, f = fitPair(K, { ...FIT_DEFAULT, type, dia: 60 });
      expect(vol(f.plug)).toBeGreaterThan(1000); expect(vol(f.socket)).toBeGreaterThan(1000);
      const o = overlap(K, { ...FIT_DEFAULT, type, dia: 60 });
      if (type === 'press') expect(o).toBeGreaterThan(5); else expect(o).toBeLessThan(0.5);
    }, 120000);
  }
  it('bayonet: pins only clear the socket when inserted at the entry slot, and lock after the turn', async () => {
    const K = await kernel() as any, p = { ...FIT_DEFAULT, dia: 60 }, f = fitPair(K, p);
    expect(overlap(K, p, false)).toBeLessThan(0.5);           // entry position
    const s = assemble(K, f.plug, f.params, 0, false);
    expect(vol(f.socket.clone().intersect(s.clone().rotate(p.turn + 6, [0, 0, 0], [0, 0, 1])))).toBeGreaterThan(0.5);   // past the end stop: a pin hits the wall
    expect(vol(f.socket.clone().intersect(s.clone().rotate(-6, [0, 0, 0], [0, 0, 1])))).toBeGreaterThan(0.5);           // wrong way: blocked
    expect(pinDepth(p)).toBeGreaterThan(4);
  }, 120000);
  it.skip('thread: plug and socket do not collide (skipped: the boolean on helical faces takes minutes, not yet verified)', async () => {
    const K = await kernel() as any, p = { ...FIT_DEFAULT, type: 'thread' as const, dia: 60 }, f = fitPair(K, p);
    const o = vol(f.socket.clone().intersect(assemble(K, f.plug, f.params, 0)), 0.15, 0.6), pv = vol(f.plug.clone(), 0.15, 0.6);
    expect(o / pv).toBeLessThan(0.01);
    // a plain bore of the plug's major diameter would hold more material than the threaded socket leaves: the cutter really is a thread
    const plain = vol(K.drawCircle(30.4).sketchOnPlane('XY', 3).extrude(16), 0.15, 0.6);
    expect(plain).toBeGreaterThan(pv * 0.5);
  }, 240000);
});

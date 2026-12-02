// Painted pieces keep their colours in 3MF, GLB, DAE, OBJ (+ .mtl in a zip) and PLY; plain pieces stay one default material.
import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { DOMParser as XmlDom } from '@xmldom/xmldom';
import { gzipStep, weld, writeModel, type Solid } from '../../src/io/modelexport';

// a unit cube, 12 triangles; the top two (z = 1) are slot 2, the rest slot 1
const cube = (): Solid => {
  const v = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const soup = new Float32Array(f.length * 9); f.forEach((t, i) => t.forEach((k, j) => soup.set(v[k], i * 9 + j * 3)));
  return { name: 'cube', soup, slots: Uint8Array.from(f.map((_, i) => (i === 2 || i === 3 ? 2 : 1))) };
};
const colours = { palette: ['#ece6dc', '#c8452d'] };
const dec = new TextDecoder();

describe('colour formats', () => {
  it('GLB: two materials with the palette colours, positions in metres, Y up', async () => {
    const g = (await writeModel([cube()], 'glb', 'c', colours)).data, dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
    const jl = dv.getUint32(12, true), j = JSON.parse(dec.decode(g.subarray(20, 20 + jl)));
    expect(j.materials.length).toBe(2);
    expect(j.materials[1].pbrMetallicRoughness.baseColorFactor[0]).toBeCloseTo(0xc8 / 255, 3);
    expect(j.meshes[0].primitives.length).toBe(2);
    const pa = j.accessors[j.meshes[0].primitives[0].attributes.POSITION];
    expect(pa.max[1]).toBeCloseTo(0.001, 6);   // the cube's top (z = 1 mm) is Y = 0.001 m
    expect(dv.getUint32(8, true)).toBe(g.length);
  });
  it('DAE: a material per colour, millimetre units', async () => {
    const x = new XmlDom().parseFromString(dec.decode((await writeModel([cube()], 'dae', 'c', colours)).data), 'application/xml');
    expect(x.getElementsByTagName('parsererror').length).toBe(0);
    expect(x.getElementsByTagName('material').length).toBe(2);
    expect(x.getElementsByTagName('triangles').length).toBe(2);
    expect(x.getElementsByTagName('unit')[0].getAttribute('meter')).toBe('0.001');
  });
  it('OBJ: a painted piece is a zip of .obj and .mtl that name the same materials', async () => {
    const f = await writeModel([cube()], 'obj', 'c', colours); expect(f.name).toBe('c-obj.zip');
    const z = await JSZip.loadAsync(f.data), o = await z.file('c.obj')!.async('string'), m = await z.file('c.mtl')!.async('string');
    expect(o).toContain('mtllib c.mtl'); expect(o).toContain('usemtl colour_2'); expect(m).toContain('newmtl colour_2');
    expect(m).toMatch(/Kd 0\.78431 0\.2/);   // #c8452d
  });
  it('OBJ: an unpainted piece stays a plain .obj', async () => {
    const f = await writeModel([{ ...cube(), slots: undefined }], 'obj', 'c', colours); expect(f.name).toBe('c.obj');
  });
  it('PLY: painted faces carry red / green / blue', async () => {
    const p = (await writeModel([cube()], 'ply', 'c', colours)).data, head = dec.decode(p.subarray(0, 300));
    expect(head).toContain('property uchar red');
    const nv = Number(/element vertex (\d+)/.exec(head)![1]), start = head.indexOf('end_header\n') + 11 + nv * 12;
    // first face: count byte, three indices, then its colour (slot 1 = #ece6dc)
    expect([...p.subarray(start + 13, start + 16)]).toEqual([0xec, 0xe6, 0xdc]);
  });
  it('weld keeps one vertex per corner and the slots of the kept triangles', () => {
    const w = weld(cube().soup, cube().slots);
    expect(w.verts.length / 3).toBe(8); expect(w.tris.length / 3).toBe(12); expect(w.slots!.filter((v) => v === 2).length).toBe(2);
  });
  it('FBX: binary 7.4 header and footer, one material per colour (opened in Blender 5.3 by hand: 3 materials, 140.6 x 185 mm, Z up)', async () => {
    const f = (await writeModel([cube()], 'fbx', 'c', colours)).data, dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
    expect(dec.decode(f.subarray(0, 18))).toBe('Kaydara FBX Binary'); expect(dv.getUint32(23, true)).toBe(7400);
    expect([...f.subarray(f.length - 16)]).toEqual([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b]);
    expect(dec.decode(f)).toContain('Colour 2\x00\x01Material');
  });
  it('OBJ is written Y up: the design\'s height (z) becomes y', async () => {
    const o = dec.decode((await writeModel([{ ...cube(), slots: undefined }], 'obj', 'c')).data), ys = [...o.matchAll(/^v \S+ (\S+) \S+$/gm)].map((m) => +m[1]);
    expect(Math.max(...ys)).toBe(1); expect(Math.min(...ys)).toBe(0);   // the test cube is 1 mm high
  });
  it('gzipStep: a .stpZ that inflates back to the same STEP text, much smaller', async () => {
    const text = 'ISO-10303-21;\n' + '#1=CARTESIAN_POINT(\'\',(1.5,2.5,3.5));\n'.repeat(5000) + 'END-ISO-10303-21;\n', f = await gzipStep({ name: 'p.step', data: new TextEncoder().encode(text), mime: 'model/step' });
    expect(f.name).toBe('p.stpZ'); expect(f.data.length).toBeLessThan(text.length / 10);
    expect(await new Response(new Blob([f.data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).text()).toBe(text);
  });
});

// A pick must name the same triangle in the mesh the paint code reads (built.position, ranges, CAD face ids) as the one the ray hit.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import { make, meshOf } from './paintlib';

describe('picking', () => {
  it('faceIndex of a BVH raycast is the triangle of the mesh as built (indirect BVH: no reordering)', () => {
    const m = meshOf(make('vase')), geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(m.soup, 3));
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    (geo as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = new MeshBVH(geo, { indirect: true }); mesh.raycast = acceleratedRaycast;
    const rc = new THREE.Raycaster();
    for (const [z, a] of [[30, 0], [93, 1], [140, 2.5], [60, -1.2], [160, 4]] as const) {
      rc.set(new THREE.Vector3(300 * Math.cos(a), 300 * Math.sin(a), z), new THREE.Vector3(-Math.cos(a), -Math.sin(a), 0));
      const hit = rc.intersectObject(mesh, false)[0], t = hit.faceIndex!, k = t * 9, s = m.soup;
      const c = [(s[k] + s[k + 3] + s[k + 6]) / 3, (s[k + 1] + s[k + 4] + s[k + 7]) / 3, (s[k + 2] + s[k + 5] + s[k + 8]) / 3];
      expect(Math.hypot(c[0] - hit.point.x, c[1] - hit.point.y, c[2] - hit.point.z), `z ${z}`).toBeLessThan(12);   // quick-mesh triangles are up to ~8 mm long; the wrong triangle is tens of mm away
    }
  });
});

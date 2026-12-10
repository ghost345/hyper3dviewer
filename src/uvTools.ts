import * as THREE from 'three';

export const UV_NAMES = ['uv', 'uv1', 'uv2', 'uv3'];

export function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !m.userData.h3helper) out.push(m);
  });
  return out;
}

/** UV channels present in any mesh. */
export function listUVChannels(meshes: THREE.Mesh[]): string[] {
  const set = new Set<string>();
  for (const m of meshes) for (const n of UV_NAMES) if (m.geometry.getAttribute(n)) set.add(n);
  return UV_NAMES.filter((n) => set.has(n));
}

/**
 * Points `uvView` at the chosen channel. glTF stores V top-down; with `flipV`
 * we show it in the usual DCC convention (V up) so UDIM tiles and the layout
 * match Maya/Blender/ZBrush.
 */
export function selectUVChannel(meshes: THREE.Mesh[], name: string, flipV = false) {
  for (const m of meshes) {
    const g = m.geometry;
    let a = (g.getAttribute(name) ?? g.getAttribute('uv')) as THREE.BufferAttribute | undefined;
    if (a && flipV) {
      const key = 'h3flip_' + (g.getAttribute(name) ? name : 'uv');
      let f = g.userData[key] as THREE.BufferAttribute | undefined;
      if (!f) {
        f = new THREE.BufferAttribute(new Float32Array(a.count * 2), 2);
        for (let i = 0; i < a.count; i++) f.setXY(i, a.getX(i), 1 - a.getY(i));
        g.userData[key] = f;
      }
      a = f;
    }
    if (a) g.setAttribute('uvView', a);
    else g.setAttribute('uvView', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
  }
}

export function uvBounds(meshes: THREE.Mesh[]): THREE.Box2 {
  const b = new THREE.Box2();
  const v = new THREE.Vector2();
  for (const m of meshes) {
    if (!m.visible) continue;
    const a = m.geometry.getAttribute('uvView');
    if (!a) continue;
    for (let i = 0; i < a.count; i++) b.expandByPoint(v.set(a.getX(i), a.getY(i)));
  }
  if (b.isEmpty()) b.set(new THREE.Vector2(0, 0), new THREE.Vector2(1, 1));
  return b;
}

export interface MeshUVStats {
  name: string;
  worldArea: number; // scene units^2
  uvArea: number; // UV units^2 (overlaps counted twice)
  ratio: number; // sqrt(uvArea / worldArea): UV units per scene unit
  tris: number;
  outside: boolean; // any UV outside 0..1
  tiles: Set<number>; // UDIM ids touched
  over2: number; // triangles stretched 2x or more
  worst: number; // largest triangle stretch
  mesh?: THREE.Mesh;
}

const pa = new THREE.Vector3(), pb = new THREE.Vector3(), pc = new THREE.Vector3();
const ab = new THREE.Vector3(), ac = new THREE.Vector3();

function forEachTri(g: THREE.BufferGeometry, fn: (a: number, b: number, c: number) => void) {
  const idx = g.getIndex();
  const n = idx ? idx.count : g.getAttribute('position').count;
  for (let i = 0; i + 2 < n; i += 3) {
    if (idx) fn(idx.getX(i), idx.getX(i + 1), idx.getX(i + 2));
    else fn(i, i + 1, i + 2);
  }
}

/**
 * Angular distortion of one triangle: ratio of the singular values of the
 * 3D -> UV Jacobian (1 = shape preserved, 2 = squashed 2x in one direction).
 * Uses the vertices in pa/pb/pc (world space) and the UV edge deltas.
 */
function triStretch(wa: number, du1: number, dv1: number, du2: number, dv2: number): number {
  // local 2D frame on the 3D triangle
  const e1 = ab.subVectors(pb, pa), e2 = ac.subVectors(pc, pa);
  const l1 = e1.length();
  if (l1 <= 0 || wa <= 0) return 1;
  const x2 = e1.dot(e2) / l1, y2 = (2 * wa) / l1; // p1 = (l1, 0), p2 = (x2, y2)
  // J = [d1 d2] * inv([p1 p2]);  inv = 1/(l1*y2) * [[y2, -x2], [0, l1]]
  const k = 1 / (l1 * y2);
  const a = du1 * y2 * k, b = (-du1 * x2 + du2 * l1) * k;
  const c = dv1 * y2 * k, d = (-dv1 * x2 + dv2 * l1) * k;
  const s = a * a + b * b + c * c + d * d, det = Math.abs(a * d - b * c);
  if (det <= 1e-30) return 8;
  const disc = Math.sqrt(Math.max(0, s * s - 4 * det * det));
  const s1 = Math.sqrt((s + disc) / 2), s2 = Math.sqrt(Math.max((s - disc) / 2, 1e-30));
  return Math.min(s1 / s2, 8);
}

/**
 * Computes texel density data for every mesh using the current uvView channel.
 * Writes per-vertex `texDensity` (area-weighted ratio) for the heatmap and
 * returns per-mesh statistics plus the area-weighted median ratio.
 */
export function computeUVStats(meshes: THREE.Mesh[]): { meshes: MeshUVStats[]; median: number; total: MeshUVStats } {
  const all: MeshUVStats[] = [];
  const samples: { r: number; w: number }[] = [];
  const total: MeshUVStats = { name: 'Total', worldArea: 0, uvArea: 0, ratio: 0, tris: 0, outside: false, tiles: new Set(), over2: 0, worst: 1 };
  for (const m of meshes) {
    const g = m.geometry;
    const pos = g.getAttribute('position');
    const uv = g.getAttribute('uvView');
    if (!pos || !uv || !g.getAttribute('uv')) continue;
    m.updateWorldMatrix(true, false);
    const mw = m.matrixWorld;
    const dens = new Float32Array(pos.count);
    const wsum = new Float32Array(pos.count);
    const str = new Float32Array(pos.count);
    const s: MeshUVStats = { name: m.name || '(mesh)', worldArea: 0, uvArea: 0, ratio: 0, tris: 0, outside: false, tiles: new Set(), over2: 0, worst: 1, mesh: m };
    forEachTri(g, (a, b, c) => {
      pa.fromBufferAttribute(pos, a).applyMatrix4(mw);
      pb.fromBufferAttribute(pos, b).applyMatrix4(mw);
      pc.fromBufferAttribute(pos, c).applyMatrix4(mw);
      const wa = ab.subVectors(pb, pa).cross(ac.subVectors(pc, pa)).length() * 0.5;
      const u0 = uv.getX(a), v0 = uv.getY(a), u1 = uv.getX(b), v1 = uv.getY(b), u2 = uv.getX(c), v2 = uv.getY(c);
      const ua = Math.abs((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)) * 0.5;
      s.worldArea += wa;
      s.uvArea += ua;
      s.tris++;
      const cu = (u0 + u1 + u2) / 3, cv = (v0 + v1 + v2) / 3;
      if (cu < 0 || cu > 1 || cv < 0 || cv > 1) s.outside = true;
      if (cu >= 0 && cv >= 0 && cu < 10) s.tiles.add(1001 + Math.floor(cu) + Math.floor(cv) * 10);
      if (wa > 0 && ua > 0) {
        const r = Math.sqrt(ua / wa);
        samples.push({ r, w: wa });
        const st = triStretch(wa, u1 - u0, v1 - v0, u2 - u0, v2 - v0);
        if (st >= 2) s.over2++;
        if (st > s.worst) s.worst = st;
        for (const i of [a, b, c]) { dens[i] += r * wa; wsum[i] += wa; str[i] += st * wa; }
      }
    });
    for (let i = 0; i < dens.length; i++) {
      dens[i] = wsum[i] > 0 ? dens[i] / wsum[i] : 0;
      str[i] = wsum[i] > 0 ? str[i] / wsum[i] : 1;
    }
    g.setAttribute('texDensity', new THREE.BufferAttribute(dens, 1));
    g.setAttribute('texStretch', new THREE.BufferAttribute(str, 1));
    s.ratio = s.worldArea > 0 ? Math.sqrt(s.uvArea / s.worldArea) : 0;
    all.push(s);
    total.worldArea += s.worldArea;
    total.uvArea += s.uvArea;
    total.tris += s.tris;
    total.over2 += s.over2;
    total.worst = Math.max(total.worst, s.worst);
    total.outside ||= s.outside;
    s.tiles.forEach((t) => total.tiles.add(t));
  }
  total.ratio = total.worldArea > 0 ? Math.sqrt(total.uvArea / total.worldArea) : 0;
  samples.sort((x, y) => x.r - y.r);
  let acc = 0, median = total.ratio;
  const half = total.worldArea / 2;
  for (const sm of samples) { acc += sm.w; if (acc >= half) { median = sm.r; break; } }
  return { meshes: all, median: median || 1, total };
}

/** Texel density ratio of the triangle hit by a raycast. */
export function triangleRatio(hit: THREE.Intersection): number | null {
  const m = hit.object as THREE.Mesh;
  const f = hit.face;
  if (!f || !m.isMesh) return null;
  const g = m.geometry;
  const pos = g.getAttribute('position');
  const uv = g.getAttribute('uvView');
  if (!uv) return null;
  const mw = m.matrixWorld;
  pa.fromBufferAttribute(pos, f.a).applyMatrix4(mw);
  pb.fromBufferAttribute(pos, f.b).applyMatrix4(mw);
  pc.fromBufferAttribute(pos, f.c).applyMatrix4(mw);
  const wa = ab.subVectors(pb, pa).cross(ac.subVectors(pc, pa)).length() * 0.5;
  const ua = Math.abs((uv.getX(f.b) - uv.getX(f.a)) * (uv.getY(f.c) - uv.getY(f.a)) - (uv.getX(f.c) - uv.getX(f.a)) * (uv.getY(f.b) - uv.getY(f.a))) * 0.5;
  return wa > 0 ? Math.sqrt(ua / wa) : null;
}

/** Line segments outlining the integer UV tiles covering `b` (in UV units, z=0). */
export function udimGridGeometry(b: THREE.Box2): THREE.BufferGeometry {
  const x0 = Math.floor(b.min.x), x1 = Math.max(Math.ceil(b.max.x), x0 + 1);
  const y0 = Math.floor(b.min.y), y1 = Math.max(Math.ceil(b.max.y), y0 + 1);
  const p: number[] = [];
  for (let x = x0; x <= x1; x++) p.push(x, y0, 0, x, y1, 0);
  for (let y = y0; y <= y1; y++) p.push(x0, y, 0, x1, y, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  return g;
}

/** Spatial hash over UV triangles, so a point in the flat layout maps back to a triangle. */
export class UVIndex {
  private cells = new Map<number, number[]>(); // cell -> [meshIdx, tri, meshIdx, tri, ...]
  private res = 64;
  private tris: { mesh: THREE.Mesh; idx: ArrayLike<number> | null }[] = [];

  constructor(private meshes: THREE.Mesh[]) {
    const R = this.res;
    meshes.forEach((m, mi) => {
      const g = m.geometry;
      const uv = g.getAttribute('uvView');
      const index = g.getIndex();
      this.tris.push({ mesh: m, idx: index ? (index.array as ArrayLike<number>) : null });
      if (!uv || !g.getAttribute('uv') || !m.visible) return;
      const n = index ? index.count : g.getAttribute('position').count;
      for (let t = 0; t * 3 + 2 < n; t++) {
        let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
        for (let k = 0; k < 3; k++) {
          const i = index ? index.getX(t * 3 + k) : t * 3 + k;
          const u = uv.getX(i), v = uv.getY(i);
          u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
        }
        const cx0 = Math.floor(u0 * R), cx1 = Math.floor(u1 * R), cy0 = Math.floor(v0 * R), cy1 = Math.floor(v1 * R);
        if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 4096) continue; // degenerate stretched triangle
        for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
          const key = cx * 100003 + cy;
          let c = this.cells.get(key);
          if (!c) this.cells.set(key, (c = []));
          c.push(mi, t);
        }
      }
    });
  }

  /** Triangle under (u, v): mesh and vertex indices, or null. */
  query(u: number, v: number): { mesh: THREE.Mesh; a: number; b: number; c: number } | null {
    const c = this.cells.get(Math.floor(u * this.res) * 100003 + Math.floor(v * this.res));
    if (!c) return null;
    for (let k = c.length - 2; k >= 0; k -= 2) { // last drawn wins
      const { mesh, idx } = this.tris[c[k]];
      const t = c[k + 1];
      const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, cc = idx ? idx[t * 3 + 2] : t * 3 + 2;
      const uv = mesh.geometry.getAttribute('uvView');
      const ax = uv.getX(a), ay = uv.getY(a), bx = uv.getX(b), by = uv.getY(b), cx = uv.getX(cc), cy = uv.getY(cc);
      const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (d === 0) continue;
      const w1 = ((u - ax) * (cy - ay) - (cx - ax) * (v - ay)) / d;
      const w2 = ((bx - ax) * (v - ay) - (u - ax) * (by - ay)) / d;
      if (w1 >= 0 && w2 >= 0 && w1 + w2 <= 1) return { mesh, a, b, c: cc };
    }
    return null;
  }
}

/** Texel ratio (UV units per scene unit) of one triangle. */
export function ratioOf(mesh: THREE.Mesh, a: number, b: number, c: number): number | null {
  return triangleRatio({ object: mesh, face: { a, b, c } } as unknown as THREE.Intersection);
}

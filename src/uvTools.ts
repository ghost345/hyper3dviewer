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
 * Computes texel density data for every mesh using the current uvView channel.
 * Writes per-vertex `texDensity` (area-weighted ratio) for the heatmap and
 * returns per-mesh statistics plus the area-weighted median ratio.
 */
export function computeUVStats(meshes: THREE.Mesh[]): { meshes: MeshUVStats[]; median: number; total: MeshUVStats } {
  const all: MeshUVStats[] = [];
  const samples: { r: number; w: number }[] = [];
  const total: MeshUVStats = { name: 'Total', worldArea: 0, uvArea: 0, ratio: 0, tris: 0, outside: false, tiles: new Set() };
  for (const m of meshes) {
    const g = m.geometry;
    const pos = g.getAttribute('position');
    const uv = g.getAttribute('uvView');
    if (!pos || !uv || !g.getAttribute('uv')) continue;
    m.updateWorldMatrix(true, false);
    const mw = m.matrixWorld;
    const dens = new Float32Array(pos.count);
    const wsum = new Float32Array(pos.count);
    const s: MeshUVStats = { name: m.name || '(mesh)', worldArea: 0, uvArea: 0, ratio: 0, tris: 0, outside: false, tiles: new Set() };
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
        for (const i of [a, b, c]) { dens[i] += r * wa; wsum[i] += wa; }
      }
    });
    for (let i = 0; i < dens.length; i++) dens[i] = wsum[i] > 0 ? dens[i] / wsum[i] : 0;
    g.setAttribute('texDensity', new THREE.BufferAttribute(dens, 1));
    s.ratio = s.worldArea > 0 ? Math.sqrt(s.uvArea / s.worldArea) : 0;
    all.push(s);
    total.worldArea += s.worldArea;
    total.uvArea += s.uvArea;
    total.tris += s.tris;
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

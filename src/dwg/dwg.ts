/**
 * AutoCAD DWG (and DXF) through LibreDWG (GPL-3, WebAssembly build @mlightcad/libredwg-web).
 *
 * Shown in 3D: 3DSOLID / REGION / SURFACE / BODY (ACIS, tessellated in ./acis.ts), MESH,
 * 3DFACE, polyface and polygon meshes (POLYLINE), SOLID/TRACE, and the line work
 * (LINE, ARC, CIRCLE, ELLIPSE, SPLINE, polylines) as lines. Blocks (INSERT, arrays) are
 * expanded, layers become groups, colors follow AutoCAD's BYLAYER/BYBLOCK rules.
 * Text, dimensions, hatches, images and proxy objects are skipped.
 */
import * as THREE from 'three';
import { acisToMesh, type AcisMesh } from './acis';

type Pt = { x: number; y: number; z?: number };
type AnyEnt = Record<string, any> & { type: string; handle: string; layer: string };

export interface DwgResult { root: THREE.Object3D; unitHint?: number; stats: Record<string, number> }

/** meters per drawing unit, by $INSUNITS */
const INSUNITS: Record<number, number> = {
  1: 0.0254, 2: 0.3048, 3: 1609.344, 4: 0.001, 5: 0.01, 6: 1, 7: 1000, 8: 2.54e-8, 9: 2.54e-5, 10: 0.9144,
  11: 1e-10, 12: 1e-9, 13: 1e-6, 14: 0.1, 15: 10, 16: 100, 17: 1e9, 18: 1.495978707e11, 19: 9.4607e15, 20: 3.0857e16, 21: 1200 / 3937,
};

/** AutoCAD Color Index to RGB */
function aci(i: number): number {
  const base = [0, 0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0x0000ff, 0xff00ff, 0xffffff, 0x808080, 0xc0c0c0];
  if (i >= 1 && i <= 9) return base[i];
  if (i >= 250 && i <= 255) return [0x333333, 0x5b5b5b, 0x848484, 0xadadad, 0xd6d6d6, 0xffffff][i - 250];
  if (i < 10 || i > 249) return 0xffffff;
  const k = i - 10, hue = Math.floor(k / 10) * 15, sub = k % 10;
  const val = [1, 1, 0.65, 0.65, 0.5, 0.5, 0.3, 0.3, 0.15, 0.15][sub];
  const c = new THREE.Color().setHSL(hue / 360, 1, 0.5);
  if (sub % 2) c.lerp(new THREE.Color(1, 1, 1), 0.5);
  c.multiplyScalar(val);
  return c.getHex();
}

/** AutoCAD's arbitrary axis algorithm: object coordinate system of an extrusion direction */
function ocs(n?: Pt): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (!n) return m;
  const N = new THREE.Vector3(n.x, n.y, n.z ?? 0);
  if (N.lengthSq() < 1e-20) return m;
  N.normalize();
  if (Math.abs(N.x) < 1e-12 && Math.abs(N.y) < 1e-12 && N.z > 0) return m;
  const ax = Math.abs(N.x) < 1 / 64 && Math.abs(N.y) < 1 / 64 ? new THREE.Vector3(0, 1, 0).cross(N) : new THREE.Vector3(0, 0, 1).cross(N);
  ax.normalize();
  const ay = N.clone().cross(ax).normalize();
  return m.makeBasis(ax, ay, N);
}

interface Ctx { m: THREE.Matrix4; layer: string; color: number; depth: number }
interface Bucket { tri: number[]; triFlat: boolean; lines: number[] }

let libP: Promise<any> | null = null;
async function libredwg(dir?: string) {
  if (!libP) libP = (async () => {
    const { LibreDwg } = await import('@mlightcad/libredwg-web');
    // without a folder the module finds its .wasm next to itself (Vite bundles it as an asset)
    return dir ? LibreDwg.create(dir.replace(/\/$/, '')) : LibreDwg.create();
  })().catch((e) => { libP = null; throw e; });
  return libP;
}

export async function loadDWG(data: Uint8Array, libDir: string | undefined, triangulate: Parameters<typeof acisToMesh>[1], dxf = false): Promise<DwgResult> {
  const lib = await libredwg(libDir);
  const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
  const dwg = lib.dwg_read_data(data, dxf ? Dwg_File_Type.DXF : Dwg_File_Type.DWG);
  if (!dwg) throw new Error(`LibreDWG could not read the ${dxf ? 'DXF' : 'DWG'} file`);
  let db: any;
  try { db = lib.convert(dwg); } finally { lib.dwg_free(dwg); }
  return buildScene(db, triangulate);
}

function buildScene(db: any, triangulate: Parameters<typeof acisToMesh>[1]): DwgResult {
  const stats: Record<string, number> = {};
  const count = (k: string, n = 1) => (stats[k] = (stats[k] ?? 0) + n);

  const layers = new Map<string, { color: number; hidden: boolean }>();
  for (const l of db.tables?.LAYER?.entries ?? []) {
    const ci = l.colorIndex;
    const color = ci >= 1 && ci <= 255 ? aci(ci) : typeof l.color === 'number' ? l.color : 0xffffff;
    layers.set(l.name, { color, hidden: !!l.off || !!l.frozen || ci < 0 });
  }
  const blocks = new Map<string, { base: Pt; entities: AnyEnt[] }>();
  for (const b of db.tables?.BLOCK_RECORD?.entries ?? []) blocks.set(b.name, { base: b.basePoint ?? { x: 0, y: 0, z: 0 }, entities: b.entities ?? [] });

  // ---- output collectors, kept in float64 world coordinates until the end
  const buckets = new Map<string, Map<number, Bucket>>(); // layer -> color -> bucket
  const bucket = (layer: string, color: number) => {
    let L = buckets.get(layer);
    if (!L) buckets.set(layer, (L = new Map()));
    let b = L.get(color);
    if (!b) L.set(color, (b = { tri: [], triFlat: true, lines: [] }));
    return b;
  };
  interface Inst { layer: string; color: number; name: string; geo: CachedGeo; m: THREE.Matrix4 }
  interface CachedGeo { pos: Float64Array; nrm?: Float32Array; idx?: number[]; center: THREE.Vector3; smooth: boolean }
  const instances: Inst[] = [];
  const geoCache = new Map<string, CachedGeo | null>();
  const bbMin = new THREE.Vector3(Infinity, Infinity, Infinity), bbMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const v = new THREE.Vector3();
  const grow = (p: THREE.Vector3) => { bbMin.min(p); bbMax.max(p); };

  const colorOf = (e: AnyEnt, ctx: Ctx, layer: string) => {
    if (typeof e.color === 'number' && e.color >= 0) return e.color; // true color
    const ci = e.colorIndex;
    if (ci === 0) return ctx.color; // BYBLOCK
    if (ci >= 1 && ci <= 255) return aci(ci);
    return layers.get(layer)?.color ?? 0xffffff; // BYLAYER
  };

  const pushTri = (b: Bucket, m: THREE.Matrix4, a: Pt, c: Pt, d: Pt) => {
    for (const p of [a, c, d]) {
      v.set(p.x, p.y, p.z ?? 0).applyMatrix4(m);
      b.tri.push(v.x, v.y, v.z);
      grow(v);
    }
  };
  const pushLine = (b: Bucket, m: THREE.Matrix4, pts: Pt[], closed = false) => {
    const n = pts.length;
    if (n < 2) return;
    let prev: THREE.Vector3 | null = null;
    for (let i = 0; i < n + (closed ? 1 : 0); i++) {
      const p = pts[i % n];
      const cur = new THREE.Vector3(p.x, p.y, p.z ?? 0).applyMatrix4(m);
      grow(cur);
      if (prev) b.lines.push(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z);
      prev = cur;
    }
  };
  const arcPts = (cx: number, cy: number, cz: number, r: number, a0: number, a1: number): Pt[] => {
    let sweep = a1 - a0;
    while (sweep <= 0) sweep += Math.PI * 2;
    const n = Math.max(2, Math.ceil(sweep / (Math.PI / 32)));
    const out: Pt[] = [];
    for (let i = 0; i <= n; i++) { const a = a0 + (sweep * i) / n; out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), z: cz }); }
    return out;
  };
  /** 2D polyline with bulges, in OCS */
  const bulgePts = (verts: { x: number; y: number; bulge?: number }[], z: number, closed: boolean): Pt[] => {
    const out: Pt[] = [];
    const n = verts.length;
    for (let i = 0; i < n; i++) {
      const p = verts[i];
      out.push({ x: p.x, y: p.y, z });
      if (i === n - 1 && !closed) break;
      const q = verts[(i + 1) % n];
      const b = p.bulge ?? 0;
      if (Math.abs(b) < 1e-9) continue;
      const th = 4 * Math.atan(b);
      const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
      if (d < 1e-12) continue;
      const r = d / (2 * Math.sin(th / 2));
      const a0 = Math.atan2(dy, dx) + Math.PI / 2 - th / 2;
      const cx = p.x + r * Math.cos(a0), cy = p.y + r * Math.sin(a0);
      const s0 = Math.atan2(p.y - cy, p.x - cx);
      const seg = Math.max(2, Math.ceil(Math.abs(th) / (Math.PI / 16)));
      const R = Math.abs(r);
      for (let k = 1; k < seg; k++) { const a = s0 + (th * k) / seg; out.push({ x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), z }); }
    }
    return out;
  };

  const acisGeo = (e: AnyEnt): CachedGeo | null => {
    const key = e.handle + ':' + e.type;
    if (geoCache.has(key)) return geoCache.get(key)!;
    let g: CachedGeo | null = null;
    const src = e.sabBytes ?? e.data;
    if (src && (typeof src === 'string' ? src.length : src.byteLength)) {
      try {
        const mesh: AcisMesh = acisToMesh(src, triangulate);
        count('ACIS faces', mesh.faces);
        if (mesh.approx) count('ACIS faces approximated', mesh.approx);
        for (const k in mesh.approxKinds) count('unsupported surface: ' + k.replace(/^trim:/, ''), mesh.approxKinds[k]);
        if (mesh.idx.length) g = cachedGeo(mesh.pos, mesh.idx, new Float32Array(mesh.nrm), true);
      } catch (err) {
        count('ACIS errors');
        console.warn('DWG: ACIS data of', e.type, e.handle, 'not read:', err);
      }
    } else count('ACIS without data');
    geoCache.set(key, g);
    return g;
  };
  const cachedGeo = (pos: number[], idx: number[] | undefined, nrm: Float32Array | undefined, smooth: boolean): CachedGeo => {
    const c = new THREE.Vector3();
    const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i < pos.length; i += 3) { v.set(pos[i], pos[i + 1], pos[i + 2]); lo.min(v); hi.max(v); }
    c.addVectors(lo, hi).multiplyScalar(0.5);
    return { pos: Float64Array.from(pos), idx, nrm, center: c, smooth };
  };
  const meshGeo = (e: AnyEnt): CachedGeo | null => {
    const key = e.handle + ':MESH';
    if (geoCache.has(key)) return geoCache.get(key)!;
    const vs: ArrayLike<number> = e.vertices ?? [];
    const fs: ArrayLike<number> = e.faces ?? [];
    const pos = Array.from(vs as any) as number[];
    const nv = Math.floor(pos.length / 3);
    const idx: number[] = [];
    for (let i = 0; i < fs.length;) {
      const n = fs[i++];
      if (!(n >= 3) || i + n > fs.length) break;
      const f = Array.from({ length: n }, (_, k) => fs[i + k]);
      i += n;
      if (f.some((x) => x >= nv)) continue;
      for (let k = 1; k + 1 < n; k++) idx.push(f[0], f[k], f[k + 1]);
    }
    const g = idx.length ? cachedGeo(pos, idx, undefined, true) : null;
    if ((e.subdivisionLevel ?? 0) > 0) count('MESH shown without smoothing');
    geoCache.set(key, g);
    return g;
  };

  const walk = (ents: AnyEnt[], ctx: Ctx) => {
    for (const e of ents) {
      try { entity(e, ctx); } catch (err) { count('errors'); console.warn('DWG: entity', e.type, e.handle, err); }
    }
  };

  const entity = (e: AnyEnt, ctx: Ctx) => {
    if (e.isInPaperSpace || e.isVisible === false) return;
    // entities on layer 0 inside a block take the layer of the INSERT
    const layer = ctx.depth > 0 && (e.layer === '0' || !e.layer) ? ctx.layer : e.layer || '0';
    if (layers.get(layer)?.hidden) return;
    const color = colorOf(e, ctx, layer);
    const m = ctx.m;
    const z = (p: Pt) => p.z ?? 0;
    switch (e.type) {
      case '3DSOLID': case 'REGION': case 'SURFACE': case 'BODY': {
        count(e.type);
        const g = acisGeo(e);
        if (g) instances.push({ layer, color, name: e.type === '3DSOLID' ? 'Solid' : e.type === 'REGION' ? 'Region' : e.type === 'SURFACE' ? 'Surface' : 'Body', geo: g, m: m.clone() });
        break;
      }
      case 'MESH': {
        count('MESH');
        const g = meshGeo(e);
        if (g) instances.push({ layer, color, name: 'Mesh', geo: g, m: m.clone() });
        break;
      }
      case '3DFACE': {
        count('3DFACE');
        const b = bucket(layer, color);
        pushTri(b, m, e.corner1, e.corner2, e.corner3);
        const c4 = e.corner4;
        if (c4 && (c4.x !== e.corner3.x || c4.y !== e.corner3.y || z(c4) !== z(e.corner3))) pushTri(b, m, e.corner1, e.corner3, c4);
        break;
      }
      case 'SOLID': case 'TRACE': {
        count(e.type);
        const mm = m.clone().multiply(ocs(e.extrusionDirection));
        const el = (p: Pt) => ({ x: p.x, y: p.y, z: p.z ?? 0 });
        const b = bucket(layer, color);
        const c1 = el(e.corner1), c2 = el(e.corner2), c3 = el(e.corner3), c4 = e.corner4 ? el(e.corner4) : c3;
        pushTri(b, mm, c1, c2, c3);
        if (c4.x !== c3.x || c4.y !== c3.y) pushTri(b, mm, c2, c4, c3);
        break;
      }
      case 'POLYLINE2D': case 'POLYLINE3D': {
        const flag = e.flag ?? 0;
        const verts: any[] = e.vertices ?? [];
        if (flag & 64) {
          count('polyface mesh');
          const pts = verts.filter((q) => (q.flag & 64) || q.polyfaceIndex0 === undefined);
          const faces = verts.filter((q) => q.polyfaceIndex0 !== undefined && !(q.flag & 64));
          const b = bucket(layer, color);
          for (const f of faces) {
            const ids = [f.polyfaceIndex0, f.polyfaceIndex1, f.polyfaceIndex2, f.polyfaceIndex3].map((i) => Math.abs(i ?? 0)).filter((i) => i > 0 && i <= pts.length);
            for (let k = 1; k + 1 < ids.length; k++) pushTri(b, m, pts[ids[0] - 1], pts[ids[k] - 1], pts[ids[k + 1] - 1]);
          }
        } else if (flag & 16) {
          count('polygon mesh');
          const M = e.meshMVertexCount ?? 0, N = e.meshNVertexCount ?? 0;
          const pts = verts.filter((q) => !(q.flag & 16) || true);
          if (M >= 2 && N >= 2 && pts.length >= M * N) {
            const b = bucket(layer, color);
            const at = (i: number, j: number) => pts[(i % M) * N + (j % N)];
            const mi = flag & 1 ? M : M - 1, nj = flag & 32 ? N : N - 1;
            for (let i = 0; i < mi; i++) for (let j = 0; j < nj; j++) {
              pushTri(b, m, at(i, j), at(i + 1, j), at(i + 1, j + 1));
              pushTri(b, m, at(i, j), at(i + 1, j + 1), at(i, j + 1));
            }
          }
        } else if (e.type === 'POLYLINE3D' || flag & 8) {
          count('polyline');
          pushLine(bucket(layer, color), m, verts.filter((q) => !(q.flag & 16)), !!(flag & 1));
        } else {
          count('polyline');
          const mm = m.clone().multiply(ocs(e.extrusionDirection));
          const pts = bulgePts(verts, e.elevation ?? verts[0]?.z ?? 0, !!(flag & 1));
          pushLine(bucket(layer, color), mm, pts, !!(flag & 1));
        }
        break;
      }
      case 'LWPOLYLINE': {
        count('polyline');
        const mm = m.clone().multiply(ocs(e.extrusionDirection));
        const closed = !!(e.flag & 1);
        pushLine(bucket(layer, color), mm, bulgePts(e.vertices ?? [], e.elevation ?? 0, closed), closed);
        break;
      }
      case 'LINE':
        count('line');
        pushLine(bucket(layer, color), m, [e.startPoint, e.endPoint]);
        break;
      case 'ARC': case 'CIRCLE': {
        count(e.type === 'ARC' ? 'arc' : 'circle');
        const mm = m.clone().multiply(ocs(e.extrusionDirection));
        const c = e.center;
        const pts = e.type === 'ARC' ? arcPts(c.x, c.y, z(c), e.radius, e.startAngle, e.endAngle) : arcPts(c.x, c.y, z(c), e.radius, 0, Math.PI * 2);
        pushLine(bucket(layer, color), mm, pts);
        break;
      }
      case 'ELLIPSE': {
        count('ellipse');
        const C = new THREE.Vector3(e.center.x, e.center.y, z(e.center));
        const A = new THREE.Vector3(e.majorAxisEndPoint.x, e.majorAxisEndPoint.y, z(e.majorAxisEndPoint));
        const n = e.extrusionDirection ? new THREE.Vector3(e.extrusionDirection.x, e.extrusionDirection.y, e.extrusionDirection.z ?? 1) : new THREE.Vector3(0, 0, 1);
        if (n.lengthSq() < 1e-20) n.set(0, 0, 1);
        const B = n.normalize().clone().cross(A).multiplyScalar(e.axisRatio ?? 1);
        let a0 = e.startAngle ?? 0, a1 = e.endAngle ?? Math.PI * 2;
        while (a1 <= a0) a1 += Math.PI * 2;
        const seg = Math.max(2, Math.ceil((a1 - a0) / (Math.PI / 32)));
        const pts: Pt[] = [];
        for (let i = 0; i <= seg; i++) {
          const t = a0 + ((a1 - a0) * i) / seg;
          const p = C.clone().addScaledVector(A, Math.cos(t)).addScaledVector(B, Math.sin(t));
          pts.push(p);
        }
        pushLine(bucket(layer, color), m, pts);
        break;
      }
      case 'SPLINE': {
        count('spline');
        pushLine(bucket(layer, color), m, splinePts(e), !!(e.flag & 1));
        break;
      }
      case 'INSERT': {
        count('block reference');
        const blk = blocks.get(e.name);
        if (!blk || ctx.depth > 16) break;
        const base = blk.base;
        const cols = Math.max(1, e.columnCount ?? 1), rows = Math.max(1, e.rowCount ?? 1);
        const ip = e.insertionPoint;
        const insLayer = layer;
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
          const mm = m.clone()
            .multiply(ocs(e.extrusionDirection))
            .multiply(new THREE.Matrix4().makeTranslation(ip.x, ip.y, z(ip)))
            .multiply(new THREE.Matrix4().makeRotationZ(e.rotation ?? 0))
            .multiply(new THREE.Matrix4().makeTranslation(c * (e.columnSpacing ?? 0), r * (e.rowSpacing ?? 0), 0))
            .multiply(new THREE.Matrix4().makeScale(e.xScale || 1, e.yScale || 1, e.zScale || 1))
            .multiply(new THREE.Matrix4().makeTranslation(-base.x, -base.y, -(base.z ?? 0)));
          walk(blk.entities, { m: mm, layer: insLayer, color, depth: ctx.depth + 1 });
        }
        break;
      }
      case 'TEXT': case 'MTEXT': case 'DIMENSION': case 'HATCH': case 'ATTDEF': case 'ATTRIB': case 'LEADER': case 'MULTILEADER':
      case 'TOLERANCE': case 'ACAD_TABLE': case 'IMAGE': case 'WIPEOUT': case 'VIEWPORT': case 'POINT': case 'XLINE': case 'RAY':
        count('skipped: ' + e.type);
        break;
      default:
        count('skipped: ' + e.type);
    }
  };

  const model = blocks.get('*Model_Space') ?? blocks.get('*MODEL_SPACE');
  const top: AnyEnt[] = model?.entities?.length ? model.entities : (db.entities ?? []);
  walk(top, { m: new THREE.Matrix4(), layer: '0', color: 0xffffff, depth: 0 });

  // instance bounds
  for (const it of instances) {
    const g = it.geo;
    for (let i = 0; i < g.pos.length; i += 3 * Math.max(1, Math.floor(g.pos.length / 3 / 64))) { v.set(g.pos[i], g.pos[i + 1], g.pos[i + 2]).applyMatrix4(it.m); grow(v); }
  }

  // ---- three.js scene; far-away drawings are moved to the origin (float32 precision)
  const origin = new THREE.Vector3();
  if (isFinite(bbMin.x)) {
    const c = bbMin.clone().add(bbMax).multiplyScalar(0.5);
    const size = bbMax.distanceTo(bbMin);
    if (c.length() > Math.max(size, 1e-9) * 2) origin.copy(c);
  }
  const root = new THREE.Group();
  root.name = 'DWG';
  root.rotation.x = -Math.PI / 2; // AutoCAD is Z-up
  const layerGroups = new Map<string, THREE.Group>();
  const groupOf = (layer: string) => {
    let g = layerGroups.get(layer);
    if (!g) { g = new THREE.Group(); g.name = layer; layerGroups.set(layer, g); }
    return g;
  };
  const mats = new Map<string, THREE.Material>();
  const surfMat = (color: number) => {
    const k = 's' + color;
    if (!mats.has(k)) {
      const c = new THREE.Color(color === 0xffffff ? 0xd8d8d8 : color);
      mats.set(k, Object.assign(new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0, side: THREE.DoubleSide }), { name: '#' + c.getHexString() }));
    }
    return mats.get(k)!;
  };
  const lineMat = (color: number) => {
    const k = 'l' + color;
    if (!mats.has(k)) mats.set(k, new THREE.LineBasicMaterial({ color }));
    return mats.get(k)!;
  };
  const shift = new THREE.Matrix4().makeTranslation(-origin.x, -origin.y, -origin.z);
  const f32 = (a: number[]) => {
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i += 3) { out[i] = a[i] - origin.x; out[i + 1] = a[i + 1] - origin.y; out[i + 2] = a[i + 2] - origin.z; }
    return out;
  };
  const builtGeo = new Map<CachedGeo, THREE.BufferGeometry>();
  for (const it of instances) {
    let geo = builtGeo.get(it.geo);
    if (!geo) {
      const g = it.geo;
      geo = new THREE.BufferGeometry();
      const p = new Float32Array(g.pos.length);
      for (let i = 0; i < p.length; i += 3) { p[i] = g.pos[i] - g.center.x; p[i + 1] = g.pos[i + 1] - g.center.y; p[i + 2] = g.pos[i + 2] - g.center.z; }
      geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
      if (g.idx) geo.setIndex(g.idx);
      if (g.nrm) geo.setAttribute('normal', new THREE.BufferAttribute(g.nrm, 3));
      else geo.computeVertexNormals();
      builtGeo.set(it.geo, geo);
    }
    const mesh = new THREE.Mesh(geo, surfMat(it.color));
    mesh.name = it.name;
    const world = shift.clone().multiply(it.m).multiply(new THREE.Matrix4().makeTranslation(it.geo.center.x, it.geo.center.y, it.geo.center.z));
    world.decompose(mesh.position, mesh.quaternion, mesh.scale);
    groupOf(it.layer).add(mesh);
  }
  for (const [layer, L] of buckets) for (const [color, b] of L) {
    if (b.tri.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f32(b.tri), 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, surfMat(color));
      mesh.name = 'Faces';
      groupOf(layer).add(mesh);
    }
    if (b.lines.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(f32(b.lines), 3));
      const ls = new THREE.LineSegments(geo, lineMat(color));
      ls.name = 'Lines';
      groupOf(layer).add(ls);
    }
  }
  for (const [, g] of [...layerGroups].sort((a, b) => a[0].localeCompare(b[0]))) root.add(g);
  if (!root.children.length) throw new Error('No 3D or line geometry in model space');
  const u = db.header?.INSUNITS;
  return { root, unitHint: INSUNITS[u as number], stats };
}

/** SPLINE entity to a polyline: NURBS from control points, or straight through fit points */
function splinePts(e: AnyEnt): Pt[] {
  const cps: Pt[] = e.controlPoints ?? [];
  const deg: number = e.degree ?? 3;
  const knots: number[] = e.knots ?? [];
  if (cps.length > deg && knots.length === cps.length + deg + 1) {
    const w: number[] = e.weights?.length === cps.length ? e.weights : cps.map(() => 1);
    const t0 = knots[deg], t1 = knots[cps.length];
    const n = Math.min(400, Math.max(16, cps.length * 8));
    const out: Pt[] = [];
    for (let i = 0; i <= n; i++) {
      const t = Math.min(t1, t0 + ((t1 - t0) * i) / n);
      // de Boor
      let k = deg;
      while (k < cps.length - 1 && t >= knots[k + 1]) k++;
      const d = Array.from({ length: deg + 1 }, (_, j) => {
        const p = cps[k - deg + j], ww = w[k - deg + j];
        return [p.x * ww, p.y * ww, (p.z ?? 0) * ww, ww];
      });
      for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
        const i0 = k - deg + j;
        const den = knots[i0 + deg - r + 1] - knots[i0];
        const a = den === 0 ? 0 : (t - knots[i0]) / den;
        for (let c = 0; c < 4; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
      }
      const q = d[deg];
      out.push({ x: q[0] / q[3], y: q[1] / q[3], z: q[2] / q[3] });
    }
    return out;
  }
  const fit: Pt[] = e.fitPoints ?? [];
  return fit.length >= 2 ? fit : cps;
}

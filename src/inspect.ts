import * as THREE from 'three';
import { ensureViewAttributes, patchMaterial } from './shaderPatch';

/**
 * Mesh / UV inspection: UV seams, open borders, flipped and overlapping UV triangles.
 * All overlays carry a `uvView` attribute so they follow the model <-> UV morph.
 */

export interface UVIssueStats {
  tris: number;
  flipped: number;
  overlapped: number;
  seamEdges: number;
  borderEdges: number;
}

function triIndex(g: THREE.BufferGeometry): ArrayLike<number> {
  const idx = g.getIndex();
  if (idx) return idx.array as ArrayLike<number>;
  const n = g.getAttribute('position').count;
  const a = new Uint32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  return a;
}

/** Welds vertices by position so edges can be matched across UV splits. */
function weldIds(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Uint32Array {
  const n = pos.count;
  const ids = new Uint32Array(n);
  const box = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute);
  const q = 1e5 / Math.max(box.getSize(new THREE.Vector3()).length(), 1e-9);
  const map = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) * q)},${Math.round(pos.getY(i) * q)},${Math.round(pos.getZ(i) * q)}`;
    let id = map.get(k);
    if (id === undefined) { id = map.size; map.set(k, id); }
    ids[i] = id;
  }
  return ids;
}

export interface MeshInspection {
  stats: UVIssueStats;
  seams: THREE.LineSegments | null;
  issues: THREE.Mesh | null;
  /** per-triangle flags: 1 flipped, 2 overlapped */
  flags: Uint8Array;
}

const seamMat = new THREE.LineBasicMaterial({ color: 0xffd400, transparent: true, depthWrite: false, toneMapped: false });
const borderMat = new THREE.LineBasicMaterial({ color: 0xff3df0, transparent: true, depthWrite: false, toneMapped: false });
patchMaterial(seamMat, { mode: 'overlay' });
patchMaterial(borderMat, { mode: 'overlay' });
const issueMat = new THREE.MeshBasicMaterial({
  vertexColors: true, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false,
});
patchMaterial(issueMat, { mode: 'overlay' });

export const ISSUE_COLORS = { flipped: new THREE.Color(0x3d7bff), overlap: new THREE.Color(0xff2a2a), both: new THREE.Color(0xffa000) };

export function inspectMesh(mesh: THREE.Mesh): MeshInspection {
  const g = mesh.geometry;
  const pos = g.getAttribute('position');
  const uv = g.getAttribute('uvView');
  const idx = triIndex(g);
  const triCount = Math.floor(idx.length / 3);
  const flags = new Uint8Array(triCount);
  const stats: UVIssueStats = { tris: triCount, flipped: 0, overlapped: 0, seamEdges: 0, borderEdges: 0 };
  const hasUV = !!g.getAttribute('uv') && !!uv;

  // ---- seams & borders
  const ids = weldIds(pos);
  const N = ids.reduce((m, v) => Math.max(m, v), 0) + 1;
  // edge -> first occurrence [vA, vB] (vertex indices ordered by weld id) + whether a UV mismatch was seen
  const edges = new Map<number, { a: number; b: number; n: number; seam: boolean; more?: number[] }>();
  const uvEq = (i: number, j: number) => !hasUV || (Math.abs(uv.getX(i) - uv.getX(j)) < 1e-6 && Math.abs(uv.getY(i) - uv.getY(j)) < 1e-6);
  for (let t = 0; t < triCount; t++) {
    for (let e = 0; e < 3; e++) {
      let i = idx[t * 3 + e], j = idx[t * 3 + ((e + 1) % 3)];
      let a = ids[i], b = ids[j];
      if (a === b) continue;
      if (a > b) { [a, b] = [b, a]; [i, j] = [j, i]; }
      const key = a * N + b;
      const ex = edges.get(key);
      if (!ex) edges.set(key, { a: i, b: j, n: 1, seam: false });
      else {
        ex.n++;
        if (!(uvEq(ex.a, i) && uvEq(ex.b, j))) {
          ex.seam = true;
          (ex.more ??= []).push(i, j);
        }
      }
    }
  }
  const sp: number[] = [], suv: number[] = [], bp: number[] = [], buv: number[] = [];
  const sIdx: number[] = [], bIdx: number[] = [];
  const push = (P: number[], UV: number[], i: number) => {
    (P === sp ? sIdx : bIdx).push(i);
    P.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    UV.push(hasUV ? uv.getX(i) : 0, hasUV ? uv.getY(i) : 0);
  };
  for (const e of edges.values()) {
    if (e.n === 1) { stats.borderEdges++; push(bp, buv, e.a); push(bp, buv, e.b); }
    else if (e.seam) {
      stats.seamEdges++;
      push(sp, suv, e.a); push(sp, suv, e.b);
      for (let k = 0; k < e.more!.length; k += 2) { push(sp, suv, e.more![k]); push(sp, suv, e.more![k + 1]); }
    }
  }
  const lines = (P: number[], UV: number[], mat: THREE.Material, src: number[]) => {
    const lg = new THREE.BufferGeometry();
    lg.userData.src = Uint32Array.from(src); // source vertex per line vertex, for re-skinning
    lg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    lg.setAttribute('uvView', new THREE.Float32BufferAttribute(UV, 2));
    ensureViewAttributes(lg);
    const l = new THREE.LineSegments(lg, mat);
    l.frustumCulled = false;
    l.renderOrder = 3;
    l.userData.h3helper = true;
    l.raycast = () => {};
    return l;
  };
  let seams: THREE.LineSegments | null = null;
  if (sp.length || bp.length) {
    seams = lines(sp, suv, seamMat, sIdx);
    if (bp.length) seams.add(lines(bp, buv, borderMat, bIdx));
  }

  // ---- flipped & overlapping UV triangles
  let issues: THREE.Mesh | null = null;
  if (hasUV) {
    mesh.updateWorldMatrix(true, false);
    const mirror = mesh.matrixWorld.determinant() < 0 ? -1 : 1;
    const area = new Float32Array(triCount);
    let umin = Infinity, vmin = Infinity, umax = -Infinity, vmax = -Infinity;
    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const u0 = uv.getX(a), v0 = uv.getY(a), u1 = uv.getX(b), v1 = uv.getY(b), u2 = uv.getX(c), v2 = uv.getY(c);
      area[t] = ((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)) * mirror;
      if (area[t] < -1e-12) { flags[t] |= 1; stats.flipped++; }
      umin = Math.min(umin, u0, u1, u2); umax = Math.max(umax, u0, u1, u2);
      vmin = Math.min(vmin, v0, v1, v2); vmax = Math.max(vmax, v0, v1, v2);
    }
    // Rasterize UV triangles into a coverage grid; a pixel hit twice means overlap.
    const span = Math.max(umax - umin, vmax - vmin, 1e-6);
    const R = Math.min(2048, Math.max(256, Math.round(1024 * span)));
    const W = Math.max(1, Math.ceil(((umax - umin) / span) * R)), H = Math.max(1, Math.ceil(((vmax - vmin) / span) * R));
    const s = R / span;
    const cov = new Uint8Array(W * H);
    const raster = (t: number, test: boolean): boolean => {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const x0 = (uv.getX(a) - umin) * s, y0 = (uv.getY(a) - vmin) * s;
      const x1 = (uv.getX(b) - umin) * s, y1 = (uv.getY(b) - vmin) * s;
      const x2 = (uv.getX(c) - umin) * s, y2 = (uv.getY(c) - vmin) * s;
      const d = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(d) < 1e-9) return false;
      const sg = d > 0 ? 1 : -1;
      // keep samples 0.25 px inside every edge so neighbours sharing an edge never count as overlap
      const e0 = 0.25 * Math.hypot(x2 - x1, y2 - y1), e1 = 0.25 * Math.hypot(x0 - x2, y0 - y2), e2 = 0.25 * Math.hypot(x1 - x0, y1 - y0);
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * sg;
          const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * sg;
          const w2 = ((x0 - px) * (y1 - py) - (x1 - px) * (y0 - py)) * sg;
          if (w0 > e0 && w1 > e1 && w2 > e2) {
            const k = y * W + x;
            if (test) { if (cov[k] > 1) return true; }
            else if (cov[k] < 255) cov[k]++;
          }
        }
      }
      return false;
    };
    for (let t = 0; t < triCount; t++) raster(t, false);
    for (let t = 0; t < triCount; t++) if (raster(t, true)) { flags[t] |= 2; stats.overlapped++; }

    if (stats.flipped || stats.overlapped) {
      const n = stats.flipped + stats.overlapped; // upper bound
      const P = new Float32Array(n * 9), UV = new Float32Array(n * 6), C = new Float32Array(n * 9);
      const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh;
      const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
      const SI = skinned && si ? new Float32Array(n * 12) : null, SW = skinned && sw ? new Float32Array(n * 12) : null;
      let o = 0;
      for (let t = 0; t < triCount; t++) {
        if (!flags[t]) continue;
        const col = flags[t] === 3 ? ISSUE_COLORS.both : flags[t] === 2 ? ISSUE_COLORS.overlap : ISSUE_COLORS.flipped;
        for (let k = 0; k < 3; k++) {
          const v = idx[t * 3 + k];
          P.set([pos.getX(v), pos.getY(v), pos.getZ(v)], o * 3);
          UV.set([uv.getX(v), uv.getY(v)], o * 2);
          C.set([col.r, col.g, col.b], o * 3);
          if (SI && SW) {
            SI.set([si!.getX(v), si!.getY(v), si!.getZ(v), si!.getW(v)], o * 4);
            SW.set([sw!.getX(v), sw!.getY(v), sw!.getZ(v), sw!.getW(v)], o * 4);
          }
          o++;
        }
      }
      const ig = new THREE.BufferGeometry();
      ig.setAttribute('position', new THREE.BufferAttribute(P.subarray(0, o * 3), 3));
      ig.setAttribute('uvView', new THREE.BufferAttribute(UV.subarray(0, o * 2), 2));
      ig.setAttribute('color', new THREE.BufferAttribute(C.subarray(0, o * 3), 3));
      if (SI && SW) {
        ig.setAttribute('skinIndex', new THREE.BufferAttribute(SI.subarray(0, o * 4), 4));
        ig.setAttribute('skinWeight', new THREE.BufferAttribute(SW.subarray(0, o * 4), 4));
        const sm = new THREE.SkinnedMesh(ig, issueMat);
        sm.bindMode = (mesh as THREE.SkinnedMesh).bindMode;
        sm.bind((mesh as THREE.SkinnedMesh).skeleton, (mesh as THREE.SkinnedMesh).bindMatrix);
        issues = sm;
      } else issues = new THREE.Mesh(ig, issueMat);
      ensureViewAttributes(ig);
      issues.frustumCulled = false;
      issues.renderOrder = 2;
      issues.userData.h3helper = true;
      issues.raycast = () => {};
    }
  }
  return { stats, seams, issues, flags };
}

export function disposeInspection(i: MeshInspection) {
  i.seams?.traverse((o: any) => o.geometry?.dispose());
  i.seams?.removeFromParent();
  i.issues?.geometry.dispose();
  i.issues?.removeFromParent();
}

const _v = new THREE.Vector3();
/** Moves seam lines of a skinned/morphed mesh to the current pose. */
export function poseSeams(seams: THREE.LineSegments, mesh: THREE.Mesh) {
  seams.traverse((o) => {
    const l = o as THREE.LineSegments;
    const src = l.geometry?.userData?.src as Uint32Array | undefined;
    if (!src) return;
    const p = l.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < src.length; i++) {
      mesh.getVertexPosition(src[i], _v);
      p.setXYZ(i, _v.x, _v.y, _v.z);
    }
    p.needsUpdate = true;
  });
}

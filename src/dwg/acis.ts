/**
 * ACIS modeler data (the B-rep inside AutoCAD 3DSOLID / REGION / SURFACE / BODY entities)
 * read from SAT text or SAB binary and turned into triangles.
 *
 * There is no open ACIS kernel, so this is a small tessellator of its own:
 * - faces on planes, cones/cylinders, spheres, tori and B-spline surfaces (exact NURBS data,
 *   or the NURBS approximation ACIS keeps with blend/procedural surfaces such as fillets);
 * - edges on lines, ellipses/circles and B-spline curves (intcurve);
 * - faces are trimmed by their loops in the surface's parameter space, periodic surfaces
 *   (a cylinder between two circles, a sphere cap, a torus fillet) included.
 * What it cannot read (a procedural surface without NURBS data) falls back to a flat patch
 * over the face's boundary, and counts as approximated.
 */

export type V3 = [number, number, number];

// ------------------------------------------------------------------ small vector math
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const TAU = Math.PI * 2;

/** Any unit vector perpendicular to n. */
function perp(n: V3): V3 {
  const a: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return norm(cross(n, a));
}

// ------------------------------------------------------------------ tokens
class Ptr { i: number; constructor(i: number) { this.i = i; } }
class Enum { v: number; constructor(v: number) { this.v = v; } }
type Tok = number | string | boolean | Ptr | Enum;
interface Rec { name: string; t: Tok[] }
interface Doc { version: number; unitsMm: number; recs: Rec[] }

const NUM_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

function parseSAT(text: string): Doc {
  // header: "version nrec nent flags", product strings, "units-in-mm restol nortol"
  let p = 0;
  const line = () => { const e = text.indexOf('\n', p); const s = text.slice(p, e < 0 ? text.length : e); p = e < 0 ? text.length : e + 1; return s; };
  const h1 = line().trim().split(/\s+/).map(Number);
  line();
  const h3 = line().trim().split(/\s+/);
  const version = h1[0] || 400;
  let unitsMm = Number(h3[0]);
  if (!isFinite(unitsMm) || unitsMm <= 0) unitsMm = 1;
  const recs: Rec[] = [];
  let cur: Tok[] = [];
  const n = text.length;
  const isWs = (c: number) => c === 32 || c === 10 || c === 13 || c === 9;
  while (p < n) {
    const c = text.charCodeAt(p);
    if (isWs(c)) { p++; continue; }
    if (c === 35 /* # */) {
      p++;
      if (cur.length) {
        let k = 0;
        if (typeof cur[0] === 'number') k = 1; // optional "-12" record index
        const name = cur[k];
        if (typeof name === 'string') {
          if (/^End-of-|^Begin-of-ACIS-History/.test(name)) break;
          recs.push({ name, t: cur.slice(k + 1) });
        }
      }
      cur = [];
      continue;
    }
    if (c === 36 /* $ */) {
      let e = p + 1;
      while (e < n && !isWs(text.charCodeAt(e)) && text.charCodeAt(e) !== 35) e++;
      cur.push(new Ptr(parseInt(text.slice(p + 1, e), 10)));
      p = e;
      continue;
    }
    if (c === 64 /* @ */) {
      let e = p + 1;
      while (e < n && text.charCodeAt(e) >= 48 && text.charCodeAt(e) <= 57) e++;
      const cnt = parseInt(text.slice(p + 1, e), 10) || 0;
      cur.push(text.slice(e + 1, e + 1 + cnt));
      p = e + 1 + cnt;
      continue;
    }
    let e = p;
    while (e < n && !isWs(text.charCodeAt(e)) && text.charCodeAt(e) !== 35) e++;
    const w = text.slice(p, e);
    p = e;
    cur.push(NUM_RE.test(w) ? Number(w) : w);
  }
  return { version, unitsMm, recs };
}

function parseSAB(b: Uint8Array): Doc {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const head = new TextDecoder('latin1').decode(b.subarray(0, 16));
  let p: number;
  let wide = false;
  if (head.startsWith('ACIS BinaryFile')) p = 15;
  else if (head.startsWith('ASM BinaryFile')) { wide = head[14] === '8'; p = 15; }
  else throw new Error('not SAB');
  const dec = new TextDecoder('utf-8');
  const i32 = () => { const v = dv.getInt32(p, true); p += 4; return v; };
  const int = () => { if (wide) { const v = Number(dv.getBigInt64(p, true)); p += 8; return v; } return i32(); };
  const f64 = () => { const v = dv.getFloat64(p, true); p += 8; return v; };
  const str = (cnt: number) => { const s = dec.decode(b.subarray(p, p + cnt)); p += cnt; return s; };
  const version = i32();
  i32(); i32(); i32();
  const tagStr = () => { if (b[p++] !== 7) throw new Error('SAB header'); return str(b[p++]); };
  const tagDbl = () => { if (b[p++] !== 6) throw new Error('SAB header'); return f64(); };
  tagStr(); tagStr(); tagStr();
  let unitsMm = tagDbl();
  tagDbl(); tagDbl();
  if (!isFinite(unitsMm) || unitsMm <= 0) unitsMm = 1;
  const recs: Rec[] = [];
  outer: while (p < b.length) {
    const t: Tok[] = [];
    let name = '';
    const parts: string[] = [];
    for (;;) {
      if (p >= b.length) break outer;
      const tag = b[p++];
      switch (tag) {
        case 0x04: t.push(int()); break;
        case 0x06: case 0x17: t.push(f64()); break;
        case 0x07: t.push(str(b[p++])); break;
        case 0x08: t.push(str(dv.getUint16(p, true))); p += 2; break;
        case 0x09: case 0x12: { const cnt = dv.getUint32(p, true); p += 4; t.push(str(cnt)); break; }
        case 0x0a: t.push(true); break;
        case 0x0b: t.push(false); break;
        case 0x0c: t.push(new Ptr(int())); break;
        case 0x0d: {
          parts.push(str(b[p++]));
          if (!name) name = parts.join('-'); else t.push(parts.join('-'));
          parts.length = 0;
          break;
        }
        case 0x0e: parts.push(str(b[p++])); break;
        case 0x0f: t.push('{'); break;
        case 0x10: t.push('}'); break;
        case 0x11: break;
        case 0x13: case 0x14: t.push(f64(), f64(), f64()); break;
        case 0x15: t.push(new Enum(int())); break;
        default: throw new Error(`SAB: unknown tag 0x${tag.toString(16)}`);
      }
      if (tag === 0x11) break;
    }
    if (/^End-of-|^Begin-of-ACIS-History/.test(name)) break;
    recs.push({ name, t });
  }
  return { version, unitsMm, recs };
}

// ------------------------------------------------------------------ record reading
class Cur {
  i = 0;
  t: Tok[];
  constructor(t: Tok[]) { this.t = t; }
  get done() { return this.i >= this.t.length; }
  peek() { return this.t[this.i]; }
  ptr(): number {
    const v = this.t[this.i];
    if (v instanceof Ptr) { this.i++; return v.i; }
    return -1;
  }
  num(): number {
    const v = this.t[this.i++];
    if (typeof v === 'number') return v;
    if (v instanceof Enum) return v.v;
    return NaN;
  }
  optNum() { const v = this.t[this.i]; if (typeof v === 'number') { this.i++; return v; } return undefined; }
  vec(): V3 { return [this.num(), this.num(), this.num()]; }
  /** reversed/double/...: a SAB bool, or a SAT word compared with the "true" word */
  bool(yes: string): boolean {
    const v = this.t[this.i++];
    if (typeof v === 'boolean') return v;
    if (v instanceof Enum) return v.v !== 0;
    return v === yes;
  }
  interval(): number | undefined {
    const v = this.t[this.i];
    if (v === 'I' || v === false) { this.i++; return undefined; }
    if (v === 'F' || v === true) { this.i++; return this.num(); }
    return undefined;
  }
}

// ------------------------------------------------------------------ NURBS
interface Bs3Curve { deg: number; knots: number[]; pts: number[][]; rational: boolean; t0: number; t1: number; closed: boolean }
interface Bs3Surf { du: number; dv: number; ku: number[]; kv: number[]; nu: number; nv: number; pts: number[][]; rational: boolean; closedU: boolean; closedV: boolean }

function isWord(v: Tok | undefined): boolean { return typeof v === 'string' || v instanceof Enum || typeof v === 'boolean'; }
function wordIs(v: Tok | undefined, ...w: string[]) { return typeof v === 'string' && w.includes(v); }
const numOf = (v: Tok | undefined) => (typeof v === 'number' ? v : v instanceof Enum ? v.v : NaN);

/** knot list "k0 m0 k1 m1 ..." with ACIS end multiplicities (= degree) to a full clamped vector */
function knotVector(pairs: number[], deg: number, n: number): number[] {
  const k: number[] = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) for (let m = 0; m < pairs[i + 1]; m++) k.push(pairs[i]);
  const want = n + deg + 1;
  while (k.length < want) { k.unshift(k[0]); if (k.length < want) k.push(k[k.length - 1]); }
  while (k.length > want) k.pop();
  return k;
}

function findSpan(k: number[], deg: number, n: number, t: number) {
  if (t >= k[n]) return n - 1;
  if (t <= k[deg]) return deg;
  let lo = deg, hi = n;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t < k[mid]) hi = mid; else lo = mid; }
  return lo;
}
function basis(k: number[], deg: number, span: number, t: number): number[] {
  const N = new Array(deg + 1).fill(0);
  const left = new Array(deg + 1).fill(0), right = new Array(deg + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= deg; j++) {
    left[j] = t - k[span + 1 - j];
    right[j] = k[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const den = right[r + 1] + left[j - r];
      const tmp = den === 0 ? 0 : N[r] / den;
      N[r] = saved + right[r + 1] * tmp;
      saved = left[j - r] * tmp;
    }
    N[j] = saved;
  }
  return N;
}

function readBs3Curve(t: Tok[], at: number): Bs3Curve | null {
  // nubs|nurbs deg closure nknots (knot mult)* ctrl*
  const rational = t[at] === 'nurbs';
  let i = at + 1;
  const deg = numOf(t[i++]);
  if (!(deg >= 1 && deg < 30)) return null;
  const closure = t[i];
  if (isWord(closure)) i++;
  const closed = wordIs(closure, 'periodic', 'closed') || (closure instanceof Enum && closure.v > 0);
  const nk = numOf(t[i++]);
  if (!(nk >= 2)) return null;
  const pairs: number[] = [];
  for (let j = 0; j < nk * 2; j++) { const v = t[i++]; if (typeof v !== 'number') return null; pairs.push(v); }
  let sum = 0;
  for (let j = 1; j < pairs.length; j += 2) sum += pairs[j];
  const n = sum - deg + 1;
  const dim = rational ? 4 : 3;
  const pts: number[][] = [];
  for (let j = 0; j < n; j++) {
    const q: number[] = [];
    for (let d = 0; d < dim; d++) { const v = t[i++]; if (typeof v !== 'number') return pts.length > deg ? finishCurve() : null; q.push(v); }
    pts.push(q);
  }
  return finishCurve();
  function finishCurve(): Bs3Curve {
    const knots = knotVector(pairs, deg, pts.length);
    return { deg, knots, pts, rational, t0: knots[deg], t1: knots[pts.length], closed };
  }
}

function evalCurve(c: Bs3Curve, t: number): V3 {
  const n = c.pts.length;
  const s = findSpan(c.knots, c.deg, n, t);
  const N = basis(c.knots, c.deg, s, t);
  let x = 0, y = 0, z = 0, w = 0;
  for (let j = 0; j <= c.deg; j++) {
    const q = c.pts[s - c.deg + j];
    const wt = c.rational ? q[3] : 1;
    const f = N[j] * wt;
    x += q[0] * f; y += q[1] * f; z += q[2] * f; w += f;
  }
  return w ? [x / w, y / w, z / w] : [x, y, z];
}

function readBs3Surf(t: Tok[], at: number): Bs3Surf | null {
  // nubs|nurbs du dv closureU closureV singU singV nku nkv (knot mult)*u (knot mult)*v ctrl*
  const rational = t[at] === 'nurbs';
  let i = at + 1;
  const du = numOf(t[i++]), dv = numOf(t[i++]);
  if (!(du >= 1 && dv >= 1 && du < 30 && dv < 30)) return null;
  const words: Tok[] = [];
  while (isWord(t[i]) && words.length < 4) words.push(t[i++]);
  const cl = (w: Tok | undefined) => wordIs(w, 'periodic', 'closed') || (w instanceof Enum && w.v > 0);
  const nku = numOf(t[i++]), nkv = numOf(t[i++]);
  if (!(nku >= 2 && nkv >= 2)) return null;
  const pu: number[] = [], pv: number[] = [];
  for (let j = 0; j < nku * 2; j++) { const v = t[i++]; if (typeof v !== 'number') return null; pu.push(v); }
  for (let j = 0; j < nkv * 2; j++) { const v = t[i++]; if (typeof v !== 'number') return null; pv.push(v); }
  const sm = (a: number[]) => { let s = 0; for (let j = 1; j < a.length; j += 2) s += a[j]; return s; };
  const nu = sm(pu) - du + 1, nv = sm(pv) - dv + 1;
  if (nu < du + 1 || nv < dv + 1 || nu * nv > 4e6) return null;
  const dim = rational ? 4 : 3;
  const pts: number[][] = [];
  for (let j = 0; j < nu * nv; j++) {
    const q: number[] = [];
    for (let d = 0; d < dim; d++) { const v = t[i++]; if (typeof v !== 'number') return null; q.push(v); }
    pts.push(q);
  }
  return { du, dv, ku: knotVector(pu, du, nu), kv: knotVector(pv, dv, nv), nu, nv, pts, rational, closedU: cl(words[0]), closedV: cl(words[1]) };
}

function evalSurf(s: Bs3Surf, u: number, v: number): V3 {
  const su = findSpan(s.ku, s.du, s.nu, u), sv = findSpan(s.kv, s.dv, s.nv, v);
  const Nu = basis(s.ku, s.du, su, u), Nv = basis(s.kv, s.dv, sv, v);
  let x = 0, y = 0, z = 0, w = 0;
  // control points are stored with u running fastest
  for (let a = 0; a <= s.du; a++) {
    for (let b = 0; b <= s.dv; b++) {
      const q = s.pts[(sv - s.dv + b) * s.nu + su - s.du + a];
      const f = Nu[a] * Nv[b] * (s.rational ? q[3] : 1);
      x += q[0] * f; y += q[1] * f; z += q[2] * f; w += f;
    }
  }
  return w ? [x / w, y / w, z / w] : [x, y, z];
}

/** Index of the B-spline data that defines (or approximates) a curve/surface record. */
function findBs3(t: Tok[], surface: boolean): number {
  let depth = 0, best = -1, bestDepth = 1e9;
  for (let i = 0; i < t.length; i++) {
    const v = t[i];
    if (v === '{') depth++;
    else if (v === '}') depth--;
    else if (v === 'nubs' || v === 'nurbs') {
      const isSurf = typeof t[i + 1] === 'number' && typeof t[i + 2] === 'number' && isWord(t[i + 3]);
      if (isSurf === surface && depth < bestDepth) { best = i; bestDepth = depth; }
    }
  }
  return best;
}

// ------------------------------------------------------------------ surfaces
interface Surf {
  P(u: number, v: number): V3;
  /** unit normal, ACIS convention (before the face's sense) */
  N(u: number, v: number): V3;
  inv(p: V3): [number, number];
  /** parameter period (2π for angles), 0 if not periodic */
  per: [number, number];
  /** grid cell size per parameter; Infinity = straight in that direction */
  cell: [number, number];
  /** a point where the u parameter is undefined (cone apex, sphere poles) */
  singular?(p: V3): boolean;
  /** v of the pole/apex on the given side, for caps that close at a point */
  pole?(side: number): number | undefined;
  flat?: boolean;
  spline?: boolean;
  /** whole parameter range, for faces without edges (a full sphere or torus) */
  domain?: [number, number, number, number];
}

const ANG_CELL = TAU / 48;

function planeSurf(o: V3, n: V3, ud: V3): Surf {
  n = norm(n);
  let U = sub(ud, mul(n, dot(ud, n)));
  U = len(U) > 1e-9 ? norm(U) : perp(n);
  const V = cross(n, U);
  return {
    P: (u, v) => add(o, add(mul(U, u), mul(V, v))),
    N: () => n,
    inv: (p) => { const d = sub(p, o); return [dot(d, U), dot(d, V)]; },
    per: [0, 0],
    cell: [Infinity, Infinity],
    flat: true,
  };
}

function coneSurf(c: V3, axis: V3, major: V3, ratio: number, sin: number, cos: number): Surf {
  const a = norm(axis);
  const R = len(major) || 1;
  const X = norm(major);
  const Y = cross(a, X);
  const r2 = Math.abs(ratio) || 1;
  const t = Math.abs(cos) > 1e-12 ? sin / cos : 0;
  const s = (h: number) => 1 + (h * t) / R;
  const P = (u: number, h: number) => add(add(c, mul(a, h)), mul(add(mul(X, R * Math.cos(u)), mul(Y, R * r2 * Math.sin(u))), s(h)));
  return {
    P,
    N: (u) => norm(sub(norm(add(mul(X, Math.cos(u) * r2), mul(Y, Math.sin(u)))), mul(a, t))),
    inv: (p) => { const d = sub(p, c); const h = dot(d, a); return [Math.atan2(dot(d, Y) / r2, dot(d, X)), h]; },
    per: [TAU, 0],
    cell: [ANG_CELL, Infinity],
    singular: (p) => { const d = sub(p, c); const h = dot(d, a); return Math.abs(s(h)) * R < R * 1e-6 + 1e-9; },
    pole: (side) => (t !== 0 && Math.sign(-R / t) === side ? -R / t : undefined),
  };
}

function sphereSurf(c: V3, r: number, origin: V3, poleDir: V3): Surf {
  const Z = norm(poleDir);
  let X = sub(origin, mul(Z, dot(origin, Z)));
  X = len(X) > 1e-9 ? norm(X) : perp(Z);
  const Y = cross(Z, X);
  const R = Math.abs(r), sg = r < 0 ? -1 : 1;
  const dir = (u: number, v: number) => add(mul(add(mul(X, Math.cos(u)), mul(Y, Math.sin(u))), Math.cos(v)), mul(Z, Math.sin(v)));
  return {
    P: (u, v) => add(c, mul(dir(u, v), R)),
    N: (u, v) => mul(dir(u, v), sg),
    inv: (p) => { const d = norm(sub(p, c)); return [Math.atan2(dot(d, Y), dot(d, X)), Math.asin(Math.max(-1, Math.min(1, dot(d, Z))))]; },
    per: [TAU, 0],
    cell: [ANG_CELL, ANG_CELL],
    singular: (p) => { const d = norm(sub(p, c)); return Math.abs(dot(d, Z)) > 1 - 1e-9; },
    pole: (side) => (side * Math.PI) / 2,
    domain: [0, TAU, -Math.PI / 2, Math.PI / 2],
  };
}

function torusSurf(c: V3, axis: V3, R: number, r: number, origin: V3): Surf {
  const Z = norm(axis);
  let X = sub(origin, mul(Z, dot(origin, Z)));
  X = len(X) > 1e-9 ? norm(X) : perp(Z);
  const Y = cross(Z, X);
  const rr = Math.abs(r), sg = r < 0 ? -1 : 1;
  const radial = (u: number) => add(mul(X, Math.cos(u)), mul(Y, Math.sin(u)));
  return {
    P: (u, v) => add(c, add(mul(radial(u), R + rr * Math.cos(v)), mul(Z, rr * Math.sin(v)))),
    N: (u, v) => mul(add(mul(radial(u), Math.cos(v)), mul(Z, Math.sin(v))), sg),
    inv: (p) => {
      const d = sub(p, c);
      const u = Math.atan2(dot(d, Y), dot(d, X));
      const q = sub(d, mul(radial(u), R));
      return [u, Math.atan2(dot(q, Z), dot(q, radial(u)))];
    },
    per: [TAU, TAU],
    cell: [ANG_CELL, ANG_CELL],
    domain: [0, TAU, 0, TAU],
  };
}

function splineSurf(s: Bs3Surf, reversed: boolean): Surf {
  const u0 = s.ku[s.du], u1 = s.ku[s.nu], v0 = s.kv[s.dv], v1 = s.kv[s.nv];
  // a "periodic" flag is only trusted when the surface really meets itself
  {
    let size = 0;
    const a = evalSurf(s, u0, v0), b = evalSurf(s, u1, v1);
    size = len(sub(a, b)) + len(sub(evalSurf(s, (u0 + u1) / 2, (v0 + v1) / 2), a));
    const tol = size * 1e-4 + 1e-9;
    const meets = (alongU: boolean) => [0.1, 0.37, 0.5, 0.83].every((f) => {
      const p = alongU ? evalSurf(s, u0, v0 + (v1 - v0) * f) : evalSurf(s, u0 + (u1 - u0) * f, v0);
      const q = alongU ? evalSurf(s, u1, v0 + (v1 - v0) * f) : evalSurf(s, u0 + (u1 - u0) * f, v1);
      return len(sub(p, q)) <= tol;
    });
    s = { ...s, closedU: s.closedU && meets(true), closedV: s.closedV && meets(false) };
  }
  const cu = (u: number) => Math.min(u1, Math.max(u0, u)), cv = (v: number) => Math.min(v1, Math.max(v0, v));
  const wrap = (x: number, a: number, b: number, per: boolean) => (per ? a + ((((x - a) % (b - a)) + (b - a)) % (b - a)) : Math.min(b, Math.max(a, x)));
  const P = (u: number, v: number) => evalSurf(s, wrap(u, u0, u1, s.closedU), wrap(v, v0, v1, s.closedV));
  const hu = (u1 - u0) * 1e-4, hv = (v1 - v0) * 1e-4;
  const derivs = (u: number, v: number): [V3, V3] => {
    const ua = cu(u - hu), ub = cu(u + hu), va = cv(v - hv), vb = cv(v + hv);
    return [mul(sub(P(ub, v), P(ua, v)), 1 / (ub - ua || 1)), mul(sub(P(u, vb), P(u, va)), 1 / (vb - va || 1))];
  };
  // coarse grid for inversion
  const G = 24;
  const grid: { u: number; v: number; p: V3 }[] = [];
  for (let i = 0; i <= G; i++) for (let j = 0; j <= G; j++) {
    const u = u0 + ((u1 - u0) * i) / G, v = v0 + ((v1 - v0) * j) / G;
    grid.push({ u, v, p: P(u, v) });
  }
  return {
    P,
    N: (u, v) => {
      const [a, b] = derivs(cu(u), cv(v));
      let n = cross(a, b);
      if (len(n) < 1e-14) { const [a2, b2] = derivs(cu(u + (u1 - u0) * 0.01 * (u < (u0 + u1) / 2 ? 1 : -1)), cv(v + (v1 - v0) * 0.01 * (v < (v0 + v1) / 2 ? 1 : -1))); n = cross(a2, b2); }
      n = norm(n);
      return reversed ? mul(n, -1) : n;
    },
    inv: (p) => {
      let best = grid[0], bd = Infinity;
      for (const g of grid) { const d = sub(g.p, p); const dd = dot(d, d); if (dd < bd) { bd = dd; best = g; } }
      let u = best.u, v = best.v;
      for (let it = 0; it < 12; it++) {
        const q = P(u, v);
        const r = sub(q, p);
        const [a, b] = derivs(u, v);
        const aa = dot(a, a), ab = dot(a, b), bb = dot(b, b);
        const det = aa * bb - ab * ab;
        if (Math.abs(det) < 1e-30) break;
        const ra = dot(r, a), rb = dot(r, b);
        const du = (bb * ra - ab * rb) / det, dv = (aa * rb - ab * ra) / det;
        u = s.closedU ? u - du : cu(u - du);
        v = s.closedV ? v - dv : cv(v - dv);
        if (Math.abs(du) < (u1 - u0) * 1e-9 && Math.abs(dv) < (v1 - v0) * 1e-9) break;
      }
      return [u, v];
    },
    per: [s.closedU ? u1 - u0 : 0, s.closedV ? v1 - v0 : 0],
    cell: [(u1 - u0) / 24, (v1 - v0) / 24],
    spline: true,
    domain: [u0, u1, v0, v1],
  };
}

// ------------------------------------------------------------------ 2D polygon helpers
type P2 = { u: number; v: number; ref?: V3 };

function area(poly: P2[]) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j].u - poly[i].u) * (poly[j].v + poly[i].v);
  return a / 2;
}
function inside(pt: P2, poly: P2[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.v > pt.v) !== (b.v > pt.v) && pt.u < ((b.u - a.u) * (pt.v - a.v)) / (b.v - a.v) + a.u) c = !c;
  }
  return c;
}

/** Sutherland–Hodgman against an axis-aligned rectangle; intersections get no 3D reference */
function clipRect(poly: P2[], u0: number, u1: number, v0: number, v1: number): P2[] {
  const edge = (pts: P2[], inside: (p: P2) => boolean, cut: (a: P2, b: P2) => P2) => {
    const out: P2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ia = inside(a), ib = inside(b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cut(a, b));
    }
    return out;
  };
  const atU = (x: number) => (a: P2, b: P2): P2 => { const f = (x - a.u) / (b.u - a.u); return { u: x, v: a.v + (b.v - a.v) * f }; };
  const atV = (y: number) => (a: P2, b: P2): P2 => { const f = (y - a.v) / (b.v - a.v); return { u: a.u + (b.u - a.u) * f, v: y }; };
  let p = poly;
  if (u0 > -Infinity) p = edge(p, (q) => q.u >= u0, atU(u0));
  if (p.length && u1 < Infinity) p = edge(p, (q) => q.u <= u1, atU(u1));
  if (p.length && v0 > -Infinity) p = edge(p, (q) => q.v >= v0, atV(v0));
  if (p.length && v1 < Infinity) p = edge(p, (q) => q.v <= v1, atV(v1));
  return p;
}

// ------------------------------------------------------------------ the model
export interface AcisMesh { pos: number[]; nrm: number[]; idx: number[]; faces: number; approx: number; failed: number; /** surface kinds drawn as flat patches */ approxKinds: Record<string, number> }
export type Triangulate = (contour: { x: number; y: number }[], holes: { x: number; y: number }[][]) => number[][];

interface Ent { name: string; c: Cur }

export function acisToMesh(data: string | Uint8Array, triangulate: Triangulate): AcisMesh {
  const doc = typeof data === 'string' ? parseSAT(data) : parseSAB(data);
  const out: AcisMesh = { pos: [], nrm: [], idx: [], faces: 0, approx: 0, failed: 0, approxKinds: {} };
  const recs = doc.recs;
  const v700 = doc.version >= 700;
  // after "name $attrib [id] [pattern]" for the types that carry those fields
  const PATTERNED = /^(body|lump|shell|subshell|face|loop|coedge|edge|vertex|point|wire|curve|surface)$/; // by base type ("tcoedge-coedge" is a coedge)
  const ent = (i: number): Ent | null => {
    const r = recs[i];
    if (!r) return null;
    const c = new Cur(r.t);
    c.ptr(); // attributes
    if (v700) {
      if (typeof c.peek() === 'number') c.i++; // history id
      if (PATTERNED.test(r.name.slice(r.name.lastIndexOf('-') + 1)) && c.peek() instanceof Ptr) c.ptr();
    }
    return { name: r.name, c };
  };
  const kind = (i: number) => recs[i]?.name ?? '';
  // "{ ref N }" reuses the N-th subtype block of the file (in order of appearance)
  let subs: [number, number][] | null = null;
  const subtypeTokens = (ri: number): Tok[] => {
    const t = recs[ri].t;
    const k = t.indexOf('{');
    if (k < 0 || t[k + 1] !== 'ref') return t;
    if (!subs) {
      subs = [];
      recs.forEach((r, i) => r.t.forEach((v, j) => { if (v === '{' && r.t[j + 1] !== 'ref') subs!.push([i, j]); }));
    }
    const at = subs[numOf(t[k + 2])];
    if (!at) return t;
    const src = recs[at[0]].t;
    let d = 0, e = at[1];
    for (; e < src.length; e++) { if (src[e] === '{') d++; else if (src[e] === '}' && --d === 0) break; }
    return src.slice(at[1], e + 1);
  };

  // ---- edges, sampled once so neighbouring faces share their points
  const pointCache = new Map<number, V3>();
  const vertexPoint = (vi: number): V3 | null => {
    if (pointCache.has(vi)) return pointCache.get(vi)!;
    const e = ent(vi);
    if (!e || !e.name.endsWith('vertex')) return null;
    e.c.ptr(); // edge
    if (typeof e.c.peek() === 'number' || e.c.peek() instanceof Enum) e.c.i++;
    const pi = e.c.ptr();
    const pe = ent(pi);
    if (!pe) return null;
    const p = pe.c.vec();
    pointCache.set(vi, p);
    return p;
  };
  const curveCache = new Map<number, ((a: V3, b: V3, rev: boolean) => V3[]) | null>();
  const curveOf = (ci: number) => {
    if (curveCache.has(ci)) return curveCache.get(ci)!;
    let f: ((a: V3, b: V3, rev: boolean) => V3[]) | null = null;
    const e = ent(ci);
    if (e && e.name === 'ellipse-curve') {
      const c = e.c.vec(), n = norm(e.c.vec()), mj = e.c.vec(), ratio = e.c.num() || 1;
      const R = len(mj), X = norm(mj), Y = cross(n, X);
      const ang = (p: V3) => { const d = sub(p, c); return Math.atan2(dot(d, Y) / ratio, dot(d, X)); };
      f = (a, b, rev) => {
        const t0 = ang(a);
        let t1 = ang(b);
        if (!rev) { while (t1 <= t0 + 1e-9) t1 += TAU; } else { while (t1 >= t0 - 1e-9) t1 -= TAU; }
        if (len(sub(a, b)) > 1e-9 * (R + 1) && Math.abs(t1 - t0) > TAU - 1e-7) t1 = t0; // not closed after all
        const n2 = Math.max(2, Math.ceil(Math.abs(t1 - t0) / ANG_CELL));
        const pts: V3[] = [];
        for (let k = 0; k <= n2; k++) {
          const t = t0 + ((t1 - t0) * k) / n2;
          pts.push(add(c, add(mul(X, R * Math.cos(t)), mul(Y, R * ratio * Math.sin(t)))));
        }
        pts[0] = a; pts[pts.length - 1] = b;
        return pts;
      };
    } else if (e && e.name === 'intcurve-curve') {
      const st = subtypeTokens(ci);
      const k = findBs3(st, false);
      const bc = k >= 0 ? readBs3Curve(st, k) : null;
      if (bc) {
        const near = (p: V3) => {
          const S = 200;
          let bt = bc.t0, bd = Infinity;
          for (let j = 0; j <= S; j++) { const t = bc.t0 + ((bc.t1 - bc.t0) * j) / S; const d = len(sub(evalCurve(bc, t), p)); if (d < bd) { bd = d; bt = t; } }
          let lo = Math.max(bc.t0, bt - (bc.t1 - bc.t0) / S), hi = Math.min(bc.t1, bt + (bc.t1 - bc.t0) / S);
          for (let j = 0; j < 30; j++) {
            const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
            if (len(sub(evalCurve(bc, m1), p)) < len(sub(evalCurve(bc, m2), p))) hi = m2; else lo = m1;
          }
          return (lo + hi) / 2;
        };
        const curveRev = e.c.bool('reversed');
        f = (a, b, rev) => {
          let t0 = near(a), t1 = near(b);
          if (len(sub(a, b)) < 1e-9 + 1e-7 * len(a) && bc.closed) {
            // closed curve: once around, in the edge's direction
            const back = rev !== curveRev;
            t1 = back ? t0 - (bc.t1 - bc.t0) : t0 + (bc.t1 - bc.t0);
          }
          const n2 = Math.max(4, Math.min(160, bc.pts.length * 3));
          const pts: V3[] = [];
          const span = bc.t1 - bc.t0;
          for (let j = 0; j <= n2; j++) {
            let t = t0 + ((t1 - t0) * j) / n2;
            if (t < bc.t0) t += span; else if (t > bc.t1) t -= span;
            pts.push(evalCurve(bc, t));
          }
          pts[0] = a; pts[pts.length - 1] = b;
          return pts;
        };
      }
    }
    curveCache.set(ci, f);
    return f;
  };
  const edgeCache = new Map<number, V3[]>();
  const edgePoints = (ei: number): V3[] => {
    if (edgeCache.has(ei)) return edgeCache.get(ei)!;
    const e = ent(ei);
    let pts: V3[] = [];
    if (e) {
      const sv = e.c.ptr(); e.c.optNum();
      const ev = e.c.ptr(); e.c.optNum();
      e.c.ptr(); // coedge
      const ci = e.c.ptr();
      const rev = e.c.bool('reversed');
      const a = vertexPoint(sv), b = vertexPoint(ev);
      if (a && b) {
        const f = ci >= 0 ? curveOf(ci) : null;
        pts = ci < 0 ? (len(sub(a, b)) <= 1e-12 * (1 + len(a)) ? [a] : [a, b]) : f ? f(a, b, rev) : [a, b];
      }
    }
    edgeCache.set(ei, pts);
    return pts;
  };

  // ---- surfaces
  const surfCache = new Map<number, Surf | null>();
  const surfaceOf = (si: number): Surf | null => {
    if (surfCache.has(si)) return surfCache.get(si)!;
    let s: Surf | null = null;
    const e = ent(si);
    try {
      if (e?.name === 'plane-surface') s = planeSurf(e.c.vec(), e.c.vec(), e.c.vec());
      else if (e?.name === 'cone-surface') {
        const c = e.c.vec(), a = e.c.vec(), mj = e.c.vec(), ratio = e.c.num();
        e.c.interval(); e.c.interval();
        const sn = e.c.num(), cs = e.c.num();
        s = coneSurf(c, a, mj, ratio, isFinite(sn) ? sn : 0, isFinite(cs) ? cs : 1);
      } else if (e?.name === 'sphere-surface') {
        const c = e.c.vec(), r = e.c.num(), o = e.c.vec(), pd = e.c.vec();
        s = sphereSurf(c, r, o, pd);
      } else if (e?.name === 'torus-surface') {
        const c = e.c.vec(), a = e.c.vec(), R = e.c.num(), r = e.c.num(), o = e.c.vec();
        s = torusSurf(c, a, R, r, o);
      } else if (e?.name === 'spline-surface') {
        const rev = e.c.bool('reversed');
        const st = subtypeTokens(si);
        const k = findBs3(st, true);
        const bs = k >= 0 ? readBs3Surf(st, k) : null;
        if (bs) s = splineSurf(bs, rev);
      }
      if (s && [0, 1].some((k) => !isFinite(s!.P(0.1, 0.1)[k]))) s = null;
    } catch { s = null; }
    surfCache.set(si, s);
    return s;
  };

  // ---- faces
  const loopPoints = (li: number): V3[] => {
    const l = ent(li);
    if (!l) return [];
    l.c.ptr(); // next loop
    const first = l.c.ptr();
    const pts: V3[] = [];
    let ci = first, guard = 0;
    do {
      const ce = ent(ci);
      if (!ce || !ce.name.endsWith('coedge')) break;
      const next = ce.c.ptr(); ce.c.ptr(); ce.c.ptr();
      const ei = ce.c.ptr();
      const rev = ce.c.bool('reversed');
      let ep = edgePoints(ei);
      if (rev) ep = ep.slice().reverse();
      for (const p of ep) {
        const last = pts[pts.length - 1];
        if (!last || len(sub(last, p)) > 1e-12 * (1 + len(p))) pts.push(p);
      }
      ci = next;
    } while (ci !== first && ci >= 0 && ++guard < 100000);
    if (pts.length > 1 && len(sub(pts[0], pts[pts.length - 1])) <= 1e-12 * (1 + len(pts[0]))) pts.pop();
    return pts;
  };

  const emit = (verts: { p: V3; n: V3 }[], tris: number[][], faceN: (i: number) => V3) => {
    const base = out.pos.length / 3;
    for (const v of verts) { out.pos.push(v.p[0], v.p[1], v.p[2]); out.nrm.push(v.n[0], v.n[1], v.n[2]); }
    for (const [a, b, c] of tris) {
      const pa = verts[a].p, pb = verts[b].p, pc = verts[c].p;
      const tn = cross(sub(pb, pa), sub(pc, pa));
      const fn = add(add(faceN(a), faceN(b)), faceN(c));
      if (dot(tn, fn) < 0) out.idx.push(base + a, base + c, base + b);
      else out.idx.push(base + a, base + b, base + c);
    }
  };

  const flatPatch = (loops: V3[][], sense: number) => {
    // best-fit plane through the outer loop (Newell), triangulate there; keeps the 3D points
    const all = loops.reduce((a, b) => (b.length > a.length ? b : a), [] as V3[]);
    if (all.length < 3) return;
    let n: V3 = [0, 0, 0];
    for (let i = 0; i < all.length; i++) {
      const a = all[i], b = all[(i + 1) % all.length];
      n = add(n, [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]);
    }
    if (len(n) < 1e-20) return;
    const pl = planeSurf(all[0], n, perp(norm(n)));
    trimAndEmit(pl, loops, sense, true);
  };

  const trimAndEmit = (s: Surf, loops3: V3[][], sense: number, keepNormal = false): boolean => {
    // loops to parameter space, unwrapped across the periods
    type L = { pts: P2[]; wind: [number, number]; degenerate: boolean; poleV?: number };
    const L: L[] = [];
    for (const lp of loops3) {
      if (!lp.length) continue;
      const raw: (P2 & { sing?: boolean })[] = lp.map((p) => {
        const [u, v] = s.inv(p);
        return { u, v, ref: p, sing: s.singular?.(p) };
      });
      if (raw.every((q) => q.sing)) { L.push({ pts: [], wind: [0, 0], degenerate: true, poleV: raw[0].v }); continue; }
      // singular points (apex, pole) take the u of their neighbours, once from each side
      const pts: P2[] = [];
      const n = raw.length;
      for (let i = 0; i < n; i++) {
        const q = raw[i];
        if (!q.sing) { pts.push(q); continue; }
        let a = (i - 1 + n) % n; while (raw[a].sing && a !== i) a = (a - 1 + n) % n;
        let b = (i + 1) % n; while (raw[b].sing && b !== i) b = (b + 1) % n;
        pts.push({ u: raw[a].u, v: q.v, ref: q.ref }, { u: raw[b].u, v: q.v, ref: q.ref });
      }
      const wind: [number, number] = [0, 0];
      for (let k = 0; k < 2; k++) {
        const per = s.per[k];
        if (!per) continue;
        const key = k === 0 ? 'u' : 'v';
        for (let i = 1; i < pts.length; i++) {
          let x = pts[i][key];
          const prev = pts[i - 1][key];
          while (x - prev > per / 2) x -= per;
          while (prev - x > per / 2) x += per;
          pts[i][key] = x;
        }
        // closing step decides the winding
        let close = pts[0][key] - pts[pts.length - 1][key];
        let w = 0;
        while (close - 0 > per / 2) { close -= per; w--; }
        while (0 - close > per / 2) { close += per; w++; }
        wind[k] = w;
      }
      if (s.spline) {
        // a NURBS that is only an approximation of something else may not pass through the
        // face's edges: then it is not this face's surface
        let mx = 0, size = 0;
        for (const q of pts) { mx = Math.max(mx, len(sub(s.P(q.u, q.v), q.ref!))); size = Math.max(size, len(sub(q.ref!, pts[0].ref!))); }
        if (mx > size * 0.02 + 1e-9) return false;
      }
      L.push({ pts, wind, degenerate: false });
    }
    const real = L.filter((l) => !l.degenerate && l.pts.length >= 2);
    if (!real.length) {
      // no edges: the whole surface (a full sphere or torus)
      if (!s.domain) return false;
      const [u0, u1, v0, v1] = s.domain;
      real.push({ pts: [{ u: u0, v: v0 }, { u: u1, v: v0 }, { u: u1, v: v1 }, { u: u0, v: v1 }], wind: [0, 0], degenerate: false });
    }
    const polys: { outer: P2[]; holes: P2[][] }[] = [];
    const windIn = (k: number) => real.filter((l) => l.wind[k] !== 0);
    let axis = -1;
    if (windIn(0).length) axis = 0; else if (windIn(1).length) axis = 1;
    if (axis >= 0) {
      const ku = axis === 0 ? 'u' : 'v', kv = axis === 0 ? 'v' : 'u';
      const per = s.per[axis];
      const W = windIn(axis);
      // every winding loop becomes a curve over one period, ordered by mean "height"
      const curves = W.map((l) => {
        let pts = l.pts.slice();
        if (l.wind[axis] < 0) pts = pts.reverse(); // now runs +per
        const start = pts[0][ku];
        const endPt = { ...pts[0], [ku]: start + per } as P2;
        const mean = pts.reduce((a, q) => a + q[kv], 0) / pts.length;
        return { pts: [...pts, endPt], mean, up: l.wind[axis] > 0 };
      }).sort((a, b) => a.mean - b.mean);
      const shiftTo = (c: P2[], ref: number) => { const d = Math.round((ref - c[0][ku]) / per) * per; return c.map((q) => ({ ...q, [ku]: q[ku] + d }) as P2); };
      const band = (lo: P2[] | null, hi: P2[] | null, loV?: number, hiV?: number) => {
        const ref = (lo ?? hi)![0][ku];
        const a = lo ? shiftTo(lo, ref) : [{ [ku]: ref, [kv]: loV } as any, { [ku]: ref + per, [kv]: loV } as any];
        const b = hi ? shiftTo(hi, ref) : [{ [ku]: ref, [kv]: hiV } as any, { [ku]: ref + per, [kv]: hiV } as any];
        polys.push({ outer: [...a, ...b.slice().reverse()], holes: [] });
      };
      // orientation of the parameter space against the face normal decides which side of a lone curve is inside
      const pm = curves[0].pts[0];
      const o = orient(s, pm.u, pm.v) * sense;
      const degenerate = L.filter((l) => l.degenerate).map((l) => l.poleV!);
      if (curves.length >= 2 && curves.length % 2 === 0) {
        for (let i = 0; i < curves.length; i += 2) band(curves[i].pts, curves[i + 1].pts);
      } else if (curves.length === 1 || curves.length % 2 === 1) {
        // a cap: closes at an apex/pole
        const c = curves[0];
        const left = (c.up ? 1 : -1) * o * (axis === 0 ? 1 : -1);
        let pv: number | undefined = degenerate[0];
        if (pv === undefined && axis === 1) return false;
        if (pv === undefined) pv = s.pole?.(left > 0 ? 1 : -1);
        if (pv === undefined) return false;
        if (pv > c.mean) band(c.pts, null, undefined, pv); else band(null, c.pts, pv, undefined);
        for (let i = 1; i + 1 < curves.length; i += 2) band(curves[i].pts, curves[i + 1].pts);
      }
      const holes = real.filter((l) => l.wind[axis] === 0);
      for (const h of holes) {
        const p0 = polys[0];
        if (!p0) break;
        const ref = p0.outer[0][ku];
        const c = h.pts.reduce((a, q) => a + q[ku], 0) / h.pts.length;
        const d = Math.floor((c - ref) / per) * per;
        const pts = h.pts.map((q) => ({ ...q, [ku]: q[ku] - d }) as P2);
        const target = polys.find((pp) => inside(pts[0], pp.outer)) ?? p0;
        target.holes.push(pts);
      }
    } else {
      // plain trimmed patch: the biggest loop is the boundary, the rest are holes
      const sorted = real.filter((l) => l.pts.length >= 3).sort((a, b) => Math.abs(area(b.pts)) - Math.abs(area(a.pts)));
      if (!sorted.length) return false;
      polys.push({ outer: sorted[0].pts, holes: sorted.slice(1).map((l) => l.pts) });
    }
    if (!polys.length) return false;

    const faceNormal = (u: number, v: number) => { const n = s.N(u, v); return sense < 0 ? mul(n, -1) : n; };
    for (const poly of polys) {
      let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
      for (const q of poly.outer) { umin = Math.min(umin, q.u); umax = Math.max(umax, q.u); vmin = Math.min(vmin, q.v); vmax = Math.max(vmax, q.v); }
      // splines: cells relative to the face, not the whole surface
      let cu = s.cell[0], cv = s.cell[1];
      if (s.spline) { cu = Math.max((umax - umin) / 16, 1e-12); cv = Math.max((vmax - vmin) / 16, 1e-12); }
      const us = cellEdges(umin, umax, cu), vs = cellEdges(vmin, vmax, cv);
      const verts: { p: V3; n: V3 }[] = [];
      const fn: V3[] = [];
      const tris: number[][] = [];
      for (let i = 0; i + 1 < us.length; i++) for (let j = 0; j + 1 < vs.length; j++) {
        const single = us.length === 2 && vs.length === 2;
        const o = clean(single ? poly.outer : clipRect(poly.outer, i ? us[i] : -Infinity, i + 2 < us.length ? us[i + 1] : Infinity, j ? vs[j] : -Infinity, j + 2 < vs.length ? vs[j + 1] : Infinity));
        if (o.length < 3) continue;
        const hs = (single ? poly.holes : poly.holes.map((h) => clipRect(h, i ? us[i] : -Infinity, i + 2 < us.length ? us[i + 1] : Infinity, j ? vs[j] : -Infinity, j + 2 < vs.length ? vs[j + 1] : Infinity))).map(clean).filter((h) => h.length >= 3);
        const flat = [o, ...hs].flat();
        let t: number[][];
        try { t = triangulate(o.map((q) => ({ x: q.u, y: q.v })), hs.map((h) => h.map((q) => ({ x: q.u, y: q.v })))); } catch { continue; }
        const base = verts.length;
        for (const q of flat) {
          const p = q.ref ?? s.P(q.u, q.v);
          const n = keepNormal ? faceNormal(0, 0) : faceNormal(q.u, q.v);
          verts.push({ p, n });
          fn.push(n);
        }
        for (const tr of t) tris.push([base + tr[0], base + tr[1], base + tr[2]]);
      }
      emit(verts, tris, (k) => fn[k]);
    }
    return true;
  };

  const faceOf = (fi: number) => {
    const f = ent(fi);
    if (!f) return;
    f.c.ptr(); // next
    const loop0 = f.c.ptr();
    f.c.ptr(); f.c.ptr();
    const si = f.c.ptr();
    const sense = f.c.bool('reversed') ? -1 : 1;
    const loops: V3[][] = [];
    for (let li = loop0, g = 0; li >= 0 && g < 10000; g++) {
      loops.push(loopPoints(li));
      const l = ent(li)!;
      li = l.c.ptr();
    }
    out.faces++;
    const s = surfaceOf(si);
    let ok = false;
    if (s) { try { ok = trimAndEmit(s, loops, sense); } catch { ok = false; } }
    if (!ok) { out.approx++; const k = (s ? 'trim:' : '') + kind(si); out.approxKinds[k] = (out.approxKinds[k] ?? 0) + 1; try { flatPatch(loops, sense); } catch { out.failed++; } }
  };

  // ---- walk body -> lump -> shell -> face
  for (let bi = 0; bi < recs.length; bi++) {
    if (recs[bi].name !== 'body') continue;
    const b = ent(bi)!;
    const lump0 = b.c.ptr();
    b.c.ptr(); // wire
    const ti = b.c.ptr();
    const start = out.pos.length;
    for (let li = lump0, g = 0; li >= 0 && kind(li) === 'lump' && g < 1e6; g++) {
      const l = ent(li)!;
      const nextL = l.c.ptr();
      for (let si = l.c.ptr(), g2 = 0; si >= 0 && kind(si) === 'shell' && g2 < 1e6; g2++) {
        const sh = ent(si)!;
        const nextS = sh.c.ptr();
        sh.c.ptr(); // subshell
        for (let fi = sh.c.ptr(), g3 = 0; fi >= 0 && kind(fi).endsWith('face') && g3 < 1e7; g3++) {
          faceOf(fi);
          fi = ent(fi)!.c.ptr();
        }
        si = nextS;
      }
      li = nextL;
    }
    if (ti >= 0 && kind(ti) === 'transform') { const tc = ent(ti)!.c; applyTransform(tc.t.slice(tc.i), out, start); }
  }
  // SAT coordinates are in the ACIS units: scale to the drawing's millimeters? AutoCAD writes
  // its own units into the modeler (units-in-mm is informative), so the numbers are kept.
  return out;
}

function orient(s: Surf, u: number, v: number): number {
  const h = 1e-5;
  const pu = sub(s.P(u + h, v), s.P(u - h, v)), pv = sub(s.P(u, v + h), s.P(u, v - h));
  return Math.sign(dot(cross(pu, pv), s.N(u, v))) || 1;
}

/** drop repeated points (earcut wants a simple ring without the closing point) */
function clean(poly: P2[]): P2[] {
  const out: P2[] = [];
  for (const q of poly) {
    const l = out[out.length - 1];
    if (!l || Math.abs(l.u - q.u) > 1e-12 || Math.abs(l.v - q.v) > 1e-12) out.push(q);
  }
  while (out.length > 1 && Math.abs(out[0].u - out[out.length - 1].u) <= 1e-12 && Math.abs(out[0].v - out[out.length - 1].v) <= 1e-12) out.pop();
  return out;
}

function cellEdges(a: number, b: number, step: number): number[] {
  if (!isFinite(step) || b - a <= step * 1.01) return [a, b];
  const n = Math.min(512, Math.ceil((b - a) / step));
  const e: number[] = [];
  for (let i = 0; i <= n; i++) e.push(a + ((b - a) * i) / n);
  return e;
}

function applyTransform(t: Tok[], out: AcisMesh, start: number) {
  let nums: number[] = [];
  for (const v of t) {
    if (typeof v === 'number') nums.push(v);
    else if (typeof v === 'string' && /\d/.test(v)) nums.push(...v.trim().split(/\s+/).map(Number).filter((x) => isFinite(x)));
    if (nums.length >= 13) break;
  }
  if (nums.length < 12) return;
  const r0: V3 = [nums[0], nums[1], nums[2]], r1: V3 = [nums[3], nums[4], nums[5]], r2: V3 = [nums[6], nums[7], nums[8]];
  const tr: V3 = [nums[9], nums[10], nums[11]];
  let sc = nums.length > 12 && isFinite(nums[12]) ? nums[12] : 1;
  if (Math.abs(len(r0) - 1) > 1e-6) sc = 1; // the rows already hold the scale
  for (let i = start; i < out.pos.length; i += 3) {
    const p: V3 = [out.pos[i], out.pos[i + 1], out.pos[i + 2]];
    const q = add(mul(add(add(mul(r0, p[0]), mul(r1, p[1])), mul(r2, p[2])), sc), tr);
    out.pos[i] = q[0]; out.pos[i + 1] = q[1]; out.pos[i + 2] = q[2];
    const n: V3 = [out.nrm[i], out.nrm[i + 1], out.nrm[i + 2]];
    const m = norm(add(add(mul(r0, n[0]), mul(r1, n[1])), mul(r2, n[2])));
    out.nrm[i] = m[0]; out.nrm[i + 1] = m[1]; out.nrm[i + 2] = m[2];
  }
}

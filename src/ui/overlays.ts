/** Viewport overlays: axis gizmo + nav buttons, legends, measure card, hover info, animation bar. */
import * as THREE from 'three';
import { TexMode } from '../shaderPatch';
import { $, ic, esc, el, fmt, fmt2, fmtInt, unitName, tipAttr, seg, openMenu } from './dom';
import { app, ui } from './state';

// ------------------------------------------------------------------ gizmo
const AX = [
  { v: new THREE.Vector3(1, 0, 0), c: '#e0504a', l: 'X' },
  { v: new THREE.Vector3(0, 1, 0), c: '#86c23e', l: 'Y' },
  { v: new THREE.Vector3(0, 0, 1), c: '#4a8cff', l: 'Z' },
];
const qInv = new THREE.Quaternion(), tmp = new THREE.Vector3();
let lastQ = '';
export function paintGizmo(force = false) {
  const cam = app.viewer.camera;
  const key = cam.quaternion.toArray().map((x) => x.toFixed(4)).join(',');
  if (key === lastQ && !force) return;
  lastQ = key;
  qInv.copy(cam.quaternion).invert();
  const C = 46, R = 30;
  const items: { x: number; y: number; z: number; c: string; l: string; pos: boolean; dir: THREE.Vector3 }[] = [];
  for (const a of AX) for (const s of [1, -1]) {
    tmp.copy(a.v).multiplyScalar(s).applyQuaternion(qInv);
    items.push({ x: C + tmp.x * R, y: C - tmp.y * R, z: tmp.z, c: a.c, l: a.l, pos: s > 0, dir: a.v.clone().multiplyScalar(s) });
  }
  items.sort((a, b) => a.z - b.z);
  let s = `<circle cx="46" cy="46" r="44" fill="rgba(255,255,255,.045)"/>`;
  items.forEach((it, i) => {
    if (it.pos) {
      s += `<line x1="46" y1="46" x2="${it.x.toFixed(1)}" y2="${it.y.toFixed(1)}" stroke="${it.c}" stroke-width="2"/>` +
        `<g class="ax" data-i="${i}"><circle cx="${it.x.toFixed(1)}" cy="${it.y.toFixed(1)}" r="8.5" fill="${it.c}"/>` +
        `<text x="${it.x.toFixed(1)}" y="${(it.y + 3.6).toFixed(1)}" text-anchor="middle" font-family="Inter, Segoe UI, sans-serif" font-size="10" font-weight="600" fill="#141414">${it.l}</text></g>`;
    } else {
      s += `<g class="ax" data-i="${i}"><circle cx="${it.x.toFixed(1)}" cy="${it.y.toFixed(1)}" r="6.5" fill="${it.c}" fill-opacity=".28" stroke="${it.c}" stroke-opacity=".7" stroke-width="1"/></g>`;
    }
  });
  const g = $('gizmo');
  g.innerHTML = s;
  (g as any)._items = items;
}

function dragTool(elm: HTMLElement | SVGElement, onMove: (dx: number, dy: number) => void, onClick?: (e: PointerEvent) => void, onEnd?: () => void) {
  elm.addEventListener('pointerdown', (e: any) => {
    e.preventDefault();
    elm.setPointerCapture(e.pointerId);
    let lx = e.clientX, ly = e.clientY, moved = 0;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - lx, dy = ev.clientY - ly;
      lx = ev.clientX; ly = ev.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 3) onMove(dx, dy);
    };
    const up = (ev: PointerEvent) => {
      elm.removeEventListener('pointermove', move as any);
      elm.removeEventListener('pointerup', up as any);
      if (moved <= 3) onClick?.(ev);
      onEnd?.();
    };
    elm.addEventListener('pointermove', move as any);
    elm.addEventListener('pointerup', up as any);
  });
}

export function initNav(onEnd: () => void) {
  const v = app.viewer;
  $('nav-pan').innerHTML = ic('pan');
  $('nav-zoom').innerHTML = ic('zoom');
  $('nav-frame').innerHTML = ic('frame');
  for (const [id, label, k] of [['nav-pan', 'Pan: drag', 'Shift+MMB'], ['nav-zoom', 'Zoom: drag', 'Wheel'], ['nav-frame', 'Frame all', 'F']]) {
    const b = $(id);
    b.setAttribute('aria-label', label);
    b.dataset.tip = label;
    b.dataset.k = k;
  }
  const g = $('gizmo') as unknown as SVGElement;
  dragTool(g, (dx, dy) => v.orbitBy(dx, dy), (e) => {
    // pointer capture retargets pointerup to the <svg>, so hit-test the actual point
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const a = hit?.closest('.ax') as SVGElement | null;
    const items = (g as any)._items;
    if (a && items) v.viewAxis(items[+a.dataset.i!].dir);
  }, onEnd);
  dragTool($('nav-pan'), (dx, dy) => v.panBy(dx, dy), undefined, onEnd);
  dragTool($('nav-zoom'), (_dx, dy) => v.zoomBy(dy), undefined, onEnd);
  $('nav-frame').onclick = () => v.frame();
  const proj = $('nav-proj');
  proj.onclick = () => app.setOrtho(!v.ortho);
  paintProj();
}

/** Perspective / orthographic button: shows the current projection. */
export function paintProj() {
  const v = app.viewer, b = $('nav-proj');
  const label = v.ortho ? 'Orthographic · click for perspective' : 'Perspective · click for orthographic';
  b.innerHTML = ic(v.ortho ? 'ortho' : 'persp');
  b.classList.toggle('on', v.ortho);
  b.setAttribute('aria-label', label);
  b.dataset.tip = label;
  b.dataset.k = 'Numpad 5';
}

// ------------------------------------------------------------------ legends
export function renderLegends() {
  const v = app.viewer, box = $('legs');
  box.innerHTML = '';
  if (!ui.legends || !v.loaded) return;
  const small = $('vp').clientHeight < 560;
  const s = v.stats;
  if (v.texMode === TexMode.Density && s && s.total.tris) {
    const un = unitName(v.dispUnits), res = v.densityRes;
    const lg = el('section', 'leg' + (small ? ' chipl' : ''));
    lg.setAttribute('aria-label', 'Density legend');
    if (small) lg.innerHTML = `<div class="lt">${ic('m_density')}Texel density<span class="r">median ${fmt2(v.pxPer(s.median))} px/${un}</span></div>`;
    else {
      lg.innerHTML = `<div class="lt">${ic('m_density')}Texel density<span class="r">vs median · ${res} px</span></div>` +
        `<div class="ramp" style="background:var(--h3d-ramp-density)"><span class="mk" id="dens-mk" hidden></span></div>` +
        `<div class="ticks"><span>≤0.5×</span><span>0.71×</span><span>1×</span><span>1.41×</span><span>≥2×</span></div>` +
        `<div class="lf"><span>Median <span class="m">${fmt2(v.pxPer(s.median))} px/${un}</span></span><span>1 tile = <span class="m">${fmt2(v.toDisp(1 / s.median))} ${un}</span></span></div>`;
    }
    box.appendChild(lg);
  }
  if (v.texMode === TexMode.Distortion && s && s.total.tris) {
    const lg = el('section', 'leg' + (small ? ' chipl' : ''));
    lg.setAttribute('aria-label', 'Distortion legend');
    const worst = [...s.meshes].sort((a, b) => b.worst - a.worst)[0];
    const mx = v.distMax;
    if (small) lg.innerHTML = `<div class="lt">${ic('m_distortion')}UV stretch<span class="r">${fmtInt(s.total.over2)} tris ≥ 2×</span></div>`;
    else {
      const t = (k: number) => (1 + (mx - 1) * k).toFixed(1) + '×';
      lg.innerHTML = `<div class="lt">${ic('m_distortion')}UV stretch<span class="r">angle + shape</span></div>` +
        `<div class="ramp" style="background:var(--h3d-ramp-distortion)"></div>` +
        `<div class="ticks"><span>1.0×</span><span>${t(1 / 3)}</span><span>${t(2 / 3)}</span><span>≥${mx}×</span></div>` +
        `<div class="lf"><span><span class="m">${fmtInt(s.total.over2)}</span> tris ≥ 2×</span>` +
        (worst && worst.worst > 1.05 ? `<span>worst <span class="m">${esc(worst.name.slice(0, 18))} ${worst.worst.toFixed(1)}×</span></span><button class="lnk" style="margin-left:auto;font-size:11px">Select worst</button>` : '') + `</div>`;
      lg.querySelector('.lnk')?.addEventListener('click', () => worst.mesh && app.tree.select(worst.mesh, true));
    }
    box.appendChild(lg);
  }
  const st = v.issueStats;
  if (st && (v.inspect.seams || v.inspect.issues)) {
    const lg = el('section', 'leg' + (small ? ' chipl' : ''));
    lg.setAttribute('aria-label', 'Inspect legend');
    const pct = (n: number) => (st.tris ? ((100 * n) / st.tris).toFixed(1) : '0') + '%';
    if (small) lg.innerHTML = `<div class="lt">${ic('o_seams')}UV inspection<span class="r">${fmtInt(st.overlapped)} overlapping · ${fmtInt(st.flipped)} flipped</span></div>`;
    else {
      let h = `<div class="lt">${ic('o_seams')}UV inspection<span class="r">${fmtInt(st.tris)} tris</span></div>`;
      if (v.inspect.seams) h += `<div class="lr"><span class="sw" style="background:#ffd23f"></span>Seams<span class="v">${fmtInt(st.seamEdges)} edges</span></div>` +
        `<div class="lr"><span class="sw" style="background:#ff4fd8"></span>Open borders<span class="v">${fmtInt(st.borderEdges)} edges</span></div>`;
      if (v.inspect.issues) h += `<div class="lr"><span class="sw" style="background:#ff4b3e"></span>Overlapping<span class="v">${fmtInt(st.overlapped)} tris · ${pct(st.overlapped)}</span></div>` +
        `<div class="lr"><span class="sw" style="background:#4682ff"></span>Flipped<span class="v">${fmtInt(st.flipped)} tris · ${pct(st.flipped)}</span></div>`;
      lg.innerHTML = h;
    }
    box.appendChild(lg);
  }
}

// ------------------------------------------------------------------ hover info, measure card
let pending: PointerEvent | null = null, lastPick = 0, hoverText = '';
export const hover = { text: () => hoverText };
const ndcOf = (ev: PointerEvent) => {
  const r = app.viewer.renderer.domElement.getBoundingClientRect();
  return { ndc: new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), r };
};

export function initHover(onText: () => void) {
  const cv = app.viewer.renderer.domElement;
  const card = $('measure');
  const run = () => {
    const ev = pending;
    pending = null;
    if (!ev) return;
    lastPick = performance.now();
    const v = app.viewer;
    if (!v.loaded) return;
    const { ndc, r } = ndcOf(ev);
    const hit = v.pick(ndc);
    let txt = '';
    ui.hoverRatio = null;
    if (hit) {
      const uv = hit.uv;
      const tile = uv && uv.x >= 0 && uv.y >= 0 ? 1001 + Math.floor(uv.x) + Math.floor(uv.y) * 10 : null;
      txt = `<span class="k3">Hover</span> ${esc(hit.mesh.name || 'mesh')}`;
      if (uv) txt += `  <span class="k3">UV</span> ${uv.x.toFixed(3)}  ${uv.y.toFixed(3)}`;
      if (tile) txt += `  <span class="k3">tile</span> ${tile}`;
      const s = v.stats;
      if (hit.ratio && s) {
        ui.hoverRatio = hit.ratio / s.median;
        if (v.texMode === TexMode.Density) txt += `  <span class="k3">density</span> ${ui.hoverRatio.toFixed(2)}×`;
      }
      if (v.texMode === TexMode.Distortion) {
        const a = hit.mesh.geometry.getAttribute('texStretch');
        if (a) txt += `  <span class="k3">stretch</span> ${((a.getX(hit.a) + a.getX(hit.b) + a.getX(hit.c)) / 3).toFixed(1)}×`;
      }
      if (ui.measure && hit.ratio && s) {
        const un = unitName(v.dispUnits);
        const k = hit.ratio / s.median;
        card.innerHTML =
          `<div class="kv"><span class="k">Object</span><span class="v t"></span></div>` +
          `<div class="kv"><span class="k">UV</span><span class="v">${uv ? uv.x.toFixed(3) + '  ' + uv.y.toFixed(3) : '—'}</span></div>` +
          `<div class="kv"><span class="k">Tile</span><span class="v">${tile ?? '—'}</span></div>` +
          `<div class="kv"><span class="k">Density</span><span class="v">${fmt2(v.pxPer(hit.ratio))} px/${un}</span></div>` +
          `<div class="kv"><span class="k">vs median</span><span class="v">${k.toFixed(2)}×</span></div>` +
          `<div class="kv"><span class="k">1 tile</span><span class="v">${fmt2(v.toDisp(1 / hit.ratio))} ${un}</span></div>`;
        (card.querySelector('.v.t') as HTMLElement).textContent = hit.mesh.name || 'mesh';
        card.hidden = false;
        const x = ev.clientX - r.left, y = ev.clientY - r.top;
        const cw = card.offsetWidth, ch = card.offsetHeight;
        card.style.left = (x + 18 + cw > r.width - 8 ? x - 18 - cw : x + 18) + 'px';
        card.style.top = Math.max(8, Math.min(y + 18 + ch > r.height - 8 ? y - 18 - ch : y + 18, r.height - ch - 8)) + 'px';
        v.highlightTri(hit);
      } else { card.hidden = true; v.highlightTri(null); }
    } else { card.hidden = true; v.highlightTri(null); }
    const mk = document.getElementById('dens-mk');
    if (mk) {
      mk.hidden = ui.hoverRatio === null;
      if (ui.hoverRatio !== null) mk.style.left = (Math.min(Math.max(Math.log2(ui.hoverRatio) * 0.5 + 0.5, 0), 1) * 100).toFixed(1) + '%';
    }
    if (txt !== hoverText) { hoverText = txt; onText(); }
  };
  cv.addEventListener('pointermove', (e) => {
    if (e.buttons) { app.viewer.highlightTri(null); card.hidden = true; return; } // navigating
    const first = !pending;
    pending = e;
    if (first) {
      const wait = Math.max(0, 90 - (performance.now() - lastPick));
      setTimeout(() => requestAnimationFrame(run), wait);
    }
  });
  cv.addEventListener('pointerleave', () => {
    pending = null;
    card.hidden = true;
    app.viewer.highlightTri(null);
    if (hoverText) { hoverText = ''; onText(); }
  });
}

// ------------------------------------------------------------------ animation bar
const fpsCache = new WeakMap<THREE.AnimationClip, number>();
function clipFps(c: THREE.AnimationClip): number {
  let f = fpsCache.get(c);
  if (f) return f;
  let dt = Infinity;
  for (const t of c.tracks.slice(0, 20)) for (let i = 1; i < Math.min(t.times.length, 50); i++) { const d = t.times[i] - t.times[i - 1]; if (d > 1e-4 && d < dt) dt = d; }
  f = isFinite(dt) ? Math.round(1 / dt) : 30;
  if (f < 6 || f > 240) f = 30;
  fpsCache.set(c, f);
  return f;
}

let bar: { cur: HTMLElement; frame: HTMLElement; ph: HTMLElement; pf: HTMLElement; scrub: HTMLElement; play: HTMLElement; dur: number; fps: number } | null = null;
let scrubbing = false;

function frameStep(n: number | 'first' | 'last') {
  const v = app.viewer;
  const { t, dur } = v.animTime;
  if (!dur) return;
  if (v.playing) v.togglePlay();
  const fps = bar?.fps ?? 30;
  const total = Math.max(1, Math.round(dur * fps));
  let f = Math.round(t * fps);
  f = n === 'first' ? 0 : n === 'last' ? total : Math.max(0, Math.min(total, f + n));
  v.seek(f / total);
}
export const anim = {
  prev: () => frameStep(-1), next: () => frameStep(1), first: () => frameStep('first'), last: () => frameStep('last'),
};

export function renderAnimBar() {
  const v = app.viewer, l = v.loaded, box = $('anim');
  const show = !!l?.clips.length && v.view === 'model';
  box.hidden = !show;
  $('vp').classList.toggle('anim', show);
  bar = null;
  if (!show || !l) { box.innerHTML = ''; return; }
  const ci = Math.max(0, l.clips.findIndex((c) => v.action?.getClip() === c));
  const clip = l.clips[ci];
  const fps = clipFps(clip), dur = clip.duration;
  const b = (icon: string, label: string, key: string, on = false) => `<button class="b${on ? ' on' : ''}" data-a="${icon}" ${tipAttr(label, key)}>${ic(icon)}</button>`;
  box.innerHTML = `<div class="ar">` +
    b('start', 'First frame', 'Shift+,') + b('stepb', 'Previous frame', ',') +
    `<button class="b${v.playing ? ' on' : ''}" data-a="play" style="min-width:30px" ${tipAttr(v.playing ? 'Pause' : 'Play', 'Space')}>${ic(v.playing ? 'pause' : 'play')}</button>` +
    b('stepf', 'Next frame', '.') + b('end', 'Last frame', 'Shift+.') + b('loop', 'Loop', 'L', v.loop) +
    `<span class="sep"></span><button class="dd" data-a="clip" ${tipAttr('Clip')}><span class="dl"></span><span class="muted" style="font-size:11px">${ci + 1} / ${l.clips.length}</span>${ic('chev', 'cv')}</button>` +
    `<span class="sep"></span><span class="m tv" id="an-t"></span><span class="m td">/ ${dur.toFixed(2)} s</span>` +
    `<span class="sep"></span><span class="m tv" id="an-f"></span><span class="m td">/ ${Math.round(dur * fps)} · ${fps} fps</span>` +
    `<div class="sp"></div><span id="an-speed"></span></div>` +
    `<div class="scrub" id="an-scrub"></div>`;
  (box.querySelector('.dd .dl') as HTMLElement).textContent = clip.name || 'Clip ' + (ci + 1);
  const sp = seg([0.25, 0.5, 1, 2].map((x) => ({ label: x + '×', value: String(x), on: v.speed === x })), (x) => { v.speed = +x; renderAnimBar(); });
  sp.setAttribute('aria-label', 'Speed');
  box.querySelector('#an-speed')!.replaceWith(sp);
  box.querySelectorAll<HTMLElement>('[data-a]').forEach((e) => {
    e.onclick = () => {
      const a = e.dataset.a;
      if (a === 'play') v.togglePlay();
      else if (a === 'start') anim.first();
      else if (a === 'stepb') anim.prev();
      else if (a === 'stepf') anim.next();
      else if (a === 'end') anim.last();
      else if (a === 'loop') v.setLoop(!v.loop);
      else if (a === 'clip') openMenu(e, [{ head: 'Clip' }, ...l.clips.map((c, i) => ({ label: c.name || 'Clip ' + (i + 1), key: c.duration.toFixed(2) + ' s', checked: i === ci, onClick: () => v.playClip(i) }))]);
    };
  });
  const scrub = box.querySelector('#an-scrub') as HTMLElement;
  bar = { cur: box.querySelector('#an-t')!, frame: box.querySelector('#an-f')!, ph: el('span', 'phd'), pf: el('span', 'pf'), scrub, play: box.querySelector('[data-a=play]')!, dur, fps };
  paintTicks();
  const seekAt = (x: number) => {
    const r = scrub.getBoundingClientRect();
    v.seek(Math.min(Math.max((x - r.left) / r.width, 0), 1));
  };
  scrub.addEventListener('pointerdown', (e) => {
    scrub.setPointerCapture(e.pointerId);
    scrubbing = true;
    if (v.playing) v.togglePlay();
    seekAt(e.clientX);
    const mv = (ev: PointerEvent) => seekAt(ev.clientX);
    const up = () => { scrubbing = false; scrub.removeEventListener('pointermove', mv); scrub.removeEventListener('pointerup', up); };
    scrub.addEventListener('pointermove', mv);
    scrub.addEventListener('pointerup', up);
  });
  updateAnimBar();
}

/** Frame ticks with labels every N frames, so labels never collide. */
export function paintTicks() {
  if (!bar) return;
  const { scrub, dur, fps } = bar;
  const w = scrub.clientWidth || 600;
  const total = Math.max(1, Math.round(dur * fps));
  const steps = [1, 2, 5, 10, 12, 24, 30, 60, 120, 240, 600, 1200, 3000];
  const major = steps.find((s) => (s / total) * w >= 42) ?? total;
  const minor = steps.find((s) => (s / total) * w >= 8 && major % s === 0) ?? major;
  let h = '';
  for (let f = 0; f <= total; f += minor) {
    const x = (f / total) * 100;
    const mj = f % major === 0;
    h += `<span class="tk${mj ? ' mj' : ''}" style="left:${x}%"></span>` + (mj ? `<span class="tl" style="left:${x}%">${f}</span>` : '');
  }
  scrub.innerHTML = h;
  scrub.append(bar.ph, bar.pf);
}

export function updateAnimBar() {
  if (!bar) return;
  const { t, dur } = app.viewer.animTime;
  if (!dur) return;
  const tt = Math.min(t, dur);
  const total = Math.max(1, Math.round(dur * bar.fps));
  const f = Math.min(total, Math.round(tt * bar.fps));
  const ts = tt.toFixed(2) + ' s', fs = String(f);
  if (bar.cur.textContent !== ts) bar.cur.textContent = ts;
  if (bar.frame.textContent !== fs) bar.frame.textContent = fs;
  const x = ((tt / dur) * 100).toFixed(2) + '%';
  bar.ph.style.left = x;
  bar.pf.style.left = x;
  if (bar.pf.textContent !== fs) bar.pf.textContent = fs;
  void scrubbing;
}

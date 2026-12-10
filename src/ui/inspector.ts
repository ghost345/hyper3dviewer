/** Inspector panel: Material / UV / Light / Info tabs (Image for a texture-only tab). */
import * as THREE from 'three';
import { HDRIS } from '../viewer';
import { $, ic, esc, el, fmt, fmtInt, fmtBytes, kv, option, section, seg, slider, tipAttr, openMenu, toast } from './dom';
import { app, ui, type InspTab } from './state';
import { MAP_SLOTS } from '../viewer';
import { UNITS, RESOLUTIONS, uvSetMenu, lightMenu, lightName } from './header';
import { extOf } from '../loaders';

export const SLOT_LABEL: Record<string, string> = {
  map: 'Base color', normalMap: 'Normal', roughnessMap: 'Roughness', metalnessMap: 'Metallic', aoMap: 'Ambient occlusion',
  emissiveMap: 'Emissive', alphaMap: 'Opacity', bumpMap: 'Bump', displacementMap: 'Displacement', specularMap: 'Specular',
  clearcoatMap: 'Clearcoat', clearcoatNormalMap: 'Clearcoat normal', clearcoatRoughnessMap: 'Clearcoat roughness',
  transmissionMap: 'Transmission', thicknessMap: 'Thickness', sheenColorMap: 'Sheen', sheenRoughnessMap: 'Sheen roughness',
  iridescenceMap: 'Iridescence', anisotropyMap: 'Anisotropy', specularIntensityMap: 'Specular intensity', specularColorMap: 'Specular color', lightMap: 'Lightmap',
};
const SLOT_CHANNEL: Record<string, string> = { roughnessMap: 'G', metalnessMap: 'B', aoMap: 'R', alphaMap: 'G', transmissionMap: 'R', thicknessMap: 'G', clearcoatMap: 'R', clearcoatRoughnessMap: 'G', sheenRoughnessMap: 'A', iridescenceMap: 'R', specularIntensityMap: 'A' };
const COMMON_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap'];

const TABS: [InspTab, string, string][] = [['material', 'Material', 'mat'], ['uv', 'UV', 'uv'], ['light', 'Light', 'sun'], ['info', 'Info', 'info']];

const meshMats = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material : [m.material]);

// ------------------------------------------------------------------ texture helpers
const thumbs = new WeakMap<THREE.Texture, string>();
function thumb(t: THREE.Texture): string {
  let u = thumbs.get(t);
  if (u !== undefined) return u;
  u = '';
  const img: any = t.image;
  try {
    if (img && (img instanceof HTMLImageElement || img instanceof ImageBitmap || img instanceof HTMLCanvasElement) && img.width) {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d')!;
      if (t.flipY === false && !(img instanceof HTMLImageElement)) { g.translate(0, 64); g.scale(1, -1); }
      g.drawImage(img, 0, 0, 64, 64);
      u = c.toDataURL('image/png');
    }
  } catch { u = ''; }
  thumbs.set(t, u);
  return u;
}
export function texFile(t: THREE.Texture): string {
  if (t.name) return t.name;
  const src: string | undefined = (t.image as any)?.src ?? (t.source?.data as any)?.src;
  if (src && !src.startsWith('blob:') && !src.startsWith('data:')) return decodeURIComponent(src.split(/[?#]/)[0].split(/[\\/]/).pop() || '');
  return 'embedded';
}
const texRes = (t: THREE.Texture) => {
  const i: any = t.image;
  if (!i?.width) return '';
  return i.width === i.height ? `${i.width}²` : `${i.width}×${i.height}`;
};
const missing = (t: THREE.Texture) => !t.image || ((t.image as any).width === 0 && !(t as any).isDataTexture);

/** Slot rows on screen, so an image dropped on one can replace that texture. */
let slotTargets: { mat: THREE.Material; slot: string }[] = [];
export function slotAt(x: number, y: number): { mat: THREE.Material; slot: string } | null {
  const r = document.elementFromPoint(x, y)?.closest('.slot[data-si]') as HTMLElement | null;
  return r ? slotTargets[+r.dataset.si!] ?? null : null;
}
export function highlightSlot(x: number | null, y = 0) {
  document.querySelectorAll('.slot.drop').forEach((e) => e.classList.remove('drop'));
  if (x === null) return;
  (document.elementFromPoint(x, y)?.closest('.slot[data-si]') as HTMLElement | null)?.classList.add('drop');
}

// ------------------------------------------------------------------ render
export function renderInspector() {
  if (ui.sliding) return;
  const doc = app.active();
  const tabsEl = $('itabs'), body = $('ibody');
  const imageOnly = doc?.kind === 'image';
  const tab: InspTab = imageOnly ? 'image' : ui.inspTab === 'image' ? 'material' : ui.inspTab;
  const tabs = imageOnly ? [['image', 'Image', 'image']] as [InspTab, string, string][] : TABS;
  tabsEl.innerHTML = '';
  for (const [id, label, icon] of tabs) {
    const b = el('button', 'itab' + (id === tab ? ' on' : ''), ic(icon) + `<span>${label}</span>`);
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(id === tab));
    b.title = label;
    b.onclick = () => { ui.inspTab = id; renderInspector(); };
    tabsEl.appendChild(b);
  }
  const scroll = body.dataset.tab === tab ? body.scrollTop : 0;
  body.innerHTML = '';
  body.dataset.tab = tab;
  slotTargets = [];
  if (!doc || doc.status !== 'ready') {
    body.appendChild(el('div', 'emp', doc?.status === 'loading' ? 'Loading…' : doc?.status === 'error' ? 'Nothing to show: the file did not open.' : 'Open a model to see its materials, UVs and info.'));
    return;
  }
  if (tab === 'material') renderMaterial(body);
  else if (tab === 'uv') renderUV(body);
  else if (tab === 'light') renderLight(body);
  else if (tab === 'info') renderInfo(body);
  else renderImage(body);
  body.scrollTop = scroll;
}

function renderMaterial(body: HTMLElement) {
  const v = app.viewer;
  const selMeshes = [...v.selected];
  const all = new Map<THREE.Material, number>();
  for (const m of v.meshes) for (const mat of meshMats(m)) all.set(mat, (all.get(mat) ?? 0) + 1);
  const selMats = new Set<THREE.Material>();
  for (const m of selMeshes) for (const mat of meshMats(m)) selMats.add(mat);
  const scope = selMeshes.length && ui.scope === 'sel' ? 'sel' : 'all';
  const fr = el('div', 'fr');
  fr.style.height = '36px';
  const sg = seg([
    { label: `Selection · ${selMats.size}`, value: 'sel', on: scope === 'sel', disabled: !selMeshes.length, title: selMeshes.length ? 'Materials of the selected objects' : 'Nothing selected' },
    { label: `All · ${all.size}`, value: 'all', on: scope === 'all' },
  ], (x) => { ui.scope = x as 'sel' | 'all'; renderInspector(); });
  sg.style.flex = '1';
  fr.appendChild(sg);
  body.appendChild(fr);

  const mats = scope === 'sel' ? [...selMats] : [...all.keys()];
  const shown = mats.slice(0, 60);
  for (const mat of shown) {
    const sm = mat as any;
    const col = sm.color?.isColor ? '#' + (sm.color as THREE.Color).getHexString() : '#888';
    const h = el('div', 'mat', ic('mat') + `<span class="sw" style="background:${col}"></span><span class="mn"></span><span class="r">${all.get(mat) ?? 0} object${all.get(mat) === 1 ? '' : 's'}</span>`);
    (h.querySelector('.mn') as HTMLElement).textContent = mat.name || mat.type;
    (h.querySelector('.mn') as HTMLElement).title = `${mat.name || '(unnamed)'} · ${mat.type}`;
    body.appendChild(h);
    const orig = (mat.userData.h3orig ?? {}) as Record<string, THREE.Texture | null>;
    let any = false;
    for (const slot of MAP_SLOTS) {
      const t = sm[slot] as THREE.Texture | null;
      if (!t?.isTexture) continue;
      any = true;
      const miss = missing(t);
      const row = el('div', 'slot' + (miss ? ' miss' : ''));
      row.dataset.si = String(slotTargets.length);
      slotTargets.push({ mat, slot });
      const th = miss ? `<span class="th">${ic('warn')}</span>` : (() => { const u = thumb(t); return u ? `<img class="th" src="${u}" alt="">` : `<span class="th"></span>`; })();
      const replaced = slot in orig && orig[slot] !== t;
      const file = texFile(t);
      row.innerHTML = th + `<div class="tt"><span class="sn">${esc(SLOT_LABEL[slot] ?? slot)}${replaced ? '<span class="rep">replaced</span>' : ''}</span>` +
        `<span class="sf">${miss ? esc(file) + ' · not found' : esc(file) + (texRes(t) ? ' · ' + texRes(t) : '')}</span></div>` +
        (miss ? `<button class="btn" style="height:20px;padding:0 6px;font-size:11px">${ic('locate')}Locate…</button>` : `<span class="bdg">${SLOT_CHANNEL[slot] ?? 'RGB'}</span>`) +
        `<button class="b rm" ${tipAttr('Remove texture')}>${ic('x')}</button>`;
      (row.querySelector('.sf') as HTMLElement).title = file;
      row.querySelector('.rm')!.addEventListener('click', () => v.removeMap(mat, slot));
      row.querySelector('.btn')?.addEventListener('click', () => app.locateTexture(mat, slot));
      row.title = 'Drop an image here to replace it';
      body.appendChild(row);
    }
    const empty = COMMON_SLOTS.filter((s) => sm[s] === null || (s in sm && !sm[s])).map((s) => SLOT_LABEL[s]);
    if (!any || empty.length) {
      body.appendChild(el('div', 'emp', ic('drop') + `<span>${any ? esc(empty.join(', ')) + ' — empty. ' : 'No textures. '}Drop an image on the model to add one.</span>`));
    }
  }
  if (mats.length > shown.length) body.appendChild(el('div', 'emp', `+${mats.length - shown.length} more materials. Select an object to see its own.`));

  body.appendChild(section('image', 'Texture display'));
  body.appendChild(option('Flip normal Y', v.normalFlipY, (x) => { v.setNormalFlipY(x); app.refresh(); }));
  body.appendChild(el('div', 'hint', 'Turn on if bumps look inverted. The file does not say whether its normal maps are OpenGL- or DirectX-style.'));
  const f = el('div', 'fr');
  f.appendChild(el('span', 'lab', 'Filtering'));
  const fs = seg([{ label: 'Smooth', value: 's', on: !v.nearest }, { label: 'Pixelated  N', value: 'p', on: v.nearest }], (x) => app.setNearest(x === 'p'));
  fs.style.flex = '1';
  f.appendChild(fs);
  body.appendChild(f);
  const rf = el('div', 'fr');
  rf.style.height = '34px';
  const rb = el('button', 'btn', ic('restore') + 'Restore original textures') as HTMLButtonElement;
  rb.disabled = !v.hasChangedMaps;
  rb.title = 'Put back the textures the file came with';
  rb.onclick = () => v.restoreOriginalMaps();
  rf.appendChild(rb);
  body.appendChild(rf);
}

function ddRow(label: string, value: string, onClick: (a: HTMLElement) => void) {
  const f = el('div', 'fr');
  f.appendChild(el('span', 'lab', esc(label)));
  const b = el('button', 'dd wide', `<span class="dl">${esc(value)}</span>` + ic('chev', 'cv'));
  b.onclick = () => onClick(b);
  f.appendChild(b);
  return f;
}

function renderUV(body: HTMLElement) {
  const v = app.viewer;
  const i = Math.max(0, v.uvChannels.indexOf(v.uvChannel));
  body.appendChild(ddRow('UV set', v.uvChannels.length ? `UV ${i} · ${v.uvChannel}` : 'none', (a) => uvSetMenu(a)));
  const s = v.stats;
  body.appendChild(section('m_density', 'Texel density', v.selected.size ? 'selection highlighted' : 'all objects'));
  body.appendChild(ddRow('Resolution', v.texRes + ' px', (a) => openMenu(a, [{ head: 'Texture resolution' }, ...RESOLUTIONS.map((r) => ({ label: r + ' px', checked: r === v.texRes, onClick: () => app.setTexRes(r) }))])));
  body.appendChild(ddRow('Scene units', UNITS.find((u) => u[0] === v.units)?.[2] ?? '?', (a) => openMenu(a, [{ head: 'Scene units' }, ...UNITS.map(([k, , n]) => ({ label: n, checked: k === v.units, onClick: () => app.setUnits(k) }))])));
  if (!s || !s.total.tris) {
    body.appendChild(el('div', 'emp', ic('warn') + '<span>No UV coordinates in this file: density, distortion and UV view need UVs.</span>'));
  } else {
    const u = v.units, res = v.texRes;
    const pxm = (r: number) => (r / u) * res;
    const tiles = [...s.total.tiles].sort((a, b) => a - b);
    const g = el('div', 'kg');
    g.style.paddingTop = '2px';
    g.innerHTML = [['Median', fmtInt(pxm(s.median))], ['Average', fmtInt(pxm(s.total.ratio))], ['1 tile', fmt(u / s.median) + ' m'], ['UDIM', tiles.length > 3 ? tiles.slice(0, 2).join(' · ') + ' …' : tiles.join(' · ') || '—']]
      .map(([k, val]) => `<div><span class="k">${k}</span><span class="v" title="${esc(tiles.join(', '))}">${esc(val)}</span></div>`).join('');
    body.appendChild(g);
    body.appendChild(option('Measure under cursor', ui.measure, (x) => { ui.measure = x; app.refresh(); }));
    if (s.meshes.length > 1) {
      const wrap = el('div');
      wrap.style.padding = '4px 2px 0';
      const list = [...s.meshes].sort((a, b) => b.ratio - a.ratio).slice(0, 40);
      const maxR = Math.max(...list.map((m) => m.ratio / s.median), 2);
      wrap.innerHTML = `<table class="tb" aria-label="Density per object"><thead><tr><th style="width:44%">Object</th><th class="n" style="width:22%">px/m</th><th class="n" style="width:34%">× median</th></tr></thead><tbody></tbody></table>`;
      const tb = wrap.querySelector('tbody')!;
      for (const m of list) {
        const k = m.ratio / s.median;
        const col = k >= 1.19 ? '#ff9a8c' : k <= 0.84 ? '#8fb0ff' : '#ececec';
        const tr = document.createElement('tr');
        if (m.mesh && v.selected.has(m.mesh)) tr.className = 'sel';
        tr.innerHTML = `<th style="font-weight:400" title="${esc(m.name)}">${esc(m.name)}</th><td class="n">${fmtInt(pxm(m.ratio))}</td>` +
          `<td class="n"><span class="bar" style="width:${Math.round(6 + 26 * Math.min(k / maxR, 1))}px;background:${col}"></span>${k.toFixed(2)}×</td>`;
        tr.onclick = () => m.mesh && app.tree.select(m.mesh, true);
        tb.appendChild(tr);
      }
      body.appendChild(wrap);
    }
  }

  const ins = v.inspect;
  body.appendChild(section('o_seams', 'Inspect', 'whole file'));
  const sw = (c: string) => `<span class="swc" style="background:${c}"></span>`;
  body.appendChild(option('UV seams and open borders', ins.seams, (x) => app.setInspect('seams', x), '', sw('#ffd23f')));
  body.appendChild(option('Overlapping and flipped', ins.issues, (x) => app.setInspect('issues', x), '', sw('#ff4b3e')));
  body.appendChild(option('Normals', ins.normals, (x) => app.setInspect('normals', x), '', sw('#5cd16a')));
  body.appendChild(option('Tangents', ins.tangents, (x) => app.setInspect('tangents', x), '', sw('#ff9a3d')));
  if (ins.normals || ins.tangents) {
    body.appendChild(slider({ label: 'Length', min: 0.1, max: 5, step: 0.1, value: v.helperScale, fmtv: (x) => x.toFixed(1) + '×', onInput: (x) => v.setHelperScale(x) }));
  }
  body.appendChild(option('Skeleton', ins.skeleton, (x) => app.setInspect('skeleton', x)));
  const st = v.issueStats;
  if (st) {
    const pct = (n: number) => (st.tris ? ((100 * n) / st.tris).toFixed(1) : '0') + '%';
    const wrap = el('div');
    wrap.style.padding = '4px 2px 0';
    const rows: [string, string, string, string][] = [['#ffd23f', 'Seam edges', fmtInt(st.seamEdges), ''], ['#ff4fd8', 'Open borders', fmtInt(st.borderEdges), ''],
      ['#ff4b3e', 'Overlapping tris', fmtInt(st.overlapped), pct(st.overlapped)], ['#4682ff', 'Flipped tris', fmtInt(st.flipped), pct(st.flipped)]];
    if (s) rows.push(['#ff4b3e', 'Stretch ≥ 2×', fmtInt(s.total.over2), s.total.tris ? ((100 * s.total.over2) / s.total.tris).toFixed(1) + '%' : '']);
    wrap.innerHTML = `<table class="tb" aria-label="UV inspection"><thead><tr><th style="width:52%">Check</th><th class="n" style="width:22%">Count</th><th class="n" style="width:26%">Share</th></tr></thead><tbody>` +
      rows.map(([c, n, k, p]) => `<tr><th style="font-weight:400"><span class="sq" style="background:${c}"></span>${n}</th><td class="n">${k}</td><td class="n muted">${p}</td></tr>`).join('') + '</tbody></table>';
    body.appendChild(wrap);
    const probs = v.inspections.filter((x) => x.stats.flipped || x.stats.overlapped || x.stats.borderEdges)
      .sort((a, b) => (b.stats.flipped + b.stats.overlapped) - (a.stats.flipped + a.stats.overlapped)).slice(0, 12);
    if (probs.length) {
      body.appendChild(section('warn', 'Problems by object', String(probs.length)));
      for (const p of probs) {
        const [c, t] = p.stats.flipped ? ['#4682ff', `${fmtInt(p.stats.flipped)} flipped`] : p.stats.overlapped ? ['#ff4b3e', `${fmtInt(p.stats.overlapped)} overlapping`] : ['#ff4fd8', `${fmtInt(p.stats.borderEdges)} open edges`];
        const r = el('button', 'opt', `<span class="swc" style="width:8px;height:8px;background:${c}"></span><span class="ol"></span><span class="k">${t}</span>`);
        (r.querySelector('.ol') as HTMLElement).textContent = p.mesh.name || '(mesh)';
        r.onclick = () => app.tree.select(p.mesh, true);
        body.appendChild(r);
      }
    }
  }
  body.appendChild(section('uv', 'UV view'));
  body.appendChild(option('Wireframe in UV view', v.wireInUV, (x) => { v.setWire(v.wireOnModel, x); app.refresh(); }));
  body.appendChild(option('Faces in UV view', v.uvFaces, (x) => { v.setUVFaces(x); app.refresh(); }, 'V'));
}

function renderLight(body: HTMLElement) {
  const v = app.viewer;
  body.appendChild(ddRow('Preset', lightName(), (a) => lightMenu(a)));
  const n = el('div', 'fr', `<span class="lab"></span><span class="m muted" style="font-size:11px">${HDRIS.filter((h) => !h.file).length} procedural · ${HDRIS.filter((h) => h.file).length} HDRI</span>`);
  n.style.minHeight = '20px';
  body.appendChild(n);
  const hf = el('div', 'fr', '<span class="lab">HDRI</span>');
  const hb = el('button', 'btn wide', ic('open') + 'Load .hdr / .exr…');
  hb.onclick = () => app.pickHdri();
  hf.appendChild(hb);
  body.appendChild(hf);
  const bf = el('div', 'fr', '<span class="lab">Background</span>');
  const bs = seg([['blur', 'Blur'], ['hdri', 'HDRI'], ['dark', 'Dark'], ['grey', 'Grey']].map(([value, label]) => ({ label, value, on: ui.bg === value })), (x) => { ui.bg = x; v.setBackground(x); renderInspector(); });
  bs.style.flex = '1';
  bf.appendChild(bs);
  body.appendChild(bf);
  body.appendChild(slider({ label: 'Exposure', min: -3, max: 3, step: 0.05, value: ui.exposure, fmtv: (x) => (x >= 0 ? '+' : '') + x.toFixed(1) + ' EV', onInput: (x) => { ui.exposure = x; v.setExposure(x); } }));
  body.appendChild(slider({ label: 'Rotation', min: 0, max: 360, step: 1, value: ui.envRot, fmtv: (x) => Math.round(x) + '°', onInput: (x) => { ui.envRot = x; v.setEnvRotation(x); } }));
  body.appendChild(slider({ label: 'AO strength', min: 0.25, max: 3, step: 0.05, value: v.aoStrength, fmtv: (x) => x.toFixed(2), onInput: (x) => v.setAOStrength(x) }));
  body.appendChild(option('Neutral white balance', v.neutralEnv, async (x) => { await v.setNeutralEnv(x); renderInspector(); }));
  body.appendChild(section('settings', 'Viewport'));
  body.appendChild(option('Floor grid', ui.grid, (x) => app.setGrid(x), 'G'));
  body.appendChild(option('Navigation gizmo', ui.gizmo, (x) => app.setGizmo(x)));
  body.appendChild(option('Legends on viewport', ui.legends, (x) => { ui.legends = x; app.refresh(); }));
}

/** Plain-text summary for "Copy info". */
let infoText = '';
function renderInfo(body: HTMLElement) {
  const v = app.viewer, doc = app.active()!, l = v.loaded!;
  const lines: string[] = [];
  const add = (k: string, val: string, cls = '') => { body.appendChild(kv(k, val, cls)); lines.push(`${k.padEnd(12)} ${val}`); };
  body.appendChild(section('file3d', 'File'));
  lines.push('File');
  add('Name', doc.name, 't');
  if (doc.path) add('Folder', doc.path.replace(/[\\/][^\\/]*$/, ''));
  add('Format', extOf(doc.name).toUpperCase());
  if (doc.size) add('Size', fmtBytes(doc.size));
  if (doc.loadTime !== undefined) add('Loaded in', doc.loadTime.toFixed(2) + ' s');
  let tris = 0, verts = 0, bones = 0, cams = 0;
  const mats = new Set<THREE.Material>(), texs = new Set<THREE.Texture>();
  let miss = 0;
  for (const m of v.meshes) {
    const g = m.geometry;
    verts += g.getAttribute('position').count;
    tris += (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
    for (const mat of meshMats(m)) {
      mats.add(mat);
      for (const k in mat) { const t = (mat as any)[k]; if (t?.isTexture) texs.add(t); }
    }
    if ((m as THREE.SkinnedMesh).isSkinnedMesh) bones = Math.max(bones, (m as THREE.SkinnedMesh).skeleton.bones.length);
  }
  texs.forEach((t) => { if (missing(t)) miss++; });
  l.root.traverse((o) => { if ((o as THREE.Camera).isCamera) cams++; });
  const size = v.bounds().getSize(new THREE.Vector3());
  body.appendChild(section('model', 'Scene'));
  lines.push('', 'Scene');
  add('Objects', fmtInt(v.meshes.length) + (cams ? ` · ${cams} camera${cams > 1 ? 's' : ''}` : ''));
  add('Triangles', fmtInt(tris));
  add('Vertices', fmtInt(verts));
  add('Materials', String(mats.size));
  const nmiss = Math.max(miss, l.missing.length);
  add('Textures', texs.size + (nmiss ? ` · ${nmiss} missing` : ''), nmiss ? 'warn' : '');
  if (bones) add('Bones', String(bones));
  add('Clips', String(l.clips.length));
  add('UV sets', String(v.uvChannels.length));
  const un = UNITS.find((u) => u[0] === v.units)?.[1] ?? '';
  add('Bounds', `${fmt(size.x * v.units)} × ${fmt(size.y * v.units)} × ${fmt(size.z * v.units)} m`);
  if (l.missing.length) {
    body.appendChild(section('warn', 'Missing textures', `<span class="warn">${l.missing.length}</span>`));
    lines.push('', 'Missing textures');
    for (const f of l.missing.slice(0, 50)) {
      const r = el('div', 'slot miss');
      r.style.height = '30px';
      r.innerHTML = `<span class="th" style="width:20px;height:20px">${ic('warn')}</span><div class="tt"><span class="sf"></span></div>`;
      (r.querySelector('.sf') as HTMLElement).textContent = f;
      (r.querySelector('.sf') as HTMLElement).title = f;
      body.appendChild(r);
      lines.push('  ' + f);
    }
    body.appendChild(el('div', 'hint f', 'Missing slots show “Locate…” in the Material tab.'));
  }
  void un;
  infoText = lines.join('\n');
  const cf = el('div', 'fr');
  cf.style.height = '36px';
  const cb = el('button', 'btn', ic('copy') + 'Copy info as text');
  cb.onclick = () => navigator.clipboard.writeText(infoText).then(() => toast('Info copied', true), () => toast('Cannot copy to the clipboard'));
  cf.appendChild(cb);
  body.appendChild(cf);
}

function renderImage(body: HTMLElement) {
  const v = app.viewer, doc = app.active()!;
  const t: any = doc.tex;
  body.appendChild(section('image', 'Image'));
  body.appendChild(kv('Name', doc.name, 't'));
  if (doc.path) body.appendChild(kv('Folder', doc.path.replace(/[\\/][^\\/]*$/, '')));
  if (t?.image?.width) body.appendChild(kv('Size', `${t.image.width} × ${t.image.height}`));
  body.appendChild(kv('Format', extOf(doc.name).toUpperCase()));
  if (t) body.appendChild(kv('Color space', t.colorSpace === THREE.SRGBColorSpace ? 'sRGB' : 'linear'));
  if (doc.size) body.appendChild(kv('File size', fmtBytes(doc.size)));
  body.appendChild(section('settings', 'View'));
  const cf = el('div', 'fr', '<span class="lab">Channels</span>');
  const cs = seg(['RGB', 'R', 'G', 'B', 'A'].map((c, i) => ({ label: c, value: String(i), on: ui.channel === i })), (x) => { ui.channel = +x; v.setChannel(+x); app.refresh(); });
  cs.style.flex = '1';
  cf.appendChild(cs);
  body.appendChild(cf);
  body.appendChild(option('Pixelated', v.nearest, (x) => app.setNearest(x), 'N'));
  body.appendChild(el('div', 'hint f', 'Drop a model into this window to see the texture on it.'));
}

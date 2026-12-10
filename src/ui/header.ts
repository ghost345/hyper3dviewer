/**
 * Viewport header: one row of floating groups (view, display, texture modes + context control,
 * overlays, AO, light). When it does not fit, it collapses in measured stages 0..4.
 */
import { HDRIS } from '../viewer';
import { TexMode } from '../shaderPatch';
import { $, ic, esc, openMenu, slider, el, type MenuItem } from './dom';
import { app, ui } from './state';

export const MODES: [number, string, string][] = [
  [TexMode.Material, 'Material', 'm_material'], [TexMode.Checker, 'Checker', 'm_checker'], [TexMode.Gradient, 'UV gradient', 'm_gradient'],
  [TexMode.Udim, 'UDIM', 'm_udim'], [TexMode.Density, 'Density', 'm_density'], [TexMode.User, 'Custom', 'm_custom'],
  [TexMode.Clay, 'Clay', 'm_clay'], [TexMode.Distortion, 'Distortion', 'm_distortion'],
];
export const MATVIEWS: [number, string][] = [
  [0, 'Shaded'], [1, 'Base color'], [2, 'Roughness'], [3, 'Metallic'], [4, 'Normal · world'], [9, 'Normal · tangent map'],
  [5, 'Ambient occlusion'], [6, 'Emissive'], [7, 'Alpha'], [8, 'UV'],
];
export const UNITS: [number, string, string][] = [[1, 'm', 'meters'], [0.01, 'cm', 'centimeters'], [0.001, 'mm', 'millimeters'], [0.0254, 'in', 'inches']];
export const RESOLUTIONS = [512, 1024, 2048, 4096, 8192];
const CHECKER_SCALES = [1, 2, 4, 8, 16, 32, 64];
const DIST_MAX = [1.5, 2, 2.8, 4];
const CHANNELS = ['RGB', 'R', 'G', 'B', 'A'];

const vh = () => $('vh');
let aoLabel: HTMLElement | null = null, aoPg: HTMLElement | null = null, aoIcon = false;

function btn(cls: string, html: string, tip: string, key: string | undefined, onClick: (e: MouseEvent) => void, dim?: string) {
  const b = document.createElement('button');
  if (cls) b.className = cls;
  b.innerHTML = html;
  b.setAttribute('aria-label', tip + (key ? ` (${key})` : ''));
  b.dataset.tip = tip;
  if (key) b.dataset.k = key;
  if (dim) b.dataset.d = dim;
  b.onclick = onClick;
  return b;
}
const grp = (...kids: (HTMLElement | null)[]) => {
  const g = el('div', 'grp');
  for (const k of kids) if (k) g.appendChild(k);
  return g;
};
function segIcons(items: { icon: string; label: string; key?: string; on: boolean; showLabel: boolean; disabled?: boolean; dim?: string; onClick: () => void }[], cls = 'seg ic') {
  const s = el('div', cls);
  s.setAttribute('role', 'group');
  for (const it of items) {
    const b = btn(it.on ? 'on' : '', ic(it.icon) + (it.showLabel ? `<span>${esc(it.label)}</span>` : ''), it.label, it.key, it.onClick, it.dim);
    if (it.disabled) { b.classList.add('x'); }
    s.appendChild(b);
  }
  return s;
}
const dd = (label: string, tip: string, onClick: (e: MouseEvent) => void, cls = 'dd') =>
  btn(cls, `<span class="dl">${esc(label)}</span>` + ic('chev', 'cv'), tip, undefined, onClick);
const lb = (t: string) => el('span', 'lb', esc(t));

function modeName(m: number) { return MODES.find((x) => x[0] === m)?.[1] ?? ''; }
function matViewName() { return MATVIEWS.find((x) => x[0] === app.viewer.matView)?.[1] ?? 'Shaded'; }

// ------------------------------------------------------------------ menus
export function matViewMenu(anchor: HTMLElement) {
  const v = app.viewer;
  const items: MenuItem[] = [{ head: 'Material channel' }];
  MATVIEWS.forEach(([id, name], i) => {
    items.push({ label: name, checked: v.matView === id, onClick: () => v.setMatView(id) });
    if (i === 0) items.push({ sep: true });
  });
  items.push({ sep: true }, { label: 'Flip normal Y', key: 'green', checked: v.normalFlipY, title: 'Turn on if bumps look inverted', onClick: () => { v.setNormalFlipY(!v.normalFlipY); app.refresh(); } });
  openMenu(anchor, items, { width: 210 });
}

function pickMenu<T>(anchor: HTMLElement, head: string, list: T[], cur: T, label: (x: T) => string, set: (x: T) => void, key?: (x: T) => string) {
  openMenu(anchor, [{ head }, ...list.map((x) => ({ label: label(x), key: key?.(x), checked: x === cur, onClick: () => set(x) }))]);
}

export function overlaysMenu(anchor: HTMLElement) {
  const v = app.viewer, ins = v.inspect;
  const sw = (a: string, b: string) => `<span class="sw2"><span style="background:${a}"></span><span style="background:${b}"></span></span>`;
  const len = slider({ label: 'Length', min: 0.1, max: 5, step: 0.1, value: v.helperScale, fmtv: (x) => x.toFixed(1) + '×', onInput: (x) => v.setHelperScale(x) });
  openMenu(anchor, [
    { head: 'Mesh' },
    { label: 'Wireframe on model', icon: 'o_wire', key: 'W', checked: v.wireOnModel, keepOpen: true, onClick: () => { v.setWire(!v.wireOnModel, v.wireInUV); app.refresh(); } },
    { label: 'Skeleton', icon: 'armature', checked: ins.skeleton, keepOpen: true, onClick: () => app.setInspect('skeleton', !ins.skeleton) },
    { label: 'Normals', html: sw('#5cd16a', '#5cd16a'), checked: ins.normals, keepOpen: true, onClick: () => app.setInspect('normals', !ins.normals) },
    { label: 'Tangents', html: sw('#ff9a3d', '#ff9a3d'), checked: ins.tangents, keepOpen: true, onClick: () => app.setInspect('tangents', !ins.tangents) },
    { el: len },
    { sep: true }, { head: 'UV' },
    { label: 'Seams · open borders', html: sw('#ffd23f', '#ff4fd8'), checked: ins.seams, keepOpen: true, onClick: () => app.setInspect('seams', !ins.seams) },
    { label: 'Overlaps · flipped', html: sw('#ff4b3e', '#4682ff'), checked: ins.issues, keepOpen: true, onClick: () => app.setInspect('issues', !ins.issues) },
    { label: 'Measure under cursor', icon: 'o_measure', checked: ui.measure, keepOpen: true, onClick: () => { ui.measure = !ui.measure; app.refresh(); } },
    { sep: true }, { head: 'Viewport' },
    { label: 'Floor grid', icon: 'o_grid', key: 'G', checked: ui.grid, keepOpen: true, onClick: () => app.setGrid(!ui.grid) },
    { label: 'Navigation gizmo', icon: 'o_gizmo', checked: ui.gizmo, keepOpen: true, onClick: () => app.setGizmo(!ui.gizmo) },
    { label: 'Legends', icon: 'info', checked: ui.legends, keepOpen: true, onClick: () => { ui.legends = !ui.legends; app.refresh(); } },
  ], { width: 250 });
}

function aoMenu(anchor: HTMLElement) {
  const v = app.viewer;
  openMenu(anchor, [
    { head: 'Ambient occlusion' },
    { label: 'Off', checked: v.aoMode === 'off', onClick: () => app.setAO('off') },
    { label: 'SSAO · fast, approximate', checked: v.aoMode === 'ssao', onClick: () => app.setAO('ssao') },
    { label: 'RTAO · ray traced, refines when still', checked: v.aoMode === 'rt', onClick: () => app.setAO('rt') },
    { sep: true },
    { label: 'Strength and light settings…', icon: 'settings', onClick: () => app.showInspTab('light') },
  ], { width: 260 });
}

export function lightMenu(anchor: HTMLElement) {
  const v = app.viewer;
  const items: MenuItem[] = [{ head: 'Light' }];
  for (const h of HDRIS) items.push({ label: h.name, checked: v.envId === h.id, onClick: () => app.useHdriPreset(h.id) });
  if (ui.customEnv) items.push({ label: 'File: ' + ui.customEnv, checked: v.envId === 'custom' });
  items.push({ sep: true }, { label: 'Load HDRI (.hdr / .exr)…', icon: 'hdri', onClick: () => app.pickHdri() },
    { label: 'Light settings…', icon: 'settings', onClick: () => app.showInspTab('light') });
  openMenu(anchor, items, { width: 250 });
}

export function lightName() {
  const v = app.viewer;
  if (v.envId === 'custom') return ui.customEnv || 'HDRI file';
  return (HDRIS.find((h) => h.id === v.envId)?.name ?? 'Light').replace(/\s*\(.*\)$/, '');
}

/** Context control of the current texture mode. */
function contextControls(): HTMLElement[] {
  const v = app.viewer, m = v.texMode;
  if (m === TexMode.Material) return [dd(matViewName(), 'Material channel', (e) => matViewMenu(e.currentTarget as HTMLElement))];
  if (m === TexMode.Checker || m === TexMode.Udim) {
    return [lb('Scale'), dd(String(v.checkerScale), 'Checker scale', (e) => pickMenu(e.currentTarget as HTMLElement, 'Checker scale', CHECKER_SCALES, v.checkerScale, String, (x) => { v.setCheckerScale(x); app.refresh(); }), 'dd m')];
  }
  if (m === TexMode.Density) {
    return [
      lb('Res'), dd(String(v.texRes), 'Texture resolution', (e) => pickMenu(e.currentTarget as HTMLElement, 'Texture resolution', RESOLUTIONS, v.texRes, (x) => x + ' px', (x) => app.setTexRes(x)), 'dd m'),
      lb('Units'), dd(UNITS.find((u) => u[0] === v.units)?.[1] ?? '?', 'Scene units', (e) => pickMenu(e.currentTarget as HTMLElement, 'Scene units', UNITS.map((u) => u[0]), v.units, (x) => UNITS.find((u) => u[0] === x)![2], (x) => app.setUnits(x)), 'dd m'),
    ];
  }
  if (m === TexMode.User) {
    const t: any = v.userTex;
    const chip = btn('chip', ic('image') + `<span class="dl">${esc(t ? t.name : 'No texture')}</span>` + ic('chev', 'cv'), 'Custom texture', undefined, (e) =>
      openMenu(e.currentTarget as HTMLElement, [
        { label: 'Load texture…', icon: 'open', onClick: () => app.pickTexture() },
        { label: 'Remove texture', icon: 'x', disabled: !t, onClick: () => v.clearUserTexture() },
      ]));
    const s = el('div', 'seg s');
    CHANNELS.forEach((c, i) => {
      const b = btn(ui.channel === i ? 'on' : '', c, c === 'RGB' ? 'All channels' : c + ' channel', undefined, () => { ui.channel = i; v.setChannel(i); app.refresh(); });
      s.appendChild(b);
    });
    return [chip, s];
  }
  if (m === TexMode.Distortion) {
    return [lb('Red at'), dd(v.distMax + '×', 'Stretch shown red', (e) => pickMenu(e.currentTarget as HTMLElement, 'Red at stretch', DIST_MAX, v.distMax, (x) => x + '×', (x) => v.setDistMax(x)), 'dd m')];
  }
  return [];
}

function overlayCount() {
  const v = app.viewer, i = v.inspect;
  return [v.wireOnModel, i.seams, i.issues, i.normals || i.tangents, i.skeleton].filter(Boolean).length;
}

function build(stage: number) {
  const v = app.viewer, h = vh();
  h.innerHTML = '';
  aoLabel = aoPg = null;
  const doc = app.active();
  const imageOnly = doc?.kind === 'image';
  const hasModel = !!v.loaded;
  if (!hasModel && !imageOnly) return;
  const uv = v.view === 'uv';

  // 1. view
  h.appendChild(grp(segIcons([
    { icon: 'model', label: 'Model', key: 'M', on: !uv, showLabel: stage < 4, disabled: !hasModel, dim: hasModel ? undefined : 'no model in this tab', onClick: () => app.setView('model') },
    { icon: 'uv', label: 'UV', key: 'U', on: uv, showLabel: stage < 4, onClick: () => app.setView('uv') },
  ], 'seg')));

  if (imageOnly) {
    const s = el('div', 'seg');
    CHANNELS.forEach((c, i) => s.appendChild(btn(ui.channel === i ? 'on' : '', c, c === 'RGB' ? 'All channels' : c + ' channel', undefined, () => { ui.channel = i; v.setChannel(i); app.refresh(); })));
    h.appendChild(grp(s, el('span', 'gsep'), btn('b' + (v.nearest ? ' on' : ''), ic('pixel'), 'Pixelated', 'N', () => app.setNearest(!v.nearest))));
    h.appendChild(el('div', 'sp'));
    h.appendChild(grp(btn('b', ic('frame'), 'Fit', 'F', () => v.frame())));
    return;
  }

  // 2. display
  const display = uv
    ? [btn('b' + (v.uvFaces ? ' on' : ''), ic('shaded'), 'Faces in UV view', 'V', () => { v.setUVFaces(!v.uvFaces); app.refresh(); }),
       btn('b' + (v.wireInUV ? ' on' : ''), ic('o_wire'), 'Wireframe in UV view', undefined, () => { v.setWire(v.wireOnModel, !v.wireInUV); app.refresh(); })]
    : [segIcons([
        { icon: 'shaded', label: 'Shaded', on: !v.wireDisplay, showLabel: false, onClick: () => v.setWireDisplay(false) },
        { icon: 'wiredisp', label: 'See-through wireframe', key: 'Shift+Z', on: v.wireDisplay, showLabel: false, onClick: () => v.setWireDisplay(true) },
      ])];
  if (stage < 4) h.appendChild(grp(...display));

  // 3. texture modes + context
  const ctx = contextControls();
  const modes = stage < 3
    ? segIcons(MODES.map(([m, label, icon]) => ({ icon, label, key: String(m + 1), on: v.texMode === m, showLabel: v.texMode === m, onClick: () => app.setTexMode(m) })))
    : btn('dd', ic(MODES.find((x) => x[0] === v.texMode)![2]) + `<span class="dl">${esc(modeName(v.texMode))}</span><span class="muted m" style="font-size:11px">${v.texMode + 1}</span>` + ic('chev', 'cv'),
        'Texture on model', '1–8', (e) => {
          const items: MenuItem[] = [{ head: 'Texture on model' }, ...MODES.map(([m, label, icon]) => ({ label, icon, key: String(m + 1), checked: v.texMode === m, onClick: () => app.setTexMode(m) }))];
          if (stage >= 4) {
            items.push({ sep: true }, { head: 'Display' });
            if (uv) items.push({ label: 'Faces in UV view', key: 'V', checked: v.uvFaces, onClick: () => { v.setUVFaces(!v.uvFaces); app.refresh(); } },
              { label: 'Wireframe in UV view', checked: v.wireInUV, onClick: () => { v.setWire(v.wireOnModel, !v.wireInUV); app.refresh(); } });
            else items.push({ label: 'Shaded', checked: !v.wireDisplay, onClick: () => v.setWireDisplay(false) },
              { label: 'See-through wireframe', key: 'Shift+Z', checked: v.wireDisplay, onClick: () => v.setWireDisplay(true) });
            if (v.texMode === TexMode.Material) {
              items.push({ sep: true }, { head: 'Material channel' }, ...MATVIEWS.map(([id, name]) => ({ label: name, checked: v.matView === id, onClick: () => v.setMatView(id) })));
            }
          }
          openMenu(e.currentTarget as HTMLElement, items, { width: 220 });
        });
  const g3 = grp(modes);
  if (ctx.length && stage < 4) { g3.appendChild(el('span', 'gsep')); ctx.forEach((c) => g3.appendChild(c)); }
  h.appendChild(g3);

  // 4. overlays
  const ins = v.inspect;
  if (stage < 2) {
    h.appendChild(grp(
      btn('b' + (v.wireOnModel ? ' on' : ''), ic('o_wire'), 'Wireframe on model', 'W', () => { v.setWire(!v.wireOnModel, v.wireInUV); app.refresh(); }),
      btn('b' + (ins.seams ? ' on' : ''), ic('o_seams'), 'UV seams and open borders', undefined, () => app.setInspect('seams', !ins.seams)),
      btn('b' + (ins.issues ? ' on' : ''), ic('o_overlap'), 'Overlapping and flipped UVs', undefined, () => app.setInspect('issues', !ins.issues)),
      btn('b' + (ins.normals || ins.tangents ? ' on' : ''), ic('o_normals'), 'Normals and tangents', undefined, () => {
        const on = !(ins.normals || ins.tangents);
        app.setInspect('normals', on);
        app.setInspect('tangents', on);
      }),
      btn('b' + (ins.skeleton ? ' on' : ''), ic('armature'), 'Skeleton', undefined, () => app.setInspect('skeleton', !ins.skeleton)),
      (() => { const b = btn('b', ic('chev', 'cv'), 'All overlays', undefined, (e) => overlaysMenu(e.currentTarget as HTMLElement)); b.style.minWidth = '16px'; b.style.padding = '0 2px'; return b; })(),
    ));
  } else {
    const n = overlayCount();
    h.appendChild(grp(btn('b tx' + (n ? ' on' : ''), ic('overlays') + (stage < 4 ? `<span>Overlays${n ? ' ' + n : ''}</span>` : n ? `<span>${n}</span>` : '') + ic('chev', 'cv'), 'Overlays', undefined, (e) => overlaysMenu(e.currentTarget as HTMLElement))));
  }

  h.appendChild(el('div', 'sp'));

  // 5./6. right side
  if (uv) {
    if (v.uvChannels.length > 1 || stage < 3) {
      const i = Math.max(0, v.uvChannels.indexOf(v.uvChannel));
      h.appendChild(grp(dd(`UV ${i} · ${v.uvChannel}`, 'UV set', (e) => uvSetMenu(e.currentTarget as HTMLElement), 'dd flat')));
    }
    h.appendChild(grp(btn('b', ic('frame'), 'Frame UVs', 'F', () => v.frame())));
  } else {
    const aoB = btn('b tx aod', ic('ao') + (stage < 1 ? '<span class="al"></span>' : '') + ic('chev', 'cv'), 'Ambient occlusion', 'O', (e) => aoMenu(e.currentTarget as HTMLElement));
    aoB.appendChild(el('span', 'pg'));
    aoLabel = aoB.querySelector('.al');
    aoPg = aoB.querySelector('.pg');
    aoIcon = stage >= 1;
    h.appendChild(grp(aoB));
    updateAO();
    const li = btn('b tx', ic('sun') + (stage < 1 ? `<span class="dl"></span>` : '') + ic('chev', 'cv'), 'Lighting and environment', undefined, (e) => lightMenu(e.currentTarget as HTMLElement));
    const dl = li.querySelector('.dl');
    if (dl) dl.textContent = lightName();
    h.appendChild(grp(li));
  }
}

export function uvSetMenu(anchor: HTMLElement) {
  const v = app.viewer;
  const list = v.uvChannels.length ? v.uvChannels : ['uv'];
  openMenu(anchor, [{ head: 'UV set' }, ...list.map((n, i) => ({ label: `UV ${i} · ${n}`, checked: v.uvChannel === n, onClick: () => { v.setUVChannel(n); app.refresh(); } }))]);
}

/** AO label and RTAO progress line, updated every frame. */
export function updateAO() {
  if (!aoPg) return;
  const v = app.viewer;
  const p = v.aoProgress;
  let label = v.aoMode === 'off' ? 'AO off' : v.aoMode === 'ssao' ? 'SSAO' : v.aoFailed ? 'RTAO n/a' : p < 0 ? 'RTAO' : `RTAO ${Math.round(p * 100)}%`;
  if (v.aoMode !== 'off' && !v.aoApplies) label += ' · paused';
  if (aoLabel && aoLabel.textContent !== label) aoLabel.textContent = label;
  const b = aoPg.parentElement as HTMLElement;
  b.classList.toggle('on', v.aoMode !== 'off');
  const tipText = v.aoMode === 'rt' && v.aoFailed ? 'Ray-traced AO is not supported on this GPU' : !v.aoApplies && v.aoMode !== 'off' ? 'AO is drawn in the shaded model view only' : '';
  if (aoIcon) b.dataset.tip = 'Ambient occlusion: ' + label; else b.dataset.tip = 'Ambient occlusion';
  if (tipText) b.dataset.d = tipText; else delete b.dataset.d;
  const w = v.aoMode === 'rt' && p >= 0 && p < 1 ? (p * 100).toFixed(1) + '%' : '0';
  if (aoPg.style.width !== w) aoPg.style.width = w;
}

/** Renders the richest stage that fits. */
export function renderHeader() {
  const h = vh();
  for (let s = 0; s <= 4; s++) {
    build(s);
    h.dataset.stage = String(s);
    if (h.scrollWidth <= h.clientWidth + 1) break;
  }
}

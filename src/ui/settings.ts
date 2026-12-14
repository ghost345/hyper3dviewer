/**
 * Settings window: defaults that persist between sessions (localStorage "h3.prefs").
 * The inspector shows and changes the current file; this window changes what new files
 * and new sessions start with. A change here also applies to the current view at once.
 */
import { HDRIS } from '../viewer';
import { $, ic, esc, el, openMenu, option, seg, slider, tipAttr } from './dom';
import { app, ui } from './state';
import { platform, type AssocStatus } from '../platform';
import { MODEL_EXTS } from '../loaders';

export const UNIT_CHOICES: [number, string][] = [[1, 'meters'], [0.01, 'centimeters'], [0.001, 'millimeters'], [0.0254, 'inches']];
/** File groups whose units the file itself does not state. glTF is meters by spec; USD states its own. */
const UNIT_GROUPS: [string, string, string[]][] = [
  ['fbx', 'FBX', ['fbx']],
  ['obj', 'OBJ', ['obj']],
  ['mesh', 'STL / PLY / OFF', ['stl', 'ply', 'off']],
  ['cad', 'STEP / IGES / BREP', ['stp', 'step', 'igs', 'iges', 'brep']],
  ['other', 'Other formats', []],
];

const DEFAULTS = {
  // viewport
  bg: 'dark',
  grid: true,
  gizmo: true,
  legends: true,
  fps: false,
  helperScale: 1,
  // textures
  nearest: false,
  flipY: false,
  texRes: 0, // auto
  checkerScale: 8,
  distMax: 3,
  // units
  units: { fbx: 0.01, obj: 1, mesh: 1, cad: 0.001, other: 1 } as Record<string, number>,
  dispUnits: 1,
  v: 2,
  // light and AO
  env: 'soft',
  exposure: 0,
  neutral: true,
  aoMode: 'off' as 'off' | 'ssao' | 'rt',
  aoStrength: 1,
  // interface
  orbitSpeed: 1,
  panSpeed: 1,
  zoomSpeed: 1,
  zoomToCursor: true,
};
export type Prefs = typeof DEFAULTS;

function load(): Prefs {
  try {
    const s = JSON.parse(localStorage.getItem('h3.prefs') ?? '{}');
    // v2: density resolution became Auto by default (older saves always held 2048)
    if (!s.v) { delete s.texRes; s.v = 2; }
    return { ...DEFAULTS, ...s, units: { ...DEFAULTS.units, ...(s.units ?? {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}
export const prefs: Prefs = load();
const save = () => localStorage.setItem('h3.prefs', JSON.stringify(prefs));

/** Scene units for a newly opened file: the file's own statement wins, then these defaults. */
export function unitsFor(name: string, hint?: number): number {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (['gltf', 'glb', 'vrm', 'usd', 'usda', 'usdc', 'usdz'].includes(ext)) return hint ?? 1;
  if ((ext === 'dwg' || ext === 'dxf') && hint) return hint; // $INSUNITS
  const g = UNIT_GROUPS.find((x) => x[2].includes(ext));
  return prefs.units[g ? g[0] : 'other'] ?? hint ?? 1;
}

/** Apply everything at startup. */
export function applyPrefs() {
  const v = app.viewer;
  ui.bg = prefs.bg; v.setBackground(prefs.bg);
  ui.grid = prefs.grid; v.setShowGrid(prefs.grid);
  ui.gizmo = prefs.gizmo;
  ui.legends = prefs.legends;
  v.setHelperScale(prefs.helperScale);
  v.setNearest(prefs.nearest);
  v.setNormalFlipY(prefs.flipY);
  v.texRes = prefs.texRes;
  v.setCheckerScale(prefs.checkerScale);
  v.setDistMax(prefs.distMax);
  ui.exposure = prefs.exposure; v.setExposure(prefs.exposure);
  if (v.neutralEnv !== prefs.neutral) v.neutralEnv = prefs.neutral;
  if (HDRIS.some((h) => h.id === prefs.env) && v.envId !== prefs.env) v.setEnvironment(prefs.env);
  v.setAOStrength(prefs.aoStrength);
  if (prefs.aoMode !== 'off') v.setAO(prefs.aoMode);
  applyNav();
}
function applyNav() {
  const c = app.viewer.controls;
  c.rotateSpeed = prefs.orbitSpeed;
  c.panSpeed = prefs.panSpeed;
  c.zoomSpeed = prefs.zoomSpeed;
  c.zoomToCursor = prefs.zoomToCursor;
}

// ------------------------------------------------------------------ window
type Section = 'viewport' | 'textures' | 'units' | 'light' | 'files' | 'interface';
const SECTIONS: [Section, string, string][] = [
  ['viewport', 'Viewport', 'o_grid'], ['textures', 'Textures', 'image'], ['units', 'Units', 'o_measure'],
  ['light', 'Light & AO', 'hdri'], ['files', 'Files', 'file3d'], ['interface', 'Interface', 'settings'],
];
let current: Section = 'viewport';
export let uiScale: { get: () => number; set: ((k: number) => void) | null } = { get: () => 1, set: null };
let showKeys = () => {};
export function initSettings(opts: { getZoom: () => number; setZoom: ((k: number) => void) | null; showKeys: () => void }) {
  uiScale = { get: opts.getZoom, set: opts.setZoom };
  showKeys = opts.showKeys;
}

export function settingsOpen() { return !!document.getElementById('settings'); }
export function closeSettings() { document.getElementById('settings')?.remove(); }
export function toggleSettings(section?: Section) {
  if (settingsOpen() && !section) { closeSettings(); return; }
  if (section) current = section;
  render();
}

function render() {
  let c = document.getElementById('settings');
  const keep = c?.dataset.sec === current ? (c.querySelector('.sb') as HTMLElement | null)?.scrollTop ?? 0 : 0;
  if (!c) {
    c = el('section', 'card center-card settings');
    c.id = 'settings';
    c.setAttribute('role', 'dialog');
    c.setAttribute('aria-label', 'Settings');
    $('vp').appendChild(c);
  }
  c.innerHTML = `<h3>${ic('settings')}Settings<span class="muted sub">defaults for new files and sessions</span>` +
    `<button class="b" data-x ${tipAttr('Close', 'Esc')}>${ic('x')}</button></h3><div class="sw"><nav></nav><div class="sb"></div></div>` +
    `<footer><button class="btn" data-reset>Reset all to defaults</button></footer>`;
  (c.querySelector('[data-x]') as HTMLElement).onclick = closeSettings;
  (c.querySelector('[data-reset]') as HTMLElement).onclick = () => {
    Object.assign(prefs, structuredClone(DEFAULTS));
    save();
    applyPrefs();
    app.refresh();
    render();
  };
  const nav = c.querySelector('nav')!;
  for (const [id, label, icon] of SECTIONS) {
    const b = el('button', 'itab' + (id === current ? ' on' : ''), ic(icon) + `<span>${esc(label)}</span>`);
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => { current = id; render(); };
    nav.appendChild(b);
  }
  const body = c.querySelector('.sb') as HTMLElement;
  BODY[current](body);
  c.dataset.sec = current;
  body.scrollTop = keep;
}

/** Change a default, persist it, and apply it now. */
function set<K extends keyof Prefs>(k: K, val: Prefs[K], apply?: () => void, rerender = false) {
  prefs[k] = val;
  save();
  apply?.();
  app.refresh();
  if (rerender) render();
}
function ddRow(label: string, value: string, items: [string, () => void, boolean][], hint = '') {
  const f = el('div', 'fr');
  f.appendChild(el('span', 'lab', esc(label)));
  const b = el('button', 'dd wide', `<span class="dl">${esc(value)}</span>` + ic('chev', 'cv'));
  b.onclick = () => openMenu(b, items.map(([l, on, checked]) => ({ label: l, checked, onClick: on })));
  f.appendChild(b);
  if (hint) f.title = hint;
  return f;
}
function segRow(label: string, items: [string, string][], val: string, onPick: (x: string) => void) {
  const f = el('div', 'fr', `<span class="lab">${esc(label)}</span>`);
  const s = seg(items.map(([value, l]) => ({ label: l, value, on: value === val })), onPick);
  s.style.flex = '1';
  f.appendChild(s);
  return f;
}
const note = (t: string) => el('div', 'hint', esc(t));
const head = (t: string) => el('div', 'sh', `<span>${esc(t)}</span>`);

const BODY: Record<Section, (b: HTMLElement) => void> = {
  viewport(b) {
    const v = app.viewer;
    b.append(
      segRow('Background', [['blur', 'Blur'], ['hdri', 'HDRI'], ['dark', 'Dark'], ['grey', 'Grey']], prefs.bg, (x) => set('bg', x, () => { ui.bg = x; v.setBackground(x); }, true)),
      option('Floor grid', prefs.grid, (x) => set('grid', x, () => app.setGrid(x))),
      option('Navigation gizmo', prefs.gizmo, (x) => set('gizmo', x, () => app.setGizmo(x))),
      option('Legends', prefs.legends, (x) => set('legends', x, () => { ui.legends = x; })),
      option('FPS indicator', prefs.fps, (x) => set('fps', x)),
      note('Frames drawn per second and CPU time per frame. The viewport draws only while something changes, so a still view shows idle.'),
      head('Normals and tangents overlay'),
      slider({ label: 'Length', min: 0.1, max: 5, step: 0.1, value: prefs.helperScale, fmtv: (x) => x.toFixed(1) + '×', onInput: (x) => set('helperScale', x, () => v.setHelperScale(x)) }),
    );
  },
  textures(b) {
    const v = app.viewer;
    b.append(
      segRow('Filtering', [['smooth', 'Smooth'], ['nearest', 'Pixelated']], prefs.nearest ? 'nearest' : 'smooth', (x) => set('nearest', x === 'nearest', () => v.setNearest(x === 'nearest'), true)),
      segRow('Normal maps', [['gl', 'OpenGL (Y+)'], ['dx', 'DirectX (Y−)']], prefs.flipY ? 'dx' : 'gl', (x) => set('flipY', x === 'dx', () => v.setNormalFlipY(x === 'dx'), true)),
      note('Most files do not say which convention their normal maps use. Pick the one your pipeline uses; Flip normal Y in the Material tab still overrides it per file.'),
      head('UV diagnostics'),
      ddRow('Density resolution', prefs.texRes ? prefs.texRes + ' px' : 'Auto', [0, 512, 1024, 2048, 4096, 8192].map((r) => [r ? r + ' px' : 'Auto (from the model\'s textures)', () => set('texRes', r, () => { v.texRes = r; }, true), r === prefs.texRes])),
      ddRow('Checker scale', String(prefs.checkerScale), [4, 8, 16, 32, 64, 128].map((r) => [String(r), () => set('checkerScale', r, () => v.setCheckerScale(r), true), r === prefs.checkerScale])),
      ddRow('Distortion red at', prefs.distMax + '×', [1.5, 2, 3, 4].map((r) => [r + '×', () => set('distMax', r, () => v.setDistMax(r), true), r === prefs.distMax])),
    );
  },
  units(b) {
    const v = app.viewer;
    b.append(ddRow('Show lengths in', UNIT_CHOICES.find((u) => u[0] === prefs.dispUnits)?.[1] ?? '?', UNIT_CHOICES.map(([k, n]) => [n, () => set('dispUnits', k, () => { v.dispUnits = k; }, true), k === prefs.dispUnits])));
    b.append(note('Texel density, bounds and measurements are shown in this unit. The model keeps its real size.'));
    b.append(head('File units'));
    b.append(note('How the numbers in a file are read when it does not state its units. glTF is always meters; USD files carry their own scale.'));
    for (const [id, label] of UNIT_GROUPS) {
      const cur = prefs.units[id];
      b.append(ddRow(label, UNIT_CHOICES.find((u) => u[0] === cur)?.[1] ?? '?', UNIT_CHOICES.map(([k, n]) => [n, () => set('units', { ...prefs.units, [id]: k }, undefined, true), k === cur])));
    }
    b.append(note('The unit menus in the UV tab change the open file only.'));
  },
  light(b) {
    const v = app.viewer;
    b.append(
      ddRow('Environment', HDRIS.find((h) => h.id === prefs.env)?.name ?? prefs.env, HDRIS.map((h) => [h.name, () => set('env', h.id, () => { v.setEnvironment(h.id); }, true), h.id === prefs.env])),
      slider({ label: 'Exposure', min: -3, max: 3, step: 0.05, value: prefs.exposure, fmtv: (x) => (x >= 0 ? '+' : '') + x.toFixed(1) + ' EV', onInput: (x) => set('exposure', x, () => { ui.exposure = x; v.setExposure(x); }) }),
      option('Neutral white balance', prefs.neutral, (x) => set('neutral', x, () => { v.setNeutralEnv(x).then(() => app.refresh()); })),
      head('Ambient occlusion'),
      segRow('Mode', [['off', 'Off'], ['ssao', 'SSAO'], ['rt', 'RTAO']], prefs.aoMode, (x) => set('aoMode', x as Prefs['aoMode'], () => app.setAO(x as Prefs['aoMode']), true)),
      slider({ label: 'Strength', min: 0.25, max: 3, step: 0.05, value: prefs.aoStrength, fmtv: (x) => x.toFixed(2), onInput: (x) => set('aoStrength', x, () => v.setAOStrength(x)) }),
    );
  },
  files(b) { renderFiles(b); },
  interface(b) {
    const z = uiScale.get(), setZ = uiScale.set;
    if (setZ) b.append(ddRow('UI scale', Math.round(z * 100) + ' %', [0.8, 0.9, 1, 1.1, 1.2, 1.5, 1.8, 2].map((k) => [Math.round(k * 100) + ' %', () => { setZ(k); render(); }, Math.abs(k - z) < 0.01])),
      note('Also Ctrl+= / Ctrl+− / Ctrl+0.'));
    b.append(
      head('Navigation'),
      slider({ label: 'Orbit speed', min: 0.25, max: 3, step: 0.05, value: prefs.orbitSpeed, fmtv: (x) => x.toFixed(2) + '×', onInput: (x) => set('orbitSpeed', x, applyNav) }),
      slider({ label: 'Pan speed', min: 0.25, max: 3, step: 0.05, value: prefs.panSpeed, fmtv: (x) => x.toFixed(2) + '×', onInput: (x) => set('panSpeed', x, applyNav) }),
      slider({ label: 'Zoom speed', min: 0.25, max: 3, step: 0.05, value: prefs.zoomSpeed, fmtv: (x) => x.toFixed(2) + '×', onInput: (x) => set('zoomSpeed', x, applyNav) }),
      option('Zoom to cursor', prefs.zoomToCursor, (x) => set('zoomToCursor', x, applyNav)),
    );
    const kb = el('button', 'btn', ic('help') + '<span>Keyboard shortcuts…</span>');
    kb.onclick = () => { closeSettings(); showKeys(); };
    const f = el('div', 'fr');
    f.appendChild(kb);
    b.append(head('Keyboard'), f);
  },
};

// ------------------------------------------------------------------ files (Windows associations)
/** Types people open to look at; the rest belong to other tools and stay under "Open with". */
const RECOMMENDED = ['gltf', 'glb', 'fbx', 'obj', 'usd', 'usda', 'usdc', 'usdz', 'dae', '3ds', 'stl', 'ply', '3mf', 'splat', 'spz', 'ksplat', 'sog'];
const GROUPS: [string, string][] = [['model', 'Models'], ['cad', 'CAD · no UVs'], ['points', 'Point clouds and splats'], ['assimp', 'Other formats (partial)']];
const ASSOC_EXTS = MODEL_EXTS.filter((e) => !['brp', 'ac3d'].includes(e));
let fstat: AssocStatus | null = null;
let fsel: Set<string> | null = null;
let fthumbs = true;
let fmsg = '';
let fbusy = false;

async function loadFiles() {
  if (!platform.assoc) return;
  fstat = await platform.assoc.status(ASSOC_EXTS);
  const ours = fstat.exts.filter((x) => x.ours).map((x) => x.ext);
  fsel = new Set(ours.length ? ours : RECOMMENDED);
  fthumbs = fstat.thumbs || !ours.length;
  if (current === 'files' && settingsOpen()) render();
}

function renderFiles(b: HTMLElement) {
  if (!platform.assoc) {
    b.append(note('Choosing the default app for 3D files and previews in Explorer works in the Windows app.'));
    return;
  }
  if (!fstat || !fsel) {
    b.append(note('Reading what Windows opens each format with…'));
    loadFiles();
    return;
  }
  const sel = fsel, st = fstat;
  const top = el('div', 'fr');
  top.append(el('span', 'lab', 'Open with this app'));
  const pick = (label: string, set: () => void) => { const x = el('button', 'btn', esc(label)); x.onclick = () => { set(); render(); }; return x; };
  top.append(
    pick('Recommended', () => { sel.clear(); RECOMMENDED.forEach((e) => sel.add(e)); }),
    pick('All', () => ASSOC_EXTS.forEach((e) => sel.add(e))),
    pick('None', () => sel.clear()),
  );
  top.style.gap = '4px';
  b.append(top, note('Checked types open in Hyper3DViewer on double click and get its file icons. All supported types are listed under "Open with" either way.'));
  b.append(head('Explorer'));
  const th = option('Show 3D previews on file icons', fthumbs, (x) => { fthumbs = x; render(); });
  if (!st.thumbs_available) th.setAttribute('disabled', '');
  b.append(th, note(st.thumbs_available
    ? `Explorer draws the model itself on the icon for ${st.thumb_exts.map((e) => '.' + e).join(' ')}. Other types show the format icon.`
    : 'This build has no preview module.'));
  const row = el('div', 'fr');
  row.style.gap = '6px';
  const apply = el('button', 'btn pr', fbusy ? 'Applying…' : 'Apply') as HTMLButtonElement;
  apply.disabled = fbusy;
  apply.onclick = async () => {
    fbusy = true; fmsg = ''; render();
    try {
      const left = await platform.assoc!.apply(ASSOC_EXTS, [...sel], fthumbs);
      fmsg = left.length
        ? `Windows keeps another app for ${left.map((e) => '.' + e).join(' ')}. Open Default apps to switch those.`
        : 'Done. Explorer may take a moment to refresh icons and previews.';
    } catch (e: any) {
      fmsg = 'Could not change associations: ' + (e?.message ?? e);
    }
    fbusy = false;
    await loadFiles();
    render();
  };
  const da = el('button', 'btn', 'Windows Default apps…');
  da.onclick = () => platform.assoc!.openDefaultApps();
  row.append(apply, da);
  b.append(row);
  if (fmsg) b.append(note(fmsg));
  for (const [g, title] of GROUPS) {
    const list = st.exts.filter((x) => x.group === g);
    if (!list.length) continue;
    b.append(head(title));
    const grid = el('div', 'extgrid');
    for (const x of list) {
      const on = sel.has(x.ext);
      const c = el('button', 'opt ext', `<span class="cb${on ? ' on' : ''}">${on ? ic('check') : ''}</span><span>.${esc(x.ext)}</span>` + (x.ours ? '<span class="dot" title="Opens in Hyper3DViewer now"></span>' : ''));
      c.setAttribute('role', 'checkbox');
      c.setAttribute('aria-checked', String(on));
      c.title = x.ours ? 'Opens in Hyper3DViewer now' : x.current ? `Now opens with ${x.current}` : 'No default app yet';
      c.onmousedown = (e) => e.preventDefault();
      c.onclick = () => { if (on) sel.delete(x.ext); else sel.add(x.ext); render(); };
      grid.append(c);
    }
    b.append(grid);
  }
}

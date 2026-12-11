/**
 * Settings window: defaults that persist between sessions (localStorage "h3.prefs").
 * The inspector shows and changes the current file; this window changes what new files
 * and new sessions start with. A change here also applies to the current view at once.
 */
import { HDRIS } from '../viewer';
import { $, ic, esc, el, openMenu, option, seg, slider, tipAttr } from './dom';
import { app, ui } from './state';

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
  texRes: 2048,
  checkerScale: 8,
  distMax: 3,
  // units
  units: { fbx: 0.01, obj: 1, mesh: 1, cad: 0.001, other: 1 } as Record<string, number>,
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
type Section = 'viewport' | 'textures' | 'units' | 'light' | 'interface';
const SECTIONS: [Section, string, string][] = [
  ['viewport', 'Viewport', 'o_grid'], ['textures', 'Textures', 'image'], ['units', 'Units', 'o_measure'],
  ['light', 'Light & AO', 'hdri'], ['interface', 'Interface', 'settings'],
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
      ddRow('Density resolution', prefs.texRes + ' px', [512, 1024, 2048, 4096, 8192].map((r) => [r + ' px', () => set('texRes', r, () => { v.texRes = r; }, true), r === prefs.texRes])),
      ddRow('Checker scale', String(prefs.checkerScale), [1, 2, 4, 8, 16, 32, 64].map((r) => [String(r), () => set('checkerScale', r, () => v.setCheckerScale(r), true), r === prefs.checkerScale])),
      ddRow('Distortion red at', prefs.distMax + '×', [1.5, 2, 3, 4].map((r) => [r + '×', () => set('distMax', r, () => v.setDistMax(r), true), r === prefs.distMax])),
    );
  },
  units(b) {
    b.append(note('Used when a file does not state its units. glTF is always meters; USD files carry their own scale.'));
    for (const [id, label] of UNIT_GROUPS) {
      const cur = prefs.units[id];
      b.append(ddRow(label, UNIT_CHOICES.find((u) => u[0] === cur)?.[1] ?? '?', UNIT_CHOICES.map(([k, n]) => [n, () => set('units', { ...prefs.units, [id]: k }, undefined, true), k === cur])));
    }
    b.append(note('The Units menu in the UV tab changes the open file only.'));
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

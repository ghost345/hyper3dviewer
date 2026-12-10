import * as THREE from 'three';
import { Viewer, HDRIS, type ViewMode, type MapSlot } from './viewer';
import { loadModel, loadTexture, MODEL_EXTS, IMAGE_EXTS, extOf, type Source } from './loaders';
import { TexMode } from './shaderPatch';
import { platform } from './platform';
import { SceneTree } from './tree';
import { type Doc, type DocState, loadState, saveState, recent, pushRecent, clearRecent } from './docs';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const viewer = new Viewer($('view') as HTMLCanvasElement);
(window as any).viewer = viewer; // handy for debugging
(window as any).h3open = (url: string) => openSource({ name: url.split("/").pop()!, url });

// ------------------------------------------------------------------ helpers
let toastTimer = 0;
function toast(msg: string, ok = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = ok ? 'ok' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), ok ? 1800 : 6000);
}
function busy(text: string | null) {
  $('busy').hidden = text === null;
  if (text) $('busy-text').textContent = text;
}
const fmt = (v: number, d = 2) => (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toPrecision(Math.max(d, 3)).replace(/\.?0+$/, ''));
const fmtInt = (n: number) => n.toLocaleString('en-US');

// ------------------------------------------------------------------ tabs (open documents)
let currentPath: string | null = null;
const docs: Doc[] = [];
let active: Doc | null = null;
let docSeq = 0;
const MAX_TABS = 8;
const tree = new SceneTree($('tree-list'), $('tree-details'), viewer);

function captureState(): DocState {
  return {
    cam: viewer.getCameraState(),
    view: viewer.view,
    texMode: viewer.texMode,
    matView: +matView.value,
    uvChannel: viewer.uvChannel,
    units: viewer.units,
  };
}

function saveActive() {
  if (!active) return;
  active.state = captureState();
  saveState(active.key, active.state);
}

function activate(doc: Doc, first = false) {
  if (active === doc && !first) return;
  saveActive();
  active = doc;
  const st = doc.state;
  viewer.units = st?.units ?? doc.loaded.unitHint ?? 1;
  units.value = String(viewer.units);
  const view = viewer.view;
  viewer.setModel(doc.loaded);
  viewer.setView('model', true);
  if (st?.uvChannel && viewer.uvChannels.includes(st.uvChannel)) viewer.setUVChannel(st.uvChannel);
  if (st?.cam) viewer.setCameraState(st.cam);
  if (st?.texMode !== undefined && (st.texMode !== TexMode.User || viewer.userTex)) setTexMode(st.texMode);
  if (st?.matView !== undefined) { matView.value = String(st.matView); viewer.setMatView(st.matView); }
  viewer.setView(st?.view ?? view, true);
  currentPath = doc.path;
  document.title = doc.name + ' — Hyper3DViewer';
  tree.build(doc.loaded.root);
  renderTabs();
}

function closeDoc(doc: Doc, activateNext = true) {
  const i = docs.indexOf(doc);
  if (i < 0) return;
  if (doc === active) { saveActive(); active = null; }
  docs.splice(i, 1);
  viewer.disposeModel(doc.loaded);
  if (doc.src.files && !docs.some((d) => d.src.files === doc.src.files)) doc.src.files.forEach((u) => URL.revokeObjectURL(u));
  if (activateNext && !active) {
    const next = docs[Math.min(i, docs.length - 1)];
    if (next) activate(next);
    else { tree.build(null); currentPath = null; document.title = 'Hyper3DViewer'; viewer.onChange(); }
  }
  renderTabs();
}

function renderTabs() {
  const el = $('tabs');
  el.innerHTML = '';
  if (!docs.length) {
    el.innerHTML = '<span id="file-name">Drop a model or texture here</span>';
    return;
  }
  for (const d of docs) {
    const t = document.createElement('div');
    t.className = 'tab' + (d === active ? ' on' : '');
    t.title = d.path ?? d.name;
    t.innerHTML = '<span></span><button class="x" title="Close (Ctrl+W)">×</button>';
    (t.firstChild as HTMLElement).textContent = d.name;
    t.onclick = (e) => {
      if ((e.target as HTMLElement).classList.contains('x')) closeDoc(d);
      else activate(d);
    };
    t.onauxclick = (e) => { if (e.button === 1) closeDoc(d); };
    el.appendChild(t);
  }
  el.querySelector('.tab.on')?.scrollIntoView({ inline: 'nearest' });
}

function cycleTab(dir: 1 | -1) {
  if (docs.length < 2 || !active) return;
  const i = docs.indexOf(active);
  activate(docs[(i + dir + docs.length) % docs.length]);
}

// remember camera when the user stops moving it, and on exit
viewer.controls.addEventListener('end', () => saveActive());
window.addEventListener('beforeunload', () => saveActive());

// recent files menu
const recentMenu = $('recent-menu');
function renderRecent() {
  const list = recent();
  recentMenu.innerHTML = '';
  if (!list.length) { recentMenu.innerHTML = '<div class="it dis">Nothing yet</div>'; return; }
  for (const r of list) {
    const it = document.createElement('div');
    const canOpen = !!r.path && platform.isDesktop;
    it.className = 'it' + (canOpen ? '' : ' dis');
    it.title = r.path ?? 'Drop the file again in the browser version';
    it.textContent = r.name;
    const small = document.createElement('small');
    small.textContent = r.path ? r.path.replace(/[\\/][^\\/]*$/, '') : '';
    it.appendChild(small);
    if (canOpen) it.onclick = () => { recentMenu.hidden = true; openPath(r.path!); };
    recentMenu.appendChild(it);
  }
  const hr = document.createElement('hr');
  recentMenu.appendChild(hr);
  const clr = document.createElement('div');
  clr.className = 'it';
  clr.textContent = 'Clear list';
  clr.onclick = () => { clearRecent(); renderRecent(); };
  recentMenu.appendChild(clr);
}
$('btn-recent').onclick = (e) => { e.stopPropagation(); renderRecent(); recentMenu.hidden = !recentMenu.hidden; };
window.addEventListener('click', (e) => { if (!recentMenu.contains(e.target as Node)) recentMenu.hidden = true; });

// ------------------------------------------------------------------ opening files

export async function openSource(src: Source, path: string | null = null) {
  const ext = extOf(src.name);
  try {
    if (IMAGE_EXTS.includes(ext)) {
      busy('Texture…');
      const t = await loadTexture(src, viewer.renderer);
      viewer.setUserTexture(t);
      if (viewer.texMode === TexMode.Material || !viewer.loaded) setTexMode(TexMode.User);
      if (!viewer.loaded) viewer.setView('uv', viewer.view === 'uv');
    } else {
      const key = path ?? src.name;
      const open = docs.find((d) => d.key === key);
      if (open && path) { activate(open); return; }
      busy('Loading ' + src.name + '…');
      const t0 = performance.now();
      const l = await loadModel(src, viewer.renderer);
      const doc: Doc = { id: ++docSeq, name: src.name, key, path, src, loaded: l, state: loadState(key) };
      if (open) closeDoc(open, false); // same file name dropped again in the browser: replace
      docs.push(doc);
      while (docs.length > MAX_TABS) closeDoc(docs.find((d) => d !== doc)!, false);
      activate(doc, true);
      pushRecent(src.name, path);
      l.settled.then(() => { if (active === doc) viewer.onChange(); });
      setTimeout(() => { if (active === doc) { renderInfo(); } }, 2500);
      toast(`${src.name}: ${((performance.now() - t0) / 1000).toFixed(2)} s`, true);
    }
  } catch (e: any) {
    console.error(e);
    toast(`Cannot open ${src.name}: ${e?.message ?? e}`);
  } finally {
    busy(null);
  }
}

function openFileList(files: File[], pos?: { x: number; y: number }) {
  if (!files.length) return;
  const map = new Map<string, string>();
  for (const f of files) map.set(f.name.toLowerCase(), URL.createObjectURL(f));
  const model = files.find((f) => MODEL_EXTS.includes(extOf(f.name)) && !['mtl', 'bin'].includes(extOf(f.name)));
  const image = files.find((f) => IMAGE_EXTS.includes(extOf(f.name)));
  const main = model ?? image;
  if (!main) return toast('Unsupported format: ' + files[0].name);
  // An HDR/EXR dropped into the viewport becomes the environment
  if (!model && image && pos && ['hdr', 'exr'].includes(extOf(image.name))) {
    useHdri(image.name, map.get(image.name.toLowerCase())!);
    return;
  }
  // An image dropped onto an open model: ask which material slot it goes to
  if (!model && image && viewer.loaded && pos) {
    askSlot({ name: image.name, url: map.get(image.name.toLowerCase())!, files: map }, pos);
    return;
  }
  openSource({ name: main.name, url: map.get(main.name.toLowerCase())!, files: map });
  // A model + texture dropped together: also apply the texture
  if (model && image && files.length === 2) {
    openSource({ name: image.name, url: map.get(image.name.toLowerCase())!, files: map });
  }
}

async function openPath(path: string) {
  const name = path.split(/[\\/]/).pop()!;
  await openSource({ name, url: platform.fileUrl(path) }, IMAGE_EXTS.includes(extOf(name)) ? currentPath : path);
}

async function step(dir: 1 | -1) {
  if (!currentPath || !platform.listSiblings) return;
  const list = await platform.listSiblings(currentPath, MODEL_EXTS);
  if (list.length < 2) return;
  const i = list.indexOf(currentPath);
  openPath(list[(i + dir + list.length) % list.length]);
}

$('btn-open').onclick = async () => {
  if (platform.pickFiles) {
    const p = await platform.pickFiles([...MODEL_EXTS, ...IMAGE_EXTS]);
    if (p) openPath(p);
  } else $('file-input').click();
};
$('file-input').onchange = (e) => openFileList([...((e.target as HTMLInputElement).files ?? [])]);
$('btn-tex').onclick = async () => {
  if (platform.pickFiles) {
    const p = await platform.pickFiles(IMAGE_EXTS);
    if (p) openPath(p);
  } else $('tex-input').click();
};
$('tex-input').onchange = (e) => openFileList([...((e.target as HTMLInputElement).files ?? [])]);

// browser drag & drop (Tauri delivers native paths through platform.onDrop)
const drop = $('drop');
window.addEventListener('dragover', (e) => { e.preventDefault(); drop.hidden = false; });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.hidden = true; });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.hidden = true;
  if (e.dataTransfer?.files.length) openFileList([...e.dataTransfer.files], { x: e.clientX, y: e.clientY });
});
platform.onDrop?.((paths, hovering, pos) => {
  drop.hidden = !hovering;
  if (hovering || !paths.length) return;
  const model = paths.find((p) => MODEL_EXTS.includes(extOf(p)));
  const images = paths.filter((p) => IMAGE_EXTS.includes(extOf(p)));
  if (model) openPath(model);
  else if (images.length && ['hdr', 'exr'].includes(extOf(images[0]))) {
    useHdri(images[0].split(/[\\/]/).pop()!, platform.fileUrl(images[0]));
    return;
  } else if (images.length && viewer.loaded && pos) {
    const name = images[0].split(/[\\/]/).pop()!;
    askSlot({ name, url: platform.fileUrl(images[0]) }, pos);
    return;
  }
  if (images.length && (!model || paths.length === 2)) openPath(images[0]);
});

// ------------------------------------------------------------------ drop texture into a material slot
const SLOTS: [MapSlot | 'preview', string][] = [
  ['map', 'Base color'], ['normalMap', 'Normal'], ['roughnessMap', 'Roughness'], ['metalnessMap', 'Metallic'],
  ['aoMap', 'Ambient occlusion'], ['emissiveMap', 'Emissive'], ['alphaMap', 'Opacity'], ['bumpMap', 'Bump / height'],
  ['preview', 'Preview only (Custom mode)'],
];
const slotMenu = $('slot-menu');
function askSlot(src: Source, pos: { x: number; y: number }) {
  const target = viewer.selObject ? `“${viewer.selObject.name || 'selection'}”` : 'all materials';
  slotMenu.innerHTML = '';
  const hd = document.createElement('div');
  hd.className = 'hd';
  hd.textContent = `${src.name} → ${target}`;
  slotMenu.appendChild(hd);
  for (const [slot, label] of SLOTS) {
    const it = document.createElement('div');
    it.className = 'it';
    it.textContent = label;
    it.onclick = async () => {
      slotMenu.hidden = true;
      if (slot === 'preview') return openSource(src);
      busy('Texture…');
      try {
        // glTF materials sample textures V-down; everything else V-up
        const t = await loadTexture(src, viewer.renderer, !viewer.loaded?.flipV);
        const n = viewer.assignMap(t, slot);
        toast(`${label}: ${src.name} → ${n} material${n === 1 ? '' : 's'}`, true);
      } catch (e: any) {
        toast(`Cannot open ${src.name}: ${e?.message ?? e}`);
      } finally {
        busy(null);
      }
    };
    slotMenu.appendChild(it);
  }
  const cancel = document.createElement('div');
  cancel.className = 'it dis';
  cancel.textContent = 'Cancel (Esc)';
  cancel.onclick = () => (slotMenu.hidden = true);
  slotMenu.appendChild(document.createElement('hr'));
  slotMenu.appendChild(cancel);
  slotMenu.hidden = false;
  const r = slotMenu.getBoundingClientRect();
  slotMenu.style.left = Math.min(pos.x, innerWidth - r.width - 8) + 'px';
  slotMenu.style.top = Math.min(pos.y, innerHeight - r.height - 8) + 'px';
}
window.addEventListener('pointerdown', (e) => { if (!slotMenu.hidden && !slotMenu.contains(e.target as Node)) slotMenu.hidden = true; });

// ------------------------------------------------------------------ UI wiring
function segOn(id: string, attr: string, value: string) {
  $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[attr] === value));
}

function setView(v: ViewMode) {
  viewer.setView(v);
}
$('seg-view').onclick = (e) => {
  const v = (e.target as HTMLElement).dataset.view as ViewMode | undefined;
  if (v) setView(v);
};

function setTexMode(m: number) {
  viewer.setTexMode(m);
}
$('seg-tex').onclick = (e) => {
  const t = (e.target as HTMLElement).dataset.tex;
  if (t === undefined) return;
  if (+t === TexMode.User && !viewer.userTex) { $('btn-tex').click(); return; }
  setTexMode(+t);
};
$('seg-ch').onclick = (e) => {
  const c = (e.target as HTMLElement).dataset.ch;
  if (!c) return;
  segOn('seg-ch', 'ch', c);
  viewer.setChannel(['rgb', 'r', 'g', 'b', 'a'].indexOf(c));
};
const checker = $<HTMLInputElement>('checker-scale');
checker.oninput = () => { viewer.setCheckerScale(+checker.value); $('checker-scale-v').textContent = checker.value; };

const uvSel = $<HTMLSelectElement>('uv-channel');
uvSel.onchange = () => viewer.setUVChannel(uvSel.value);
const chkWire = $<HTMLInputElement>('chk-wire'), chkWireUV = $<HTMLInputElement>('chk-wire-uv');
$('chk-normflip').onchange = (e) => viewer.setNormalFlipY((e.target as HTMLInputElement).checked);
$('btn-tex-clear').onclick = () => viewer.clearUserTexture();
const helperLen = $<HTMLInputElement>('helper-len');
helperLen.oninput = () => { $('helper-len-v').textContent = helperLen.value + '×'; viewer.setHelperScale(+helperLen.value); };
const SLOT_LABEL: Record<string, string> = {
  map: 'Base color', normalMap: 'Normal', roughnessMap: 'Roughness', metalnessMap: 'Metallic', aoMap: 'AO',
  emissiveMap: 'Emissive', alphaMap: 'Opacity', bumpMap: 'Bump', displacementMap: 'Displacement', specularMap: 'Specular',
  clearcoatMap: 'Clearcoat', clearcoatNormalMap: 'Clearcoat normal', transmissionMap: 'Transmission', sheenColorMap: 'Sheen', lightMap: 'Lightmap',
};
/** Textures in use (selection or all), each with a remove button. */
function renderMatMaps() {
  const el = $('mat-maps');
  const list = viewer.mapsInUse();
  const scope = viewer.selObject ? `“${viewer.selObject.name || 'selection'}”` : 'all objects';
  el.innerHTML = '';
  const hd = document.createElement('div');
  hd.className = 'muted';
  hd.textContent = list.length ? `Textures on ${scope}:` : `No textures on ${scope}. Drop an image on the model to add one.`;
  el.appendChild(hd);
  for (const it of list) {
    const r = document.createElement('div');
    r.className = 'row maprow';
    const n = document.createElement('span');
    n.textContent = SLOT_LABEL[it.slot] ?? it.slot;
    n.title = it.names.join('\n');
    const b = document.createElement('button');
    b.textContent = 'Remove';
    b.title = `Remove the ${n.textContent!.toLowerCase()} texture from ${scope}`;
    b.onclick = () => { viewer.removeSlot(it.slot); renderMatMaps(); };
    r.append(n, b);
    el.appendChild(r);
  }
  if (viewer.hasChangedMaps) {
    const b = document.createElement('button');
    b.className = 'wide';
    b.textContent = 'Restore original textures';
    b.title = `Put back the textures the file came with (${scope})`;
    b.onclick = () => viewer.restoreOriginalMaps();
    el.appendChild(b);
  }
}
const chkFaces = $<HTMLInputElement>('chk-uv-faces'), chkNearest = $<HTMLInputElement>('chk-nearest');
chkFaces.onchange = () => viewer.setUVFaces(chkFaces.checked);
chkNearest.onchange = () => viewer.setNearest(chkNearest.checked);
chkWire.onchange = chkWireUV.onchange = () => viewer.setWire(chkWire.checked, chkWireUV.checked);

const units = $<HTMLSelectElement>('units'), texRes = $<HTMLSelectElement>('tex-res');
units.onchange = texRes.onchange = () => { viewer.units = +units.value; viewer.texRes = +texRes.value; renderStats(); };

const hdri = $<HTMLSelectElement>('hdri');
hdri.innerHTML = HDRIS.map((h) => `<option value="${h.id}">${h.name}</option>`).join('');
hdri.onchange = async () => { busy('HDRI…'); try { await viewer.setEnvironment(hdri.value); } finally { busy(null); } };
const chkNeutral = $<HTMLInputElement>('chk-neutral');
chkNeutral.onchange = async () => { busy('HDRI…'); try { await viewer.setNeutralEnv(chkNeutral.checked); } finally { busy(null); } };
async function useHdri(name: string, url: string) {
  busy('HDRI…');
  try {
    await viewer.setCustomEnvironment(name, url);
    let opt = hdri.querySelector('option[value=custom]') as HTMLOptionElement | null;
    if (!opt) { opt = document.createElement('option'); opt.value = 'custom'; hdri.appendChild(opt); }
    opt.textContent = 'File: ' + name;
    hdri.value = 'custom';
    if (bgMode.value === 'dark' || bgMode.value === 'grey') { bgMode.value = 'blur'; viewer.setBackground('blur'); }
  } catch (e: any) {
    toast(`Cannot open ${name}: ${e?.message ?? e}`);
  } finally { busy(null); }
}
$('btn-hdri').onclick = async () => {
  if (platform.pickFiles) {
    const p = await platform.pickFiles(['hdr', 'exr']);
    if (p) useHdri(p.split(/[\\/]/).pop()!, platform.fileUrl(p));
  } else $('hdri-input').click();
};
$('hdri-input').onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) useHdri(f.name, URL.createObjectURL(f));
};
const bgMode = $<HTMLSelectElement>('bg-mode');
bgMode.onchange = () => viewer.setBackground(bgMode.value);
const exposure = $<HTMLInputElement>('exposure');
exposure.oninput = () => viewer.setExposure(+exposure.value);
const envRot = $<HTMLInputElement>('env-rot');
envRot.oninput = () => viewer.setEnvRotation(+envRot.value);
const AO_MODES = ['off', 'ssao', 'rt'] as const;
function setAO(m: (typeof AO_MODES)[number]) {
  viewer.setAO(m);
  segOn('seg-ao', 'ao', m);
}
$('seg-ao').onclick = (e) => {
  const m = (e.target as HTMLElement).dataset.ao as (typeof AO_MODES)[number] | undefined;
  if (m) setAO(m);
};
const aoStrength = $<HTMLInputElement>('ao-strength');
aoStrength.oninput = () => viewer.setAOStrength(+aoStrength.value);
const chkGrid = $<HTMLInputElement>('chk-grid');
chkGrid.onchange = () => viewer.setShowGrid(chkGrid.checked);

const matView = $<HTMLSelectElement>('mat-view');
matView.onchange = () => { viewer.setMatView(+matView.value); saveActive(); };
for (const [id, k] of [['chk-seams', 'seams'], ['chk-issues', 'issues'], ['chk-normals', 'normals'], ['chk-tangents', 'tangents'], ['chk-skeleton', 'skeleton']] as const) {
  const c = $<HTMLInputElement>(id);
  c.onchange = () => {
    if (k === 'issues' || k === 'seams') busy('Analyzing UVs…');
    // let the spinner paint before the (synchronous) analysis
    setTimeout(() => { try { viewer.setInspect(k, c.checked); } finally { busy(null); } }, 16);
  };
}
$('btn-isolate').onclick = () => tree.isolateSelected();
$('seg-shade').onclick = (e) => {
  const v = (e.target as HTMLElement).dataset.shade;
  if (v) viewer.setWireDisplay(v === 'wire');
};
const chkGizmo = $<HTMLInputElement>('chk-gizmo');
chkGizmo.onchange = () => { viewer.showGizmo = chkGizmo.checked; $('nav').classList.toggle('hidden', !chkGizmo.checked); viewer.invalidate(); };

// Blender-like navigation widgets: drag the gizmo to orbit, click an axis to snap; drag hand/zoom buttons
function dragTool(el: HTMLElement, onMove: (dx: number, dy: number) => void, onClick?: (e: PointerEvent) => void) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    let lx = e.clientX, ly = e.clientY, moved = 0;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - lx, dy = ev.clientY - ly;
      lx = ev.clientX; ly = ev.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 3) onMove(dx, dy);
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      if (moved <= 3) onClick?.(ev);
      saveActive();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
}
dragTool($('nav-gizmo'), (dx, dy) => viewer.orbitBy(dx, dy), (e) => viewer.gizmoClick(e));
dragTool($('nav-pan'), (dx, dy) => viewer.panBy(dx, dy));
dragTool($('nav-zoom'), (_dx, dy) => viewer.zoomBy(dy));
$('nav-frame').onclick = () => viewer.frame();
$('btn-showall').onclick = () => tree.showAll();

// animation bar
const animPlay = $('anim-play'), animClip = $<HTMLSelectElement>('anim-clip'), animTime = $<HTMLInputElement>('anim-time');
const animSpeed = $<HTMLSelectElement>('anim-speed');
animPlay.onclick = () => viewer.togglePlay();
animClip.onchange = () => viewer.playClip(+animClip.value);
animSpeed.onchange = () => (viewer.speed = +animSpeed.value);
let scrubbing = false;
animTime.addEventListener('pointerdown', () => { scrubbing = true; if (viewer.playing) viewer.togglePlay(); });
animTime.addEventListener('pointerup', () => (scrubbing = false));
animTime.oninput = () => viewer.seek(+animTime.value);
function animLoop() {
  const { t, dur } = viewer.animTime;
  if (dur > 0 && !scrubbing) {
    animTime.value = String(Math.min(t, dur) / dur);
  }
  const st = viewer.aoStatus, aoEl = $('ao-status');
  if (aoEl.textContent !== st) aoEl.textContent = st;
  aoEl.hidden = !st;
  const cur = dur > 0 ? Math.min(t, dur).toFixed(2) : '0.00';
  const len = dur.toFixed(2) + ' s';
  if ($('anim-cur').textContent !== cur) $('anim-cur').textContent = cur;
  if ($('anim-t').textContent !== len) $('anim-t').textContent = len;
  requestAnimationFrame(animLoop);
}
animLoop();

// measuring under cursor
const chkMeasure = $<HTMLInputElement>('chk-measure');
const measure = $('measure');
let mq: PointerEvent | null = null;
viewer.renderer.domElement.addEventListener('pointermove', (e) => {
  if (!chkMeasure.checked) return;
  if (!mq) requestAnimationFrame(() => {
    const ev = mq!;
    mq = null;
    const r = viewer.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    const m = viewer.measureAt(ndc);
    if (!m) { measure.hidden = true; return; }
    const perMeter = m.ratio / viewer.units; // UV units per meter
    measure.hidden = false;
    measure.style.left = ev.clientX - r.left + 16 + 'px';
    measure.style.top = ev.clientY - r.top + 12 + 'px';
    const udim = m.uv && m.uv.x >= 0 && m.uv.y >= 0 ? 1001 + Math.floor(m.uv.x) + Math.floor(m.uv.y) * 10 : '-';
    measure.textContent =
      `${m.mesh.name || "mesh"}\n` +
      `UV  ${m.uv ? m.uv.x.toFixed(3) + ', ' + m.uv.y.toFixed(3) : '-'}   UDIM ${udim}\n` +
      `${fmt(perMeter * viewer.texRes)} px/m @${viewer.texRes}\n` +
      `1 tile = ${fmt(1 / perMeter)} m\n` +
      `vs. median: ${fmt(m.ratio / (viewer.stats?.median || 1))}×`;
  });
  mq = e;
});
viewer.renderer.domElement.addEventListener('pointerleave', () => (measure.hidden = true));

// click (without dragging) in the viewport: select the mesh under the cursor, or deselect on empty space
{
  const cv = viewer.renderer.domElement;
  let down: { x: number; y: number } | null = null;
  cv.addEventListener('pointerdown', (e) => { down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null; });
  cv.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
    down = null;
    const r = cv.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const hit = viewer.pick(ndc);
    tree.select(hit ? hit.mesh : null, true);
  });
}
chkMeasure.onchange = () => { if (!chkMeasure.checked) measure.hidden = true; };

// ------------------------------------------------------------------ panels refresh
function renderStats() {
  const s = viewer.stats;
  const el = $('uv-stats');
  if (!s || !s.total.tris) { el.textContent = viewer.loaded ? 'No UV coordinates' : ''; return; }
  const u = viewer.units, res = viewer.texRes;
  const line = (st: typeof s.total) => {
    const perM = st.ratio / u;
    return `${fmt(perM * res)} px/m · 1 tile = ${fmt(1 / perM)} m`;
  };
  const tiles = [...s.total.tiles].sort();
  let txt = `<b>Average density</b>\n${line(s.total)}\nmedian ${fmt((s.median / u) * res)} px/m\n` +
    `UDIM: ${tiles.length > 6 ? tiles.slice(0, 6).join(', ') + '…' : tiles.join(', ') || '-'}\n`;
  if (s.meshes.length > 1) {
    txt += '\n<b>Per object</b>\n';
    for (const m of s.meshes.slice(0, 30)) txt += `${m.name.slice(0, 18).padEnd(18)} ${fmt((m.ratio / u) * res)}\n`;
  }
  el.innerHTML = txt;
}

function renderInfo() {
  const el = $('info');
  const l = viewer.loaded;
  if (!l) { el.textContent = ''; return; }
  let tris = 0, verts = 0;
  const mats = new Set<THREE.Material>(), texs = new Set<THREE.Texture>();
  let bones = 0;
  for (const m of viewer.meshes) {
    const g = m.geometry;
    verts += g.getAttribute('position').count;
    tris += (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      mats.add(mat);
      for (const k in mat) { const v = (mat as any)[k]; if (v?.isTexture) texs.add(v); }
    }
    if ((m as THREE.SkinnedMesh).isSkinnedMesh) bones = Math.max(bones, (m as THREE.SkinnedMesh).skeleton.bones.length);
  }
  const size = viewer.bounds().getSize(new THREE.Vector3());
  el.textContent =
    `Objects    ${fmtInt(viewer.meshes.length)}\nTriangles  ${fmtInt(Math.round(tris))}\nVertices   ${fmtInt(verts)}\n` +
    `Materials  ${mats.size}\nTextures   ${texs.size}\n` + (bones ? `Bones      ${bones}\n` : '') +
    `Clips      ${l.clips.length}\nUV sets    ${viewer.uvChannels.length}\n` +
    `Size       ${fmt(size.x)} × ${fmt(size.y)} × ${fmt(size.z)}`;
  if (l.missing.length) {
    const w = document.createElement('div');
    w.className = 'warn';
    w.textContent = `\nMissing textures (${l.missing.length}):\n` + l.missing.slice(0, 20).join('\n') + (l.missing.length > 20 ? '\n…' : '');
    el.appendChild(w);
  }
}

function renderInspect() {
  const s = viewer.issueStats;
  const el = $('insp-stats');
  if (!s) { el.textContent = ''; return; }
  const pct = (n: number) => (s.tris ? ((100 * n) / s.tris).toFixed(1) : '0') + '%';
  el.textContent =
    `Seam edges     ${fmtInt(s.seamEdges)}\nOpen borders   ${fmtInt(s.borderEdges)}\n` +
    `Overlapping    ${fmtInt(s.overlapped)} tris (${pct(s.overlapped)})\nFlipped        ${fmtInt(s.flipped)} tris (${pct(s.flipped)})`;
}

let lastLoaded: unknown = null;
viewer.onChange = () => {
  segOn('seg-view', 'view', viewer.view);
  segOn('seg-shade', 'shade', viewer.wireDisplay ? 'wire' : 'solid');
  $('nav').classList.toggle('hidden', !viewer.showGizmo);
  $('nav-gizmo').classList.toggle('hidden', viewer.view === 'uv');
  segOn('seg-tex', 'tex', String(viewer.texMode));
  segOn('seg-ao', 'ao', viewer.aoMode);
  // Texture on model: show only the settings of the current mode
  const tm = viewer.texMode;
  const showRow = (id: string, on: boolean) => { $(id).hidden = !on; };
  showRow('row-matview', tm === TexMode.Material);
  showRow('row-nearest', tm === TexMode.Material || tm === TexMode.User);
  showRow('row-checker', tm === TexMode.Checker || tm === TexMode.Udim);
  showRow('row-channels', tm === TexMode.User);
  showRow('btn-tex', tm === TexMode.User);
  showRow('row-texinfo', tm === TexMode.User && !!viewer.userTex);
  showRow('row-normflip', tm === TexMode.Material);
  showRow('mat-maps', tm === TexMode.Material);
  if (tm === TexMode.Material) renderMatMaps();
  const hints: Record<number, string> = {
    [TexMode.Gradient]: 'U → red, V → green, tile number in the middle of each tile.',
    [TexMode.Density]: 'Texel density vs. the median: blue = lower, red = higher.',
    [TexMode.Clay]: 'Plain clay material to judge the shape.',
    [TexMode.Distortion]: 'Angle/shape distortion of the UVs: blue = none, red = 2.8× stretch or more.',
    [TexMode.Udim]: 'One color per UDIM tile, tile number in the middle.',
  };
  $('tex-hint').textContent = hints[tm] ?? '';
  showRow('tex-hint', !!hints[tm]);
  $('anim').hidden = !viewer.loaded?.clips.length;
  animPlay.textContent = viewer.playing ? '❚❚' : '▶';
  if (viewer.loaded !== lastLoaded) {
    lastLoaded = viewer.loaded;
    uvSel.innerHTML = (viewer.uvChannels.length ? viewer.uvChannels : ['uv']).map((n, i) => `<option value="${n}">UV ${i} (${n})</option>`).join('');
    animClip.innerHTML = (viewer.loaded?.clips ?? []).map((c, i) => `<option value="${i}">${c.name || 'Clip ' + (i + 1)}</option>`).join('');
    renderInfo();
  }
  uvSel.value = viewer.uvChannel;
  const t: any = viewer.userTex;
  $('tex-info').textContent = t ? `${t.name} · ${t.image?.width ?? '?'}×${t.image?.height ?? '?'}` : '';
  renderStats();
  renderInspect();
  if (viewer.loaded) renderInfo();
};
viewer.onChange();

// ------------------------------------------------------------------ hotkeys
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range') return;
  if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); $('btn-open').click(); return; }
  if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 'w') { e.preventDefault(); if (active) closeDoc(active); return; }
  if (e.key === 'Escape') {
    if (!slotMenu.hidden || !recentMenu.hidden) { slotMenu.hidden = true; recentMenu.hidden = true; }
    else tree.select(null);
    return;
  }
  // Blender numpad views: 1 front, 3 right, 7 top (Ctrl = opposite side), . frame selection
  const np: Record<string, [number, number, number]> = { Numpad1: [0, 0, 1], Numpad3: [1, 0, 0], Numpad7: [0, 1, 0] };
  if (np[e.code]) {
    const d = np[e.code], s = e.ctrlKey ? -1 : 1;
    viewer.viewAxis(new THREE.Vector3(d[0] * s, d[1] * s, d[2] * s));
    e.preventDefault();
    return;
  }
  if (e.code === 'NumpadDecimal') { if (viewer.selObject) viewer.frameObject(viewer.selObject); else viewer.frame(); e.preventDefault(); return; }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const k = e.key.toLowerCase();
  if (k === 'z' && e.shiftKey) { viewer.setWireDisplay(!viewer.wireDisplay); e.preventDefault(); return; }
  if (e.key === 'Home') { viewer.frame(); e.preventDefault(); return; }
  if (k === 'u') setView(viewer.view === 'uv' ? 'model' : 'uv');
  else if (k === 'm') setView('model');
  else if (k === 'n') { chkNearest.checked = !chkNearest.checked; viewer.setNearest(chkNearest.checked); }
  else if (k === 'o') {
    setAO(AO_MODES[(AO_MODES.indexOf(viewer.aoMode) + 1) % AO_MODES.length]);
  }
  else if (k === 'v') { chkFaces.checked = !chkFaces.checked; viewer.setUVFaces(chkFaces.checked); }
  else if (k === 'f') viewer.frame();
  else if (k === 'w') { chkWire.checked = !chkWire.checked; viewer.setWire(chkWire.checked, chkWireUV.checked); }
  else if (k === 'g') { chkGrid.checked = !chkGrid.checked; viewer.setShowGrid(chkGrid.checked); }
  else if (k === 'h') $('app').classList.toggle('full');
  else if (k === 'i') { if (e.shiftKey) tree.showAll(); else tree.isolateSelected(); }
  else if (k === ' ') { e.preventDefault(); viewer.togglePlay(); }
  else if (k >= '1' && k <= '8') {
    const m = +k - 1;
    if (m === TexMode.User && !viewer.userTex) return;
    setTexMode(m);
  } else if (k === 'arrowright' || k === 'pagedown') step(1);
  else if (k === 'arrowleft' || k === 'pageup') step(-1);
  else return;
  e.preventDefault();
});

// ------------------------------------------------------------------ startup
platform.onOpenFile?.((p) => openPath(p));
platform.initialFile?.().then((p) => { if (p) openPath(p); });
const qs = new URLSearchParams(location.search).get('model');
if (qs) openSource({ name: qs.split('/').pop()!, url: qs });

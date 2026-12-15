import * as THREE from 'three';
import { Viewer, type ViewMode, type MapSlot } from './viewer';
import { loadModel, loadTexture, MODEL_EXTS, IMAGE_EXTS, extOf, type Source } from './loaders';
import { TexMode } from './shaderPatch';
import { platform } from './platform';
import { SceneTree } from './tree';
import { type Doc, type DocState, loadState, saveState, recent as recentAll, pushRecent, clearRecent, thumbOf, saveThumb } from './docs';
import { $, ic, esc, el, fmtInt, unitName, fmtBytes, splitExt, injectSprite, openMenu, closeMenu, menuOpen, toast, tipAttr, type MenuItem } from './ui/dom';
import { app, ui, type InspTab } from './ui/state';
import { renderHeader, updateAO, MODES } from './ui/header';
import { applyPrefs, initSettings, toggleSettings, closeSettings, settingsOpen, unitsFor, prefs } from './ui/settings';
import { renderInspector, slotAt, highlightSlot, SLOT_LABEL } from './ui/inspector';
import { initNav, paintProj, paintGizmo, renderLegends, initHover, hover, renderAnimBar, updateAnimBar, paintTicks, anim } from './ui/overlays';

injectSprite();
const viewer = new Viewer($('view') as HTMLCanvasElement);
viewer.showGizmo = false; // the DOM gizmo (ui/overlays.ts) replaces three's ViewHelper
(window as any).viewer = viewer; // handy for debugging
(window as any).h3open = (url: string) => openSource({ name: url.split('/').pop()!, url });

// ------------------------------------------------------------------ static icons and tooltips
function setBtn(id: string, icon: string, label: string, key?: string, extra = '') {
  const b = $(id);
  b.innerHTML = ic(icon) + extra;
  b.setAttribute('aria-label', label + (key ? ` (${key})` : ''));
  b.dataset.tip = label;
  if (key) b.dataset.k = key;
}
setBtn('btn-open', 'open', 'Open file', 'Ctrl+O');
setBtn('btn-recent', 'recent', 'Recent files', undefined, ic('chev', 'cv'));
setBtn('btn-scene', 'sideL', 'Scene panel', 'H hides both');
setBtn('btn-insp', 'sideR', 'Inspector panel', 'H hides both');
setBtn('btn-settings', 'settings', 'Settings', 'Ctrl+,');
setBtn('btn-help', 'help', 'Keyboard shortcuts', 'F1');
setBtn('btn-isolate', 'isolate', 'Isolate selection', 'I');
setBtn('btn-showall', 'showall', 'Show all', 'Shift+I');
setBtn('btn-collapse', 'collapse', 'Collapse all');
$('filter-ic').outerHTML = ic('search');
$('wc-min').innerHTML = ic('wmin');
$('wc-max').innerHTML = ic('wmax');
$('wc-close').innerHTML = ic('wclose');

// ------------------------------------------------------------------ tabs (open documents)
let currentPath: string | null = null;
const docs: Doc[] = [];
let active: Doc | null = null;
let docSeq = 0;
const MAX_TABS = 12;
const tree = new SceneTree($('tree'), $('sel'), viewer, $('scene-cnt'), $('filter-mc'));
tree.onShowTextures = () => { ui.scope = 'sel'; showInspTab('material'); };
tree.onSelect = () => refreshPanels();

function captureState(): DocState {
  return { cam: viewer.getCameraState(), view: viewer.view, texMode: viewer.texMode, matView: viewer.matView, uvChannel: viewer.uvChannel, units: viewer.units, disp: viewer.dispUnits };
}

function saveActive() {
  if (!active || active.status !== 'ready' || active.kind !== 'model' || !active.loaded || viewer.loaded !== active.loaded) return;
  active.state = captureState();
  saveState(active.key, active.state);
}

function activate(doc: Doc, first = false) {
  if (active === doc && !first) return;
  saveActive();
  active = doc;
  currentPath = doc.path;
  document.title = doc.name + ' — Hyper3DViewer';
  if (doc.kind === 'image') {
    if (doc.status === 'ready' && doc.tex) {
      viewer.clear();
      viewer.setUserTexture(doc.tex, true);
      viewer.setTexMode(TexMode.User);
      viewer.setView('uv', true);
      // fit after the panels changed size
      requestAnimationFrame(() => requestAnimationFrame(() => { if (active === doc) viewer.frame(); }));
    } else viewer.clear();
    tree.build(null);
  } else if (doc.status !== 'ready' || !doc.loaded) {
    viewer.clear();
    tree.build(null);
  } else {
    const st = doc.state;
    viewer.units = st?.units ?? unitsFor(doc.name, doc.loaded.unitHint);
    viewer.dispUnits = st?.disp ?? prefs.dispUnits;
    const view = viewer.view;
    if (viewer.userTex?.userData.h3borrowed) viewer.clearUserTexture();
    viewer.setModel(doc.loaded);
    viewer.setView('model', true);
    if (st?.uvChannel && viewer.uvChannels.includes(st.uvChannel)) viewer.setUVChannel(st.uvChannel);
    if (st?.cam) viewer.setCameraState(st.cam);
    if (st?.texMode !== undefined && (st.texMode !== TexMode.User || viewer.userTex)) viewer.setTexMode(st.texMode);
    else if (viewer.texMode === TexMode.User && !viewer.userTex) viewer.setTexMode(TexMode.Material);
    if (st?.matView !== undefined) viewer.setMatView(st.matView);
    viewer.setView(st?.view ?? (view === 'uv' && viewer.uvChannels.length ? 'uv' : 'model'), true);
    tree.build(doc.loaded.root);
  }
  renderTabs();
  refresh();
}

function closeDoc(doc: Doc, activateNext = true) {
  const i = docs.indexOf(doc);
  if (i < 0) return;
  if (doc === active) { saveActive(); active = null; }
  docs.splice(i, 1);
  if (doc.loaded) viewer.disposeModel(doc.loaded);
  if (doc.tex) { if (viewer.userTex === doc.tex) viewer.clearUserTexture(); doc.tex.dispose(); }
  if (doc.src.files && !docs.some((d) => d.src.files === doc.src.files)) doc.src.files.forEach((u) => URL.revokeObjectURL(u));
  if (activateNext && !active) {
    const next = docs[Math.min(i, docs.length - 1)];
    if (next) activate(next);
    else {
      viewer.clear();
      tree.build(null);
      currentPath = null;
      document.title = 'Hyper3DViewer';
      refresh();
    }
  }
  renderTabs();
}

function tabIcon(d: Doc) {
  if (d.status === 'loading') return ic('spin', 'spin');
  if (d.status === 'error') return ic('err', 'e');
  const t = thumbOf(thumbKey(d));
  if (t) return `<img class="tth" src="${t}" alt="">`;
  return ic(d.kind === 'image' ? 'image' : 'file3d');
}
const thumbKey = (d: { path?: string | null; name: string }) => d.path || d.name;
/** Picture of a freshly opened file for its tab and the recent list (what the viewport shows). */
function captureThumb(doc: Doc) {
  setTimeout(() => requestAnimationFrame(() => {
    if (active !== doc || doc.status !== 'ready') return;
    if (doc.kind === 'model' && viewer.view !== 'model') return;
    const url = viewer.snapshot(96);
    if (url) { saveThumb(thumbKey(doc), url); renderTabs(); }
  }), 600);
}

function renderTabs() {
  const box = $('tabs');
  box.innerHTML = '';
  $('no-file').hidden = docs.length > 0;
  for (const d of docs) {
    const t = el('div', 'tab' + (d === active ? ' on' : '') + (d.status === 'error' ? ' err' : ''));
    const [nm, ext] = splitExt(d.name);
    const uvBadge = d === active ? viewer.view === 'uv' && d.kind === 'model' : d.state?.view === 'uv';
    t.innerHTML = `<button class="tl" role="tab" aria-selected="${d === active}">${tabIcon(d)}<span class="nm"></span><span class="ext"></span>${uvBadge ? '<span class="vb">UV</span>' : ''}</button>` +
      `<button class="tx" ${tipAttr('Close', 'Ctrl+W')}>${ic('x')}</button>`;
    (t.querySelector('.nm') as HTMLElement).textContent = nm;
    (t.querySelector('.ext') as HTMLElement).textContent = ext;
    (t.querySelector('.tl') as HTMLElement).title = d.path ?? d.name;
    (t.querySelector('.tl') as HTMLElement).onclick = () => activate(d);
    (t.querySelector('.tx') as HTMLElement).onclick = () => closeDoc(d);
    t.onauxclick = (e) => { if (e.button === 1) closeDoc(d); };
    t.oncontextmenu = (e) => { e.preventDefault(); tabMenu(d, e); };
    (t as any)._doc = d;
    box.appendChild(t);
  }
  fitTabs();
}

/** Tabs shrink to 96 px, then the ones that do not fit go into "+N ▾"; the active tab stays visible. */
function fitTabs() {
  const box = $('tabs'), more = $('tabs-more');
  const tabs = [...box.children] as HTMLElement[];
  tabs.forEach((t) => (t.hidden = false));
  more.hidden = true;
  const hiddenDocs: Doc[] = [];
  const fits = () => box.scrollWidth <= box.clientWidth + 1;
  if (!fits()) {
    more.hidden = false;
    for (let i = tabs.length - 1; i >= 0 && !fits(); i--) {
      if ((tabs[i] as any)._doc === active) continue;
      tabs[i].hidden = true;
      hiddenDocs.unshift((tabs[i] as any)._doc);
    }
  }
  more.innerHTML = `<span>+${hiddenDocs.length}</span>` + ic('chev', 'cv');
  more.setAttribute('aria-label', `${hiddenDocs.length} more open files`);
  more.onclick = () => openMenu(more, hiddenDocs.map((d) => ({ label: d.name, icon: d.kind === 'image' ? 'image' : 'file3d', onClick: () => activate(d) })), { width: 240 });
}

function tabMenu(d: Doc, e: MouseEvent) {
  openMenu({ x: e.clientX, y: e.clientY }, [
    { label: 'Refresh tab', icon: 'restore', key: platform.isDesktop ? 'F5' : undefined, onClick: () => reloadDoc(d) },
    { label: 'Copy path', icon: 'link', disabled: !d.path, title: d.path ? undefined : 'Files dropped into the browser have no path', onClick: () => navigator.clipboard.writeText(d.path!).then(() => toast('Path copied', true), () => toast('Cannot copy to the clipboard')) },
    { label: 'Open in Explorer', icon: 'open', disabled: !d.path || !platform.reveal, title: d.path ? undefined : 'Files dropped into the browser have no path', onClick: () => platform.reveal!(d.path!).catch((err) => toast('Cannot open Explorer: ' + err)) },
    { sep: true },
    { label: 'Close', key: 'Ctrl+W', onClick: () => closeDoc(d) },
    { label: 'Close all tabs', disabled: !docs.length, onClick: closeAll },
  ], { width: 200 });
}

function closeAll() {
  saveActive();
  for (const d of [...docs]) closeDoc(d, false);
  viewer.clear();
  tree.build(null);
  currentPath = null;
  document.title = 'Hyper3DViewer';
  renderTabs();
  refresh();
}

/** Load the tab's file again in place (same position in the tab bar, same view state). */
function reloadDoc(d: Doc) {
  const i = docs.indexOf(d);
  if (i < 0) return;
  if (d === active) saveActive();
  const src = d.src;
  d.src = { ...src, files: undefined }; // keep blob URLs alive for the new tab
  closeDoc(d, false);
  void openSource(src, d.path, d.kind === 'image');
  const nd = docs[docs.length - 1];
  if (nd && nd !== d) { docs.splice(docs.length - 1, 1); docs.splice(i, 0, nd); renderTabs(); }
}

function cycleTab(dir: 1 | -1) {
  if (docs.length < 2 || !active) return;
  const i = docs.indexOf(active);
  activate(docs[(i + dir + docs.length) % docs.length]);
}

viewer.controls.addEventListener('end', () => saveActive());
window.addEventListener('beforeunload', () => saveActive());

// ------------------------------------------------------------------ recent files
const ago = (t: number) => {
  const s = (Date.now() - t) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  if (s < 172800) return 'Yesterday';
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
// The browser can't reopen a file by name, so the web version keeps no recent list.
function recent() { return platform.isDesktop ? recentAll() : []; }
if (!platform.isDesktop) $('btn-recent').hidden = true;
function recentMenu(anchor: HTMLElement) {
  const list = recent();
  const items: MenuItem[] = [{ head: 'Recent files' }];
  if (!list.length) items.push({ label: 'Nothing yet', disabled: true });
  for (const r of list) {
    const canOpen = !!r.path && platform.isDesktop;
    const th = thumbOf(thumbKey(r));
    items.push({ label: r.name, icon: th ? undefined : IMAGE_EXTS.includes(extOf(r.name)) ? 'image' : 'file3d', html: th ? `<img class="mth" src="${th}" alt="">` : undefined, key: ago(r.t), disabled: !canOpen, title: r.path ?? 'Drop the file again in the browser version', onClick: () => openPath(r.path!) });
  }
  if (list.length) items.push({ sep: true }, { label: 'Clear list', onClick: () => { clearRecent(); refresh(); } });
  openMenu(anchor, items, { width: 300 });
}
$('btn-recent').onclick = (e) => recentMenu(e.currentTarget as HTMLElement);

// ------------------------------------------------------------------ opening files
function newDoc(src: Source, path: string | null, kind: 'model' | 'image'): Doc {
  return { id: ++docSeq, name: src.name, key: path ?? src.name, path, src, kind, status: 'loading', loaded: null, t0: performance.now(), state: loadState(path ?? src.name) };
}

async function fileSize(src: Source): Promise<number | undefined> {
  if (src.url.startsWith('blob:')) {
    try { return (await (await fetch(src.url)).blob()).size; } catch { return undefined; }
  }
  return undefined;
}

export async function openSource(src: Source, path: string | null = null, asImageTab = false) {
  const ext = extOf(src.name);
  const isImage = IMAGE_EXTS.includes(ext);
  // an image opened while a model is shown: preview it on the model (Custom mode)
  if (isImage && !asImageTab && active?.kind === 'model' && viewer.loaded) {
    try {
      const t = await loadTexture(src, viewer.renderer);
      viewer.setUserTexture(t);
      viewer.setTexMode(TexMode.User);
      toast(`${src.name}: shown as Custom texture`, true);
    } catch (e: any) {
      toast(`Cannot open ${src.name}: ${e?.message ?? e}`);
    }
    return;
  }
  const key = path ?? src.name;
  const open = docs.find((d) => d.key === key);
  if (open && path && open.status !== 'error') { activate(open); return; }
  if (open) closeDoc(open, false);
  const doc = newDoc(src, path, isImage ? 'image' : 'model');
  docs.push(doc);
  while (docs.length > MAX_TABS) closeDoc(docs.find((d) => d !== doc && d !== active)!, false);
  activate(doc, true);
  fileSize(src).then((s) => { doc.size = s; });
  try {
    if (isImage) doc.tex = await loadTexture(src, viewer.renderer);
    else doc.loaded = await loadModel(src, viewer.renderer);
    doc.loadTime = (performance.now() - doc.t0) / 1000;
    if (!docs.includes(doc)) { // closed while loading
      if (doc.loaded) viewer.disposeModel(doc.loaded);
      doc.tex?.dispose();
      return;
    }
    doc.status = 'ready';
    if (platform.isDesktop) pushRecent(src.name, path);
    if (active === doc) activate(doc, true);
    else renderTabs();
    if (doc.loaded) doc.loaded.settled.then(() => {
      if (active === doc) { viewer.onChange(); refresh(); }
      captureThumb(doc);
      const n = doc.loaded?.missing.length ?? 0;
      if (n && !platform.isDesktop) toast(`${n} file${n > 1 ? 's' : ''} not found. Open the model with its textures, or drop its folder.`);
    });
    else captureThumb(doc);
    toast(`${src.name} · ${doc.loadTime.toFixed(2)} s`, true);
  } catch (e: any) {
    console.error(e);
    doc.status = 'error';
    const msg = String(e?.message ?? e);
    doc.error = { message: explainError(src.name, msg), detail: msg + (e?.stack ? '\n' + String(e.stack).split('\n').slice(1, 4).join('\n') : '') };
    if (active === doc) activate(doc, true);
    else renderTabs();
  }
}

function explainError(name: string, msg: string) {
  const ext = extOf(name);
  if (/FBX version|ASCII/i.test(msg) && ext === 'fbx') return 'This FBX version or ASCII FBX is not supported. Re-export from your DCC as binary FBX 2013 or newer.';
  const ref = /Failed to load (?:buffer|resource)\s*"([^"]+)"/i.exec(msg)?.[1];
  if (ref && !platform.isDesktop) return `It needs “${ref}”, which was not opened with it. In the browser a model only sees the files opened together with it: select the model with its .bin and texture files, or drop the whole folder onto the window.`;
  if (/fetch|404|not found|Failed to load/i.test(msg)) return 'The file could not be read. It may have been moved, renamed or locked by another program.';
  if (!MODEL_EXTS.includes(ext) && !IMAGE_EXTS.includes(ext)) return `“.${ext}” is not a supported format.`;
  return 'The importer could not read this file. It may be damaged or use a feature the importer does not support.';
}

function openFileList(files: File[], pos?: { x: number; y: number }) {
  if (!files.length) return;
  const map = new Map<string, string>();
  for (const f of files) map.set(f.name.toLowerCase(), URL.createObjectURL(f));
  const model = files.find((f) => MODEL_EXTS.includes(extOf(f.name)) && !['mtl', 'bin'].includes(extOf(f.name)));
  const image = files.find((f) => IMAGE_EXTS.includes(extOf(f.name)));
  const main = model ?? image;
  if (!main) return toast('Unsupported format: ' + files[0].name);
  const src = (f: File): Source => ({ name: f.name, url: map.get(f.name.toLowerCase())!, files: map });
  if (!model && image && pos) return dropImage(src(image), pos);
  openSource(src(main));
  if (model && image && files.length === 2) openSource(src(image));
}

/** An image dropped into the window: HDR = environment, on a slot row = replace, on a model = slot menu. */
function dropImage(src: Source, pos: { x: number; y: number }) {
  if (['hdr', 'exr'].includes(extOf(src.name)) && viewer.loaded) { useHdri(src.name, src.url); return; }
  const target = slotAt(pos.x, pos.y);
  if (target) { assignTexture(src, target.slot as MapSlot, [target.mat]); return; }
  if (viewer.loaded && $('vp').contains(document.elementFromPoint(pos.x, pos.y))) { askSlot(src, pos); return; }
  openSource(src, null, !viewer.loaded);
}

async function openPath(path: string) {
  const name = path.split(/[\\/]/).pop()!;
  const isImg = IMAGE_EXTS.includes(extOf(name));
  await openSource({ name, url: platform.fileUrl(path) }, path, isImg && !viewer.loaded);
}

async function step(dir: 1 | -1) {
  if (!currentPath || !platform.listSiblings) return;
  const list = await platform.listSiblings(currentPath, MODEL_EXTS);
  if (list.length < 2) return;
  const i = list.indexOf(currentPath);
  openPath(list[(i + dir + list.length) % list.length]);
}

async function pickOpen() {
  if (platform.pickFiles) {
    const p = await platform.pickFiles([...MODEL_EXTS, ...IMAGE_EXTS]);
    if (p) openPath(p);
  } else $('file-input').click();
}
$('btn-open').onclick = pickOpen;
$('file-input').onchange = (e) => { openFileList([...((e.target as HTMLInputElement).files ?? [])]); (e.target as HTMLInputElement).value = ''; };
/** Custom texture: first ask where it goes (a material channel or Custom preview), then open the file dialog. */
let texTarget: MapSlot | 'custom' = 'custom';
function pickTexture() {
  const anchor = document.querySelector<HTMLElement>('#vh [data-tip="Custom"], #vh [data-tip="Custom texture"]');
  const r = (anchor ?? $('vp')).getBoundingClientRect();
  const pos = anchor ? { x: r.left, y: r.bottom + 4 } : { x: r.left + r.width / 2 - 140, y: r.top + 60 };
  const target = viewer.selObject ? `“${viewer.selObject.name || 'selection'}”` : 'all materials';
  const items: MenuItem[] = [{ head: 'Custom texture goes to' },
    { label: 'Custom view only (RGB / R / G / B / A)', icon: 'm_custom', onClick: () => openTexDialog('custom') },
    { sep: true }, { head: `Material channel · ${target}` }];
  for (const [slot, label] of DROP_SLOTS) items.push({ label, disabled: !viewer.loaded, onClick: () => openTexDialog(slot as MapSlot) });
  openMenu(pos, items, { width: 280 });
}
async function openTexDialog(to: MapSlot | 'custom') {
  texTarget = to;
  if (platform.pickFiles) {
    const p = await platform.pickFiles(IMAGE_EXTS);
    if (p) useTexFile({ name: p.split(/[\\/]/).pop()!, url: platform.fileUrl(p) }, p);
  } else $('tex-input').click();
}
function useTexFile(src: Source, path: string | null) {
  if (texTarget === 'custom') { openSource(src, path, !viewer.loaded); return; }
  if (viewer.texMode !== TexMode.Material) { viewer.setTexMode(TexMode.Material); saveActive(); }
  assignTexture(src, texTarget);
}
$('tex-input').onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) useTexFile({ name: f.name, url: URL.createObjectURL(f) }, null);
  (e.target as HTMLInputElement).value = '';
};

// browser drag & drop (Tauri delivers native paths through platform.onDrop)
const drop = $('drop');
window.addEventListener('dragover', (e) => { e.preventDefault(); drop.hidden = false; highlightSlot(e.clientX, e.clientY); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) { drop.hidden = true; highlightSlot(null); } });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.hidden = true;
  highlightSlot(null);
  const dt = e.dataTransfer;
  if (!dt?.files.length) return;
  const pos = { x: e.clientX, y: e.clientY };
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  if (entries.some((x) => x.isDirectory)) filesOf(entries).then((f) => openFileList(f, pos));
  else openFileList([...dt.files], pos);
});
/** Every file in the dropped files and folders (folders recursively), so a .gltf finds its .bin and textures. */
async function filesOf(entries: FileSystemEntry[]): Promise<File[]> {
  const out: File[] = [];
  const walk = async (en: FileSystemEntry): Promise<void> => {
    if (en.isFile) out.push(await new Promise<File>((res, rej) => (en as FileSystemFileEntry).file(res, rej)));
    else if (en.isDirectory) {
      const rd = (en as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => rd.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c);
      }
    }
  };
  for (const en of entries) await walk(en);
  return out;
}
window.addEventListener('vite:preloadError', () => {
  // A new version was published while this page was open: its old code chunks are gone.
  if (!sessionStorage.getItem('h3.reloaded')) { sessionStorage.setItem('h3.reloaded', '1'); location.reload(); }
});
platform.onDrop?.((paths, hovering, pos) => {
  drop.hidden = !hovering;
  if (hovering || !paths.length) { highlightSlot(null); return; }
  const model = paths.find((p) => MODEL_EXTS.includes(extOf(p)));
  const images = paths.filter((p) => IMAGE_EXTS.includes(extOf(p)));
  if (model) {
    openPath(model);
    if (images.length && paths.length === 2) openPath(images[0]);
    return;
  }
  if (images.length) {
    const name = images[0].split(/[\\/]/).pop()!;
    if (pos) dropImage({ name, url: platform.fileUrl(images[0]) }, pos);
    else openPath(images[0]);
  }
});

// ------------------------------------------------------------------ textures into material slots
const DROP_SLOTS: [MapSlot | 'preview', string][] = [
  ['map', 'Base color'], ['normalMap', 'Normal'], ['roughnessMap', 'Roughness'], ['metalnessMap', 'Metallic'],
  ['aoMap', 'Ambient occlusion'], ['emissiveMap', 'Emissive'], ['alphaMap', 'Opacity'], ['bumpMap', 'Bump / height'],
];
function guessSlot(name: string): MapSlot | null {
  const n = name.toLowerCase().replace(/\.[^.]+$/, '');
  const has = (...k: string[]) => k.some((x) => new RegExp(`(^|[_\\-. ])${x}($|[_\\-. 0-9])`).test(n));
  if (has('n', 'nrm', 'normal', 'norm', 'normalmap')) return 'normalMap';
  if (has('bc', 'basecolor', 'albedo', 'diffuse', 'diff', 'col', 'color', 'd')) return 'map';
  if (has('r', 'rough', 'roughness')) return 'roughnessMap';
  if (has('m', 'metal', 'metallic', 'metalness')) return 'metalnessMap';
  if (has('ao', 'occlusion', 'ambientocclusion')) return 'aoMap';
  if (has('e', 'emissive', 'emission', 'emit')) return 'emissiveMap';
  if (has('a', 'alpha', 'opacity', 'mask')) return 'alphaMap';
  if (has('h', 'height', 'bump', 'disp')) return 'bumpMap';
  return null;
}
function askSlot(src: Source, pos: { x: number; y: number }) {
  const target = viewer.selObject ? `“${viewer.selObject.name || 'selection'}”` : 'all materials';
  const guess = guessSlot(src.name);
  const items: MenuItem[] = [{ head: `${src.name} → ${target}` }];
  for (const [slot, label] of DROP_SLOTS) items.push({ label, key: slot === guess ? 'from name' : undefined, onClick: () => assignTexture(src, slot as MapSlot) });
  items.push({ sep: true }, { label: 'Preview only (Custom mode)', icon: 'm_custom', onClick: () => openSource(src) },
    { label: 'Use as environment', icon: 'hdri', disabled: !['hdr', 'exr'].includes(extOf(src.name)), onClick: () => useHdri(src.name, src.url) });
  openMenu(pos, items, { width: 280 });
}
async function assignTexture(src: Source, slot: MapSlot, only?: THREE.Material[]) {
  try {
    // glTF materials sample textures V-down; everything else V-up
    const t = await loadTexture(src, viewer.renderer, !viewer.loaded?.flipV);
    const n = viewer.assignMap(t, slot, only);
    toast(`${SLOT_LABEL[slot] ?? slot}: ${src.name} → ${n} material${n === 1 ? '' : 's'}`, true);
  } catch (e: any) {
    toast(`Cannot open ${src.name}: ${e?.message ?? e}`);
  }
}
let locateTarget: { mat: THREE.Material; slot: string } | null = null;
async function locateTexture(mat: THREE.Material, slot: string) {
  if (platform.pickFiles) {
    const p = await platform.pickFiles(IMAGE_EXTS);
    if (p) assignTexture({ name: p.split(/[\\/]/).pop()!, url: platform.fileUrl(p) }, slot as MapSlot, [mat]);
  } else {
    locateTarget = { mat, slot };
    $('locate-input').click();
  }
}
{
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.id = 'locate-input';
  inp.accept = 'image/*,.tga,.dds,.ktx2,.tif,.tiff,.exr,.hdr';
  inp.hidden = true;
  inp.onchange = () => {
    const f = inp.files?.[0];
    if (f && locateTarget) assignTexture({ name: f.name, url: URL.createObjectURL(f) }, locateTarget.slot as MapSlot, [locateTarget.mat]);
    inp.value = '';
  };
  document.body.appendChild(inp);
}

// ------------------------------------------------------------------ environment
async function useHdri(name: string, url: string) {
  try {
    await viewer.setCustomEnvironment(name, url);
    ui.customEnv = name;
    if (ui.bg === 'dark' || ui.bg === 'grey') { ui.bg = 'blur'; viewer.setBackground('blur'); }
    toast(`Environment: ${name}`, true);
  } catch (e: any) {
    toast(`Cannot open ${name}: ${e?.message ?? e}`);
  }
  refresh();
}
async function pickHdri() {
  if (platform.pickFiles) {
    const p = await platform.pickFiles(['hdr', 'exr']);
    if (p) useHdri(p.split(/[\\/]/).pop()!, platform.fileUrl(p));
  } else $('hdri-input').click();
}
$('hdri-input').onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) useHdri(f.name, URL.createObjectURL(f));
};

// ------------------------------------------------------------------ app hooks for the UI modules
function setInspect(k: 'seams' | 'issues' | 'normals' | 'tangents' | 'skeleton', v: boolean) {
  // let the header repaint before the (synchronous) UV analysis
  setTimeout(() => { viewer.setInspect(k, v); refresh(); }, 0);
}
function setTexMode(m: number) {
  if (m === TexMode.User && !viewer.userTex) { pickTexture(); return; }
  viewer.setTexMode(m);
  saveActive();
}
function setView(v: ViewMode) {
  if (v === 'uv' && viewer.loaded && !viewer.uvChannels.length) { toast('UV view unavailable: this file has no UV coordinates'); return; }
  if (v === 'model' && !viewer.loaded) return;
  viewer.setView(v);
  saveActive();
  renderTabs();
}
function setAO(m: 'off' | 'ssao' | 'rt') { viewer.setAO(m); refresh(); }
function showInspTab(t: InspTab) {
  ui.inspTab = t;
  if (layout.inspDrawer) { layout.drawer = 'insp'; applyLayout(); }
  else if (!layout.insp) { layout.insp = true; applyLayout(); }
  renderInspector();
}
Object.assign(app, {
  viewer, tree, active: () => active, refresh, pickTexture, pickHdri,
  useHdriPreset: async (id: string) => { await viewer.setEnvironment(id); refresh(); },
  setInspect, setTexMode, setView, setAO, showInspTab, locateTexture,
  setGrid: (v: boolean) => { ui.grid = v; viewer.setShowGrid(v); refresh(); },
  setGizmo: (v: boolean) => { ui.gizmo = v; $('nav').hidden = !v || viewer.view === 'uv'; refresh(); },
  setNearest: (v: boolean) => { viewer.setNearest(v); refresh(); },
  setUnits: (u: number) => { viewer.units = u; saveActive(); refresh(); },
  setDispUnits: (u: number) => { viewer.dispUnits = u; saveActive(); refresh(); },
  setTexRes: (r: number) => { viewer.texRes = r; refresh(); },
  setOrtho: (v: boolean) => { viewer.setOrtho(v); paintProj(); toast(v ? 'Orthographic' : 'Perspective', true); },
  openSettings: (s?: Parameters<typeof toggleSettings>[0]) => toggleSettings(s),
});

// ------------------------------------------------------------------ layout: panels, drawers, splitters
const layout = {
  scene: true, insp: true, // docked panels shown (user toggles)
  sceneDrawer: false, inspDrawer: false, // the window is too narrow to dock them
  drawer: null as null | 'scene' | 'insp', // open drawer
  hidden: false, // H
};
{
  const sv = JSON.parse(localStorage.getItem('h3.layout') ?? '{}');
  if (typeof sv.scene === 'boolean') layout.scene = sv.scene;
  if (typeof sv.insp === 'boolean') layout.insp = sv.insp;
  if (sv.sw) document.documentElement.style.setProperty('--scene-w', sv.sw + 'px');
  if (sv.iw) document.documentElement.style.setProperty('--insp-w', sv.iw + 'px');
}
const saveLayout = () => localStorage.setItem('h3.layout', JSON.stringify({
  scene: layout.scene, insp: layout.insp,
  sw: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scene-w')) || undefined,
  iw: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--insp-w')) || undefined,
}));

function applyLayout() {
  const w = window.innerWidth;
  layout.inspDrawer = w < 1200;
  layout.sceneDrawer = w < 900;
  const start = !docs.length;
  const scene = $('scene'), insp = $('insp');
  const sceneOn = !start && !layout.hidden && active?.kind !== 'image' && (layout.sceneDrawer ? layout.drawer === 'scene' : layout.scene);
  const inspOn = !start && !layout.hidden && (layout.inspDrawer ? layout.drawer === 'insp' : layout.insp);
  scene.hidden = !sceneOn;
  insp.hidden = !inspOn;
  scene.classList.toggle('drawer', layout.sceneDrawer);
  insp.classList.toggle('drawer', layout.inspDrawer);
  // drawers float inside the viewport area
  const vp = $('vp');
  if (layout.sceneDrawer && scene.parentElement !== vp) vp.appendChild(scene);
  if (!layout.sceneDrawer && scene.parentElement !== $('mid')) $('mid').prepend(scene);
  if (layout.inspDrawer && insp.parentElement !== vp) vp.appendChild(insp);
  if (!layout.inspDrawer && insp.parentElement !== $('mid')) $('mid').appendChild(insp);
  $('app').classList.toggle('rdrawer-open', layout.inspDrawer && inspOn);
  insp.classList.toggle('narrow', insp.getBoundingClientRect().width < 270);
  $('btn-scene').classList.toggle('on', sceneOn);
  $('btn-insp').classList.toggle('on', inspOn);
  ($('btn-scene') as HTMLButtonElement).disabled = start || active?.kind === 'image';
  ($('btn-insp') as HTMLButtonElement).disabled = start;
}
function togglePanel(p: 'scene' | 'insp') {
  layout.hidden = false;
  const drawerMode = p === 'scene' ? layout.sceneDrawer : layout.inspDrawer;
  if (drawerMode) layout.drawer = layout.drawer === p ? null : p;
  else layout[p] = !layout[p];
  applyLayout();
  saveLayout();
}
$('btn-scene').onclick = () => togglePanel('scene');
$('btn-insp').onclick = () => togglePanel('insp');

function splitter(id: string, varName: string, min: number, max: number, sign: 1 | -1) {
  const s = $(id);
  s.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    s.setPointerCapture(e.pointerId);
    s.classList.add('drag-on');
    const w0 = s.parentElement!.getBoundingClientRect().width, x0 = e.clientX;
    const mv = (ev: PointerEvent) => {
      const w = Math.max(min, Math.min(max, w0 + sign * (ev.clientX - x0)));
      document.documentElement.style.setProperty(varName, w + 'px');
      $('insp').classList.toggle('narrow', $('insp').getBoundingClientRect().width < 270);
    };
    const up = () => { s.classList.remove('drag-on'); s.removeEventListener('pointermove', mv); s.removeEventListener('pointerup', up); saveLayout(); fitTabs(); renderHeader(); };
    s.addEventListener('pointermove', mv);
    s.addEventListener('pointerup', up);
  });
}
splitter('split-l', '--scene-w', 200, 400, 1);
splitter('split-r', '--insp-w', 240, 420, -1);

// ------------------------------------------------------------------ viewport states: start, loading, error
let stateKey = '';
function renderState() {
  const box = $('state');
  const d = active;
  const key = !docs.length ? 'start:' + recent().length : d && d.status !== 'ready' ? d.status + d.id : '';
  $('imginfo').hidden = !(d?.kind === 'image' && d.status === 'ready');
  if (d?.kind === 'image' && d.tex) {
    const i: any = d.tex.image;
    ($('imginfo').firstElementChild as HTMLElement).textContent = `${i?.width ?? '?'} × ${i?.height ?? '?'} · tile 1001`;
  }
  if (key === stateKey) return;
  stateKey = key;
  box.innerHTML = '';
  if (!docs.length) box.appendChild(startScreen());
  else if (d?.status === 'loading') box.appendChild(loadingCard(d));
  else if (d?.status === 'error') box.appendChild(errorCard(d));
}

function startScreen() {
  const s = el('div', 'start');
  const list = recent().slice(0, 5);
  s.innerHTML = `<div class="dz">${ic('drop')}<div class="big">Drop a model or a texture</div>` +
    `<div class="sm">or <button class="btn" id="st-open">${ic('open')}Open…</button><span class="kbd">Ctrl+O</span></div>` +
    `<div class="xs">Drop a model together with its textures to apply them</div></div>` +
    (list.length ? `<div class="blk"><div class="bh"><span>Recent</span><button class="lnk" id="st-clear">Clear list</button></div><div id="st-recent"></div></div>` : '') +
    `<div class="blk"><div class="grid2"><div><div class="fh">Formats</div>` +
    `<div class="fl">glTF · GLB · FBX · OBJ · USD · USDZ · STL · PLY · DAE · 3DS · 3MF · STEP · IGES · BREP · 3DM · splats + Assimp formats</div>` +
    `<div class="fl muted" style="margin-top:6px">PNG · JPG · WEBP · AVIF · TGA · TIFF · DDS · KTX2 · HDR · EXR</div></div>` +
    `<div><div class="fh">Keys</div>` + [['U', 'Model ↔ UV'], ['1–8', 'Texture modes'], ['F', 'Frame all'], ['O', 'AO off / SSAO / RTAO'], ['← →', 'Next file in folder'], ['H', 'Hide panels'], ['I', 'Isolate'], ['F1', 'All shortcuts']]
      .map(([k, t]) => `<div class="kr"><span class="kbd">${k}</span>${t}</div>`).join('') + `</div></div></div>`;
  (s.querySelector('#st-open') as HTMLElement).onclick = pickOpen;
  const rc = s.querySelector('#st-recent');
  if (rc) {
    for (const r of list) {
      const can = !!r.path && platform.isDesktop;
      const th = thumbOf(thumbKey(r));
      const b = el('button', 'rc' + (can ? '' : ' x'), (th ? `<img class="rth" src="${th}" alt="">` : ic(IMAGE_EXTS.includes(extOf(r.name)) ? 'image' : 'file3d')) +
        `<div style="flex:1;min-width:0"><div class="n"></div><div class="p m"></div></div><span class="w">${ago(r.t)}</span>`);
      (b.querySelector('.n') as HTMLElement).textContent = r.name;
      (b.querySelector('.p') as HTMLElement).textContent = r.path ? r.path.replace(/[\\/][^\\/]*$/, '') : 'drop the file again to open it in the browser';
      if (can) b.onclick = () => openPath(r.path!);
      rc.appendChild(b);
    }
    (s.querySelector('#st-clear') as HTMLElement).onclick = () => { clearRecent(); stateKey = ''; renderState(); };
  }
  return s;
}

function loadingCard(d: Doc) {
  const w = el('div');
  w.appendChild(el('div', 'topline'));
  const c = el('section', 'card center-card load-card');
  c.setAttribute('aria-label', 'Loading');
  c.innerHTML = `<div class="ttl"></div><div class="sub m"></div><div class="pbar"><div></div></div>` +
    `<div class="stp">${ic('spin', 'spin')}<span>Reading and importing</span><span class="v" id="ld-t">0.0 s</span></div>` +
    `<div class="stp wait"><span class="dot"></span><span>Preparing the scene</span><span class="v"></span></div>` +
    `<div style="display:flex;align-items:center;gap:8px;margin-top:12px"><span style="font-size:11px;color:var(--h3d-text-3)">Other tabs stay usable</span>` +
    `<button class="btn" style="margin-left:auto" id="ld-cancel">Cancel<span class="kbd" style="margin-left:2px">Esc</span></button></div>`;
  (c.querySelector('.ttl') as HTMLElement).textContent = 'Loading ' + d.name;
  (c.querySelector('.sub') as HTMLElement).textContent = d.path ? d.path.replace(/[\\/][^\\/]*$/, '') : d.kind === 'image' ? 'texture' : 'model';
  (c.querySelector('#ld-cancel') as HTMLElement).onclick = () => closeDoc(d);
  w.appendChild(c);
  return w;
}

function errorCard(d: Doc) {
  const c = el('section', 'card center-card err-card');
  c.setAttribute('aria-label', 'Error');
  c.innerHTML = `<div style="display:flex;gap:10px">${ic('err', 'big')}<div style="flex:1;min-width:0"><div class="ttl"></div><div class="msg"></div></div></div>` +
    `<pre></pre><div class="acts"><button class="btn" data-a="copy">${ic('copy')}Copy details</button><button class="btn" data-a="open">${ic('open')}Open another…</button>` +
    `<button class="btn" data-a="close" style="margin-left:auto">Close tab<span class="kbd" style="margin-left:2px">Ctrl+W</span></button></div>`;
  (c.querySelector('.ttl') as HTMLElement).textContent = 'Cannot open ' + d.name;
  (c.querySelector('.msg') as HTMLElement).textContent = d.error?.message ?? '';
  (c.querySelector('pre') as HTMLElement).textContent = d.error?.detail ?? '';
  c.querySelectorAll<HTMLElement>('[data-a]').forEach((b) => (b.onclick = () => {
    if (b.dataset.a === 'copy') navigator.clipboard.writeText(`${d.path ?? d.name}\n${d.error?.detail ?? ''}`).then(() => toast('Details copied', true));
    else if (b.dataset.a === 'open') pickOpen();
    else closeDoc(d);
  }));
  return c;
}

// ------------------------------------------------------------------ help
function toggleHelp() {
  const ex = document.getElementById('help');
  if (ex) { ex.remove(); return; }
  const c = el('section', 'card center-card help');
  c.id = 'help';
  const keys: [string, string][] = [
    ['Ctrl+O', 'Open file'], ['Ctrl+W', 'Close tab'], ['Ctrl+Tab', 'Next tab'], ['← → PgUp PgDn', 'Previous / next file in folder'],
    ['M / U', 'Model / UV view'], ['1–8', 'Texture modes'], ['Shift+Z', 'See-through wireframe'], ['W', 'Wireframe on model'], ['X', 'Clay ghost mode'],
    ['V', 'Faces in UV view'], ['N', 'Pixelated texture filtering'], ['O', 'AO off / SSAO / RTAO'], ['G', 'Floor grid'],
    ['F / Home', 'Frame all'], ['Numpad 1 3 7', 'Front / right / top (Ctrl: opposite)'], ['Numpad 2 4 6 8 / 9', 'Orbit 15° / other side'], ['Numpad 5', 'Perspective / orthographic'], ['Numpad + −', 'Zoom'], ['Numpad .', 'Frame selection'], ['I / Shift+I', 'Isolate / show all'],
    ['Esc', 'Deselect, close menu'], ['H', 'Hide panels'], ['Ctrl+F', 'Filter objects'], ['Space', 'Play / pause'],
    [', .', 'Previous / next frame'], ['Shift+, Shift+.', 'First / last frame'], ['L', 'Loop animation'], ['Ctrl+= Ctrl+− Ctrl+0', 'UI scale'],
    ['LMB / MMB', 'Orbit'], ['Shift+MMB', 'Pan'], ['Wheel / Ctrl+MMB', 'Zoom'], ['F1', 'This list'], ['Ctrl+,', 'Settings'],
  ];
  c.innerHTML = `<h3>Keyboard shortcuts<button class="b" ${tipAttr('Close', 'Esc')}>${ic('x')}</button></h3><div class="cols">` +
    keys.map(([k, t]) => `<div class="kr"><span class="kbd">${esc(k)}</span>${esc(t)}</div>`).join('') + '</div>';
  (c.querySelector('h3 .b') as HTMLElement).onclick = () => c.remove();
  $('vp').appendChild(c);
}
$('btn-help').onclick = toggleHelp;
$('btn-settings').onclick = () => toggleSettings();

// ------------------------------------------------------------------ status bar
function renderStatus() {
  const d = active, l = viewer.loaded;
  $('st-hover').innerHTML = hover.text() || (viewer.playing ? `<span class="k3">Playing</span> ${esc(viewer.action?.getClip().name ?? '')}` : '');
  let stats = '', file = '', units = '';
  if (l && d) {
    let tris = 0;
    const mats = new Set<THREE.Material>(), texs = new Set<THREE.Texture>();
    for (const m of viewer.meshes) {
      const g = m.geometry;
      tris += (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        mats.add(mat);
        for (const k in mat) { const t = (mat as any)[k]; if (t?.isTexture) texs.add(t); }
      }
    }
    stats = `${fmtInt(viewer.meshes.length)} objects · ${fmtInt(tris)} tris · ${mats.size} materials · ${texs.size} textures`;
    units = unitName(viewer.units);
  }
  if (d?.status === 'ready') file = [extOf(d.name).toUpperCase(), d.size ? fmtBytes(d.size) : '', d.loadTime !== undefined ? d.loadTime.toFixed(2) + ' s' : ''].filter(Boolean).join(' · ');
  if (d?.kind === 'image' && d.tex) { const i: any = d.tex.image; stats = `${i?.width ?? '?'} × ${i?.height ?? '?'}`; }
  const set = (id: string, txt: string, sep: string) => { $(id).textContent = txt; $(id).hidden = !txt; $(sep).hidden = !txt; };
  set('st-stats', stats, 'st-v1');
  set('st-file', file, 'st-v2');
  set('st-units', units, 'st-v3');
  // drop right-side items when the bar is too narrow: units, then file, then stats
  const st = $('status');
  for (const [id, sep] of [['st-units', 'st-v3'], ['st-file', 'st-v2'], ['st-stats', 'st-v1']]) {
    if (st.scrollWidth <= st.clientWidth + 1) break;
    $(id).hidden = true; $(sep).hidden = true;
  }
}
function renderFocus() {
  const f = $('st-focus');
  const a = document.activeElement as HTMLElement | null;
  const typing = a && a.tagName === 'INPUT' && (a as HTMLInputElement).type === 'text';
  f.className = 'foc' + (typing ? ' t' : '');
  f.innerHTML = ic('kbd') + `<span>${typing ? 'Typing in Filter · Esc' : 'Viewport'}</span>`;
  f.title = typing ? 'Keys go to the text field. Esc or a click in the viewport returns them.' : 'Single-key shortcuts go to the viewport';
}
document.addEventListener('focusin', renderFocus);
document.addEventListener('focusout', () => setTimeout(renderFocus, 0));

// ------------------------------------------------------------------ focus rule: controls never keep keyboard focus
document.addEventListener('mousedown', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('button, .mi, .opt, .tab, .itab')) e.preventDefault();
}, true);
document.addEventListener('pointerdown', (e) => {
  if ((e.target as HTMLElement).classList?.contains('rng')) ui.sliding = true;
  else if ((e.target as HTMLElement) === viewer.renderer.domElement) {
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body) a.blur();
  }
}, true);
document.addEventListener('pointerup', () => {
  const a = document.activeElement as HTMLElement | null;
  if (a?.classList.contains('rng')) a.blur();
  if (ui.sliding) { ui.sliding = false; }
}, true);

// ------------------------------------------------------------------ scene panel header
const filter = $<HTMLInputElement>('filter');
filter.oninput = () => tree.setFilter(filter.value);
filter.onkeydown = (e) => {
  if (e.key === 'Escape') { filter.value = ''; tree.setFilter(''); filter.blur(); e.stopPropagation(); }
  if (e.key === 'Enter') filter.blur();
};
$('btn-isolate').onclick = () => tree.isolateSelected();
$('btn-showall').onclick = () => tree.showAll();
$('btn-collapse').onclick = () => tree.collapseAll();

// ------------------------------------------------------------------ window buttons (desktop: no native frame)
if (platform.win) {
  for (const id of ['wc-sep', 'wc-min', 'wc-max', 'wc-close']) $(id).hidden = false;
  $('wc-min').onclick = () => platform.win!.minimize();
  $('wc-max').onclick = () => platform.win!.toggleMaximize();
  $('wc-close').onclick = () => { saveActive(); platform.win!.close(); };
  platform.win.onResize((max) => {
    $('wc-max').innerHTML = ic(max ? 'wrestore' : 'wmax');
    $('wc-max').setAttribute('aria-label', max ? 'Restore' : 'Maximize');
  });
  $('drag').addEventListener('dblclick', () => platform.win!.toggleMaximize());
}

// ------------------------------------------------------------------ UI scale (Ctrl+= / Ctrl+- / Ctrl+0)
let zoom = +(localStorage.getItem('h3.zoom') ?? 1) || 1;
function applyZoom(k: number) {
  if (!platform.setZoom) return;
  const cap = Math.min(2, screen.availWidth / 640, screen.availHeight / 400);
  zoom = Math.round(Math.max(0.8, Math.min(cap, k)) * 10) / 10;
  platform.setZoom(zoom);
  localStorage.setItem('h3.zoom', String(zoom));
  toast(`UI scale ${Math.round(zoom * 100)} %`, true);
}
if (platform.setZoom && zoom !== 1) platform.setZoom(zoom);
initSettings({ getZoom: () => zoom, setZoom: platform.setZoom ? applyZoom : null, showKeys: () => { if (!document.getElementById('help')) toggleHelp(); } });

// ------------------------------------------------------------------ refresh
function refreshPanels() {
  renderHeader();
  renderInspector();
  renderLegends();
  renderStatus();
}
let lastLoaded: unknown = null;
function refresh() {
  applyLayout();
  renderState();
  if (viewer.loaded !== lastLoaded) { lastLoaded = viewer.loaded; renderAnimBar(); }
  $('nav').hidden = !ui.gizmo || viewer.view === 'uv' || !viewer.loaded;
  refreshPanels();
  renderAnimBar();
}
let refreshQueued = false;
viewer.onChange = () => {
  // many setters call onChange in a row: refresh once per frame
  if (refreshQueued) return;
  refreshQueued = true;
  requestAnimationFrame(() => { refreshQueued = false; refresh(); renderTabs(); });
};

window.addEventListener('resize', () => { applyLayout(); fitTabs(); refreshPanels(); paintTicks(); });
new ResizeObserver(() => { renderHeader(); renderLegends(); paintTicks(); }).observe($('vp'));

initNav(() => saveActive());
initHover(() => renderStatus());

// FPS indicator (Settings > Viewport): frames actually drawn; the viewport renders only on change
let fpsT = performance.now(), fpsN = 0, fpsMs = 0;
// which GPU the WebView really uses (hybrid laptops may hand WebView2 the integrated one)
const gpuName = (() => {
  const gl = viewer.renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  return raw.replace(/^ANGLE \([^,]*,\s*/, '').split(/ \(0x| Direct3D|, /)[0].trim();
})();
function updateFps() {
  const box = $('fps');
  box.hidden = !prefs.fps || !viewer.loaded && active?.kind !== 'image';
  const now = performance.now();
  if (now - fpsT < 500) return;
  const n = viewer.renderCount - fpsN, ms = viewer.renderMs - fpsMs, dt = (now - fpsT) / 1000;
  fpsT = now; fpsN = viewer.renderCount; fpsMs = viewer.renderMs;
  if (box.hidden) return;
  box.innerHTML = n ? `<b>${Math.round(n / dt)}</b> fps<span class="muted"> · ${(ms / n).toFixed(1)} ms</span>` : `<b>idle</b><span class="muted"> · renders on change</span>`;
  box.innerHTML += `<div class="muted">${gpuName.replace(/[<&]/g, '')}</div>`;
}

function frameLoop() {
  updateFps();
  if (viewer.loaded && viewer.view === 'model' && ui.gizmo) paintGizmo();
  updateAO();
  updateAnimBar();
  if (active?.status === 'loading') {
    const t = document.getElementById('ld-t');
    if (t) t.textContent = ((performance.now() - active.t0) / 1000).toFixed(1) + ' s';
  }
  requestAnimationFrame(frameLoop);
}
frameLoop();

// click (without dragging) in the viewport: select the mesh under the cursor, or deselect on empty space
{
  const cv = viewer.renderer.domElement;
  let down: { x: number; y: number } | null = null;
  cv.addEventListener('pointerdown', (e) => {
    down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    if (layout.drawer) { layout.drawer = null; applyLayout(); }
  });
  cv.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
    down = null;
    if (!viewer.loaded) return;
    const r = cv.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const hit = viewer.pick(ndc);
    tree.select(hit ? hit.mesh : null, true);
  });
}

// no browser context menu (Back, Refresh, Save as, Print…); text fields keep theirs for copy/paste
window.addEventListener('contextmenu', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('input, textarea')) return;
  e.preventDefault();
});

// ------------------------------------------------------------------ hotkeys
const AO_MODES = ['off', 'ssao', 'rt'] as const;
window.addEventListener('keydown', (e) => {
  const tgt = e.target as HTMLElement;
  if (tgt.tagName === 'INPUT' && (tgt as HTMLInputElement).type === 'text') return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === 'o') { e.preventDefault(); pickOpen(); return; }
  if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); return; }
  if (e.ctrlKey && k === 'w') { e.preventDefault(); if (active) closeDoc(active); return; }
  // desktop: F5 refreshes the current tab instead of reloading the whole window
  if (platform.isDesktop && (e.key === 'F5' || (e.ctrlKey && k === 'r'))) { e.preventDefault(); if (active) reloadDoc(active); return; }
  if (e.ctrlKey && k === 'f') {
    e.preventDefault();
    if (layout.sceneDrawer) { layout.drawer = 'scene'; } else layout.scene = true;
    layout.hidden = false;
    applyLayout();
    filter.focus();
    filter.select();
    return;
  }
  if (e.ctrlKey && platform.setZoom && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
    e.preventDefault();
    applyZoom(e.key === '0' ? 1 : zoom + (e.key === '-' ? -0.1 : 0.1));
    return;
  }
  if (e.key === 'F1') { e.preventDefault(); toggleHelp(); return; }
  if (e.ctrlKey && e.key === ',') { e.preventDefault(); toggleSettings(); return; }
  if (e.key === 'Escape') {
    if (closeMenu()) return;
    if (settingsOpen()) { closeSettings(); return; }
    const help = document.getElementById('help');
    if (help) { help.remove(); return; }
    if (active?.status === 'loading') { closeDoc(active); return; }
    if (layout.drawer) { layout.drawer = null; applyLayout(); return; }
    tree.select(null);
    return;
  }
  if (menuOpen()) return;
  const np: Record<string, [number, number, number]> = { Numpad1: [0, 0, 1], Numpad3: [1, 0, 0], Numpad7: [0, 1, 0] };
  if (np[e.code]) {
    const d = np[e.code], s = e.ctrlKey ? -1 : 1;
    viewer.viewAxis(new THREE.Vector3(d[0] * s, d[1] * s, d[2] * s));
    e.preventDefault();
    return;
  }
  if (e.code === 'NumpadDecimal') { if (viewer.selObject) viewer.frameObject(viewer.selObject); else viewer.frame(); e.preventDefault(); return; }
  // the numpad is for the camera only (Blender-style): orbit in 15° steps, 9 = opposite side, +/- zoom
  const orb: Record<string, [number, number]> = { Numpad4: [-1, 0], Numpad6: [1, 0], Numpad8: [0, -1], Numpad2: [0, 1] };
  if (orb[e.code]) { viewer.orbitStep(orb[e.code][0] * 15, orb[e.code][1] * 15); e.preventDefault(); return; }
  if (e.code === 'Numpad5') { app.setOrtho(!viewer.ortho); e.preventDefault(); return; }
  if (e.code === 'Numpad9') { viewer.orbitStep(180, 0); e.preventDefault(); return; }
  if (e.code === 'NumpadAdd' || e.code === 'NumpadSubtract') { viewer.zoomBy(e.code === 'NumpadAdd' ? -40 : 40); e.preventDefault(); return; }
  if (e.code.startsWith('Numpad')) return;
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.code === 'Comma') { if (e.shiftKey) anim.first(); else anim.prev(); e.preventDefault(); return; }
  if (e.code === 'Period') { if (e.shiftKey) anim.last(); else anim.next(); e.preventDefault(); return; }
  if (k === 'z' && e.shiftKey) { viewer.setWireDisplay(!viewer.wireDisplay); e.preventDefault(); return; }
  if (e.key === 'Home') { viewer.frame(); e.preventDefault(); return; }
  if (k === 'u') setView(viewer.view === 'uv' ? 'model' : 'uv');
  else if (k === 'm') setView('model');
  else if (k === 'n') app.setNearest(!viewer.nearest);
  else if (k === 'o') setAO(AO_MODES[(AO_MODES.indexOf(viewer.aoMode) + 1) % AO_MODES.length]);
  else if (k === 'v') { viewer.setUVFaces(!viewer.uvFaces); refresh(); }
  else if (k === 'f') viewer.frame();
  else if (k === 'w') { if (viewer.view === 'model') { viewer.setWire(!viewer.wireOnModel, viewer.wireInUV); refresh(); } }
  else if (k === 'g') app.setGrid(!ui.grid);
  else if (k === 'x') { if (viewer.texMode === TexMode.Clay && viewer.view === 'model') { viewer.setClayGhost(!viewer.clayGhost); refresh(); } }
  else if (k === 'l') { if (viewer.action) viewer.setLoop(!viewer.loop); }
  else if (k === 'h') { layout.hidden = !layout.hidden; if (layout.hidden) layout.drawer = null; applyLayout(); $('legs').hidden = layout.hidden; }
  else if (k === 'i') { if (e.shiftKey) tree.showAll(); else tree.isolateSelected(); }
  else if (k === ' ') { e.preventDefault(); viewer.togglePlay(); }
  else if (/^Digit[1-8]$/.test(e.code)) {
    const m = MODES[+e.code.slice(5) - 1][0];
    setTexMode(m);
  } else if (!e.altKey && !e.ctrlKey && (k === 'arrowright' || k === 'pagedown')) step(1);
  else if (!e.altKey && !e.ctrlKey && (k === 'arrowleft' || k === 'pageup')) step(-1);
  else return;
  e.preventDefault();
});

// ------------------------------------------------------------------ startup
applyPrefs();
renderFocus();
renderTabs();
refresh();
platform.onOpenFile?.((p) => openPath(p));
platform.initialFile?.().then((p) => { if (p) openPath(p); });
const qs = new URLSearchParams(location.search).get('model');
if (qs) openSource({ name: qs.split('/').pop()!, url: qs });

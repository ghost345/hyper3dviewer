import * as THREE from 'three';
import { Viewer, HDRIS, type ViewMode } from './viewer';
import { loadModel, loadTexture, MODEL_EXTS, IMAGE_EXTS, extOf, type Source } from './loaders';
import { TexMode } from './shaderPatch';
import { platform } from './platform';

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
const fmtInt = (n: number) => n.toLocaleString('ru-RU');

// ------------------------------------------------------------------ opening files
let currentPath: string | null = null;

export async function openSource(src: Source, path: string | null = null) {
  const ext = extOf(src.name);
  try {
    if (IMAGE_EXTS.includes(ext)) {
      busy('Текстура…');
      const t = await loadTexture(src, viewer.renderer);
      viewer.setUserTexture(t);
      if (viewer.texMode === TexMode.Material || !viewer.loaded) setTexMode(TexMode.User);
      if (!viewer.loaded) setView('plane');
    } else {
      busy('Загрузка ' + src.name + '…');
      const t0 = performance.now();
      const l = await loadModel(src, viewer.renderer);
      viewer.units = l.unitHint ?? 1;
      units.value = String(viewer.units);
      viewer.setModel(l);
      currentPath = path;
      $('file-name').textContent = src.name;
      document.title = src.name + ' — Hyper3DViewer';
      toast(`${src.name}: ${((performance.now() - t0) / 1000).toFixed(2)} с`, true);
    }
  } catch (e: any) {
    console.error(e);
    toast(`Не удалось открыть ${src.name}: ${e?.message ?? e}`);
  } finally {
    busy(null);
  }
}

function openFileList(files: File[]) {
  if (!files.length) return;
  const map = new Map<string, string>();
  for (const f of files) map.set(f.name.toLowerCase(), URL.createObjectURL(f));
  const model = files.find((f) => MODEL_EXTS.includes(extOf(f.name)) && !['mtl', 'bin'].includes(extOf(f.name)));
  const image = files.find((f) => IMAGE_EXTS.includes(extOf(f.name)));
  const main = model ?? image;
  if (!main) return toast('Формат не поддерживается: ' + files[0].name);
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
  if (e.dataTransfer?.files.length) openFileList([...e.dataTransfer.files]);
});
platform.onDrop?.((paths, hovering) => {
  drop.hidden = !hovering;
  if (hovering || !paths.length) return;
  const model = paths.find((p) => MODEL_EXTS.includes(extOf(p)));
  const images = paths.filter((p) => IMAGE_EXTS.includes(extOf(p)));
  if (model) openPath(model);
  if (images.length && (!model || paths.length === 2)) openPath(images[0]);
});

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
chkWire.onchange = chkWireUV.onchange = () => viewer.setWire(chkWire.checked, chkWireUV.checked);

const units = $<HTMLSelectElement>('units'), texRes = $<HTMLSelectElement>('tex-res');
units.onchange = texRes.onchange = () => { viewer.units = +units.value; viewer.texRes = +texRes.value; renderStats(); };

const hdri = $<HTMLSelectElement>('hdri');
hdri.innerHTML = HDRIS.map((h) => `<option value="${h.id}">${h.name}</option>`).join('');
hdri.onchange = async () => { busy('HDRI…'); try { await viewer.setEnvironment(hdri.value); } finally { busy(null); } };
const bgMode = $<HTMLSelectElement>('bg-mode');
bgMode.onchange = () => viewer.setBackground(bgMode.value);
const exposure = $<HTMLInputElement>('exposure');
exposure.oninput = () => viewer.setExposure(+exposure.value);
const envRot = $<HTMLInputElement>('env-rot');
envRot.oninput = () => viewer.setEnvRotation(+envRot.value);
const chkGrid = $<HTMLInputElement>('chk-grid');
chkGrid.onchange = () => viewer.setShowGrid(chkGrid.checked);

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
    animTime.value = String((t % dur) / dur);
  }
  $('anim-t').textContent = (dur > 0 ? (t % dur) : 0).toFixed(2) + ' с';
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
      `UV  ${m.uv ? m.uv.x.toFixed(3) + ', ' + m.uv.y.toFixed(3) : '-'}   UDIM ${udim}\n` +
      `${fmt(perMeter * viewer.texRes)} px/м @${viewer.texRes}\n` +
      `1 тайл = ${fmt(1 / perMeter)} м\n` +
      `к среднему: ${fmt(m.ratio / (viewer.stats?.median || 1))}×`;
  });
  mq = e;
});
viewer.renderer.domElement.addEventListener('pointerleave', () => (measure.hidden = true));
chkMeasure.onchange = () => { if (!chkMeasure.checked) measure.hidden = true; };

// ------------------------------------------------------------------ panels refresh
function renderStats() {
  const s = viewer.stats;
  const el = $('uv-stats');
  if (!s || !s.total.tris) { el.textContent = viewer.loaded ? 'Нет UV-координат' : ''; return; }
  const u = viewer.units, res = viewer.texRes;
  const line = (st: typeof s.total) => {
    const perM = st.ratio / u;
    return `${fmt(perM * res)} px/м · 1 тайл = ${fmt(1 / perM)} м`;
  };
  const tiles = [...s.total.tiles].sort();
  let txt = `<b>Средняя плотность</b>\n${line(s.total)}\nмедиана ${fmt((s.median / u) * res)} px/м\n` +
    `UDIM: ${tiles.length > 6 ? tiles.slice(0, 6).join(', ') + '…' : tiles.join(', ') || '-'}\n`;
  if (s.meshes.length > 1) {
    txt += '\n<b>По объектам</b>\n';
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
    `Объектов   ${fmtInt(viewer.meshes.length)}\nТреуг.     ${fmtInt(Math.round(tris))}\nВершин     ${fmtInt(verts)}\n` +
    `Материалов ${mats.size}\nТекстур    ${texs.size}\n` + (bones ? `Костей     ${bones}\n` : '') +
    `Анимаций   ${l.clips.length}\nUV-каналов ${viewer.uvChannels.length}\n` +
    `Размер     ${fmt(size.x)} × ${fmt(size.y)} × ${fmt(size.z)}`;
}

let lastLoaded: unknown = null;
viewer.onChange = () => {
  segOn('seg-view', 'view', viewer.view);
  segOn('seg-tex', 'tex', String(viewer.texMode));
  $('anim').hidden = !viewer.loaded?.clips.length;
  animPlay.textContent = viewer.playing ? '❚❚' : '▶';
  if (viewer.loaded !== lastLoaded) {
    lastLoaded = viewer.loaded;
    uvSel.innerHTML = (viewer.uvChannels.length ? viewer.uvChannels : ['uv']).map((n, i) => `<option value="${n}">UV ${i} (${n})</option>`).join('');
    animClip.innerHTML = (viewer.loaded?.clips ?? []).map((c, i) => `<option value="${i}">${c.name || 'Клип ' + (i + 1)}</option>`).join('');
    renderInfo();
  }
  uvSel.value = viewer.uvChannel;
  const t: any = viewer.userTex;
  $('tex-info').textContent = t ? `${t.name} · ${t.image?.width ?? '?'}×${t.image?.height ?? '?'}` : '';
  renderStats();
};
viewer.onChange();

// ------------------------------------------------------------------ hotkeys
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range') return;
  if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); $('btn-open').click(); return; }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const k = e.key.toLowerCase();
  if (k === 'u') setView(viewer.view === 'uv' ? 'model' : 'uv');
  else if (k === 'm') setView('model');
  else if (k === 'p') setView(viewer.view === 'plane' ? 'model' : 'plane');
  else if (k === 'f') viewer.frame();
  else if (k === 'w') { chkWire.checked = !chkWire.checked; viewer.setWire(chkWire.checked, chkWireUV.checked); }
  else if (k === 'g') { chkGrid.checked = !chkGrid.checked; viewer.setShowGrid(chkGrid.checked); }
  else if (k === 'h') { $('side').classList.toggle('hidden'); $('app').classList.toggle('full'); }
  else if (k === ' ') { e.preventDefault(); viewer.togglePlay(); }
  else if (k >= '1' && k <= '7') {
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

import * as THREE from 'three';
import type { Viewer } from './viewer';

/** Scene tree panel: visibility, isolate, selection details (materials, morphs, skeleton). */

const fmtInt = (n: number) => n.toLocaleString('en-US');

function kind(o: THREE.Object3D): string {
  if ((o as THREE.SkinnedMesh).isSkinnedMesh) return 'skin';
  if ((o as THREE.Mesh).isMesh) return 'mesh';
  if ((o as THREE.Points).isPoints) return 'points';
  if ((o as THREE.Line).isLine) return 'line';
  if ((o as THREE.Light).isLight) return 'light';
  if ((o as THREE.Camera).isCamera) return 'cam';
  if ((o as THREE.Bone).isBone) return 'bone';
  return 'group';
}
const ICON: Record<string, string> = { skin: '🦴', mesh: '▲', points: '⁘', line: '╱', light: '💡', cam: '🎥', bone: '·', group: '▸' };

function tris(o: THREE.Object3D): number {
  let n = 0;
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (m.isMesh && !m.userData.h3helper) {
      const g = m.geometry;
      n += (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
    }
  });
  return Math.round(n);
}

const MAP_NAMES: [string, string][] = [
  ['map', 'base'], ['normalMap', 'normal'], ['roughnessMap', 'rough'], ['metalnessMap', 'metal'], ['aoMap', 'ao'],
  ['emissiveMap', 'emiss'], ['alphaMap', 'alpha'], ['bumpMap', 'bump'], ['displacementMap', 'disp'],
  ['specularMap', 'spec'], ['clearcoatMap', 'coat'], ['transmissionMap', 'trans'], ['sheenColorMap', 'sheen'],
];

export class SceneTree {
  private root: THREE.Object3D | null = null;
  private selected: THREE.Object3D | null = null;
  private rows = new Map<THREE.Object3D, HTMLElement>();
  private collapsed = new WeakSet<THREE.Object3D>();

  constructor(private list: HTMLElement, private details: HTMLElement, private viewer: Viewer) {}

  build(root: THREE.Object3D | null) {
    this.root = root;
    this.selected = null;
    this.viewer.select(null);
    this.render();
  }

  render() {
    this.list.innerHTML = '';
    this.rows.clear();
    if (!this.root) { this.details.innerHTML = ''; return; }
    const frag = document.createDocumentFragment();
    let count = 0;
    const walk = (o: THREE.Object3D, depth: number) => {
      if (o.userData.h3helper) return;
      const k = kind(o);
      if (k === 'bone') return; // bones are summarized on the skinned mesh
      if (count++ > 3000) return; // keep huge scenes responsive
      const kids = o.children.filter((c) => !c.userData.h3helper && kind(c) !== 'bone');
      const row = document.createElement('div');
      row.className = 'tr' + (o === this.selected ? ' sel' : '') + (o.visible ? '' : ' off');
      row.style.paddingLeft = 4 + depth * 12 + 'px';
      const caret = kids.length ? (this.collapsed.has(o) ? '▸' : '▾') : '';
      const t = k === 'mesh' || k === 'skin' ? fmtInt(tris(o)) : '';
      row.innerHTML = `<span class="caret">${caret}</span><span class="eye" title="Visibility">${o.visible ? '●' : '○'}</span>` +
        `<span class="ic">${ICON[k]}</span><span class="nm"></span><span class="ct">${t}</span>`;
      (row.querySelector('.nm') as HTMLElement).textContent = o.name || `(${o.type})`;
      row.onclick = (e) => {
        const el = e.target as HTMLElement;
        if (el.classList.contains('caret')) {
          if (this.collapsed.has(o)) this.collapsed.delete(o); else this.collapsed.add(o);
          this.render();
        } else if (el.classList.contains('eye')) {
          this.viewer.setVisible(o, !o.visible);
          this.render();
        } else this.select(this.selected === o ? null : o);
      };
      row.ondblclick = () => this.viewer.frameObject(o);
      frag.appendChild(row);
      this.rows.set(o, row);
      if (!this.collapsed.has(o)) for (const c of kids) walk(c, depth + 1);
    };
    walk(this.root, 0);
    this.list.appendChild(frag);
    this.renderDetails();
  }

  select(o: THREE.Object3D | null, reveal = false) {
    if (o && reveal) {
      // expand collapsed ancestors so the row exists
      let changed = false;
      o.traverseAncestors((a) => { if (this.collapsed.has(a)) { this.collapsed.delete(a); changed = true; } });
      if (changed) { this.selected = o; this.render(); }
    }
    this.selected = o;
    this.viewer.select(o);
    if ((o as THREE.Camera | null)?.isCamera) this.viewer.lookThrough(o as THREE.Camera);
    for (const [obj, row] of this.rows) row.classList.toggle('sel', obj === o);
    if (o && reveal) this.rows.get(o)?.scrollIntoView({ block: 'nearest' });
    this.renderDetails();
  }

  get selection() { return this.selected; }

  isolateSelected() {
    this.viewer.isolate(this.selected ?? null);
    this.render();
  }

  showAll() {
    this.viewer.isolate(null);
    this.render();
  }

  private renderDetails() {
    const d = this.details;
    const o = this.selected;
    d.innerHTML = '';
    if (!o) {
      d.innerHTML = '<div class="muted">Click: select · double-click: frame · I: isolate</div>';
      return;
    }
    const add = (html: string) => { const div = document.createElement('div'); div.innerHTML = html; d.appendChild(div); return div; };
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    add(`<b>${esc(o.name || o.type)}</b> <span class="muted">${o.type}</span>`);
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      const g = m.geometry;
      const uvs = ['uv', 'uv1', 'uv2', 'uv3'].filter((n) => g.getAttribute(n)).length;
      add(`<div class="stats">Tris ${fmtInt(tris(m))} · Verts ${fmtInt(g.getAttribute('position').count)}\n` +
        `UV sets ${uvs} · Normals ${g.getAttribute('normal') ? 'yes' : 'no'} · Tangents ${g.getAttribute('tangent') ? 'yes' : 'no'}\n` +
        `Vertex colors ${g.getAttribute('color') ? 'yes' : 'no'}</div>`);
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const maps = MAP_NAMES.filter(([k]) => (mat as any)[k]).map(([k, n]) => {
          const t = (mat as any)[k] as THREE.Texture;
          const ok = !!t.image;
          return `<span class="chip${ok ? '' : ' bad'}" title="${esc(t.name || k)}${ok ? '' : ' (not loaded)'}">${n}` +
            `<button class="chip-x" data-slot="${k}" title="Remove this texture">×</button></span>`;
        });
        const div = add(`<div class="mat">◆ ${esc(mat.name || mat.type)}<br>${maps.join(' ') || '<span class="muted">no textures</span>'}</div>`);
        div.querySelectorAll<HTMLButtonElement>('.chip-x').forEach((b) => {
          b.onclick = () => { this.viewer.removeMap(mat, b.dataset.slot!); this.renderDetails(); };
        });
      }
      if (m.morphTargetInfluences?.length && m.morphTargetDictionary) {
        add('<b>Morph targets</b>');
        const names = Object.entries(m.morphTargetDictionary).sort((a, b) => a[1] - b[1]);
        for (const [name, i] of names.slice(0, 200)) {
          const row = add(`<label class="row morph"><span></span><input type="range" min="0" max="1" step="0.01"></label>`);
          (row.querySelector('span') as HTMLElement).textContent = name;
          const inp = row.querySelector('input') as HTMLInputElement;
          inp.value = String(m.morphTargetInfluences[i]);
          inp.oninput = () => { m.morphTargetInfluences![i] = +inp.value; this.viewer.invalidate(); };
        }
      }
      const sm = m as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh) {
        const b = sm.skeleton.bones;
        add(`<b>Skeleton</b><div class="stats">Bones ${b.length} · root ${esc(b[0]?.name || '-')}</div>`);
      }
    } else if ((o as THREE.Camera).isCamera) {
      const c = o as THREE.PerspectiveCamera;
      add(`<div class="stats">${c.isPerspectiveCamera ? `FOV ${c.fov.toFixed(1)}° (vertical)` : 'Orthographic'}\n` +
        `Click the row to look through it; orbit, pan or zoom returns to the viewport lens.</div>`);
    } else {
      add(`<div class="stats">Total tris ${fmtInt(tris(o))} · Children ${o.children.length}</div>`);
    }
  }
}

import * as THREE from 'three';
import type { Viewer } from './viewer';
import { ic, esc, fmtInt, fmtK, kv, section, slider, el, tipAttr } from './ui/dom';

/** Scene panel: virtualised object tree with filter, visibility, isolate and selection details. */

type Kind = 'skin' | 'mesh' | 'points' | 'line' | 'light' | 'cam' | 'bone' | 'group' | 'armature';

function kind(o: THREE.Object3D): Kind {
  if ((o as THREE.SkinnedMesh).isSkinnedMesh) return 'skin';
  if ((o as THREE.Mesh).isMesh) return 'mesh';
  if ((o as THREE.Points).isPoints) return 'points';
  if ((o as THREE.Line).isLine) return 'line';
  if ((o as THREE.Light).isLight) return 'light';
  if ((o as THREE.Camera).isCamera) return 'cam';
  if ((o as THREE.Bone).isBone) return 'bone';
  if (o.children.some((c) => (c as THREE.Bone).isBone)) return 'armature';
  return 'group';
}
const ICON: Record<Kind, string> = { skin: 'skinned', mesh: 'mesh', points: 'points', line: 'line', light: 'light', cam: 'camera', bone: 'bone', group: 'group', armature: 'armature' };
const TYPE_NAME: Record<Kind, string> = { skin: 'Skinned mesh', mesh: 'Mesh', points: 'Points', line: 'Line', light: 'Light', cam: 'Camera', bone: 'Bone', group: 'Group', armature: 'Armature' };

const triCache = new WeakMap<THREE.Object3D, number>();
function tris(o: THREE.Object3D): number {
  let c = triCache.get(o);
  if (c !== undefined) return c;
  let n = 0;
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (m.isMesh && !m.userData.h3helper) {
      const g = m.geometry;
      n += (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
    }
  });
  c = Math.round(n);
  triCache.set(o, c);
  return c;
}
const isNode = (o: THREE.Object3D) => !o.userData.h3helper && !(o as THREE.Bone).isBone;

interface Row { o: THREE.Object3D; depth: number; kids: boolean; match?: [number, number] }

const ROW_H = 22;

export class SceneTree {
  private root: THREE.Object3D | null = null;
  private selected: THREE.Object3D | null = null;
  private collapsed = new WeakSet<THREE.Object3D>();
  private rows: Row[] = [];
  private filter = '';
  private spacer: HTMLElement;
  /** Shows the Material tab of the inspector for the selection. */
  onShowTextures: () => void = () => {};
  /** Called after the selection changed (inspector refresh). */
  onSelect: () => void = () => {};

  constructor(private list: HTMLElement, private details: HTMLElement, private viewer: Viewer, private countEl: HTMLElement, private matchEl: HTMLElement) {
    this.spacer = el('div', 'spacer');
    list.appendChild(this.spacer);
    list.addEventListener('scroll', () => this.paint());
    new ResizeObserver(() => this.paint()).observe(list);
    list.addEventListener('click', (e) => {
      const r = (e.target as HTMLElement).closest('.row') as HTMLElement | null;
      if (!r) { if (e.target === list || e.target === this.spacer) this.select(null); return; }
      const row = this.rows[+r.dataset.i!];
      if (!row) return;
      const t = e.target as HTMLElement;
      if (t.closest('.car') && row.kids) {
        if (this.collapsed.has(row.o)) this.collapsed.delete(row.o); else this.collapsed.add(row.o);
        this.rebuild();
      } else if (t.closest('.ey')) {
        this.viewer.setVisible(row.o, !row.o.visible);
        this.paint();
      } else this.select(this.selected === row.o ? null : row.o);
    });
    list.addEventListener('dblclick', (e) => {
      const r = (e.target as HTMLElement).closest('.row') as HTMLElement | null;
      if (r && !(e.target as HTMLElement).closest('.ey, .car')) this.viewer.frameObject(this.rows[+r.dataset.i!].o);
    });
  }

  build(root: THREE.Object3D | null) {
    this.root = root;
    this.selected = null;
    this.viewer.select(null);
    this.list.scrollTop = 0;
    this.rebuild();
  }

  setFilter(f: string) {
    this.filter = f.trim().toLowerCase();
    this.rebuild();
    this.list.scrollTop = 0;
  }

  collapseAll() {
    if (!this.root) return;
    this.root.traverse((o) => { if (o !== this.root && o.children.some(isNode)) this.collapsed.add(o); });
    this.rebuild();
  }

  /** Flattens the tree into rows (expanded nodes, or filter matches with their parents). */
  rebuild() {
    this.rows = [];
    let total = 0, matches = 0;
    if (this.root) {
      const f = this.filter;
      const walk = (o: THREE.Object3D, depth: number): boolean => {
        if (!isNode(o)) return false;
        total++;
        const kids = o.children.filter(isNode);
        const name = (o.name || o.type).toLowerCase();
        const at = f ? name.indexOf(f) : -1;
        if (!f) {
          this.rows.push({ o, depth, kids: kids.length > 0 });
          if (!this.collapsed.has(o)) for (const c of kids) walk(c, depth + 1);
          else for (const c of kids) c.traverse((x) => { if (isNode(x)) total++; });
          return true;
        }
        // filtering: keep a node when it or a descendant matches; show everything expanded
        const idx = this.rows.length;
        this.rows.push({ o, depth, kids: kids.length > 0, match: at >= 0 ? [at, at + f.length] : undefined });
        let any = at >= 0;
        if (any) matches++;
        for (const c of kids) any = walk(c, depth + 1) || any;
        if (!any) this.rows.length = idx;
        return any;
      };
      walk(this.root, 0);
    }
    this.countEl.textContent = this.root ? fmtInt(total) : '';
    this.matchEl.textContent = this.filter ? `${matches} found` : '';
    this.spacer.style.height = this.rows.length * ROW_H + 4 + 'px';
    this.paint();
    this.renderDetails();
  }

  /** Renders only the rows in view (thousands of objects stay fast). */
  paint() {
    const top = this.list.scrollTop, h = this.list.clientHeight || 400;
    const a = Math.max(0, Math.floor(top / ROW_H) - 4), b = Math.min(this.rows.length, Math.ceil((top + h) / ROW_H) + 4);
    let html = '';
    if (!this.root) html = '';
    for (let i = a; i < b; i++) {
      const r = this.rows[i], o = r.o, k = kind(o);
      const car = r.kids ? ic(this.collapsed.has(o) ? 'chevr' : 'chev') : '';
      const nm = o.name || `(${o.type})`;
      let nmHtml = esc(nm);
      if (r.match && o.name) nmHtml = esc(nm.slice(0, r.match[0])) + '<mark>' + esc(nm.slice(r.match[0], r.match[1])) + '</mark>' + esc(nm.slice(r.match[1]));
      const t = k === 'mesh' || k === 'skin' || (r.kids && k === 'group') ? fmtK(tris(o)) : '';
      const vis = o.visible;
      html += `<div class="row${o === this.selected ? ' sel' : ''}${vis ? '' : ' hid'}${this.filter && !r.match ? ' dim' : ''}" role="treeitem" data-i="${i}" ` +
        `style="top:${2 + i * ROW_H}px;padding-left:${6 + r.depth * 14}px" title="${esc(nm)}">` +
        `<span class="car">${car}</span>${ic(ICON[k], 'ti')}<span class="nm">${nmHtml}</span><span class="tc">${t}</span>` +
        `<button class="ey" ${tipAttr(vis ? 'Hide' : 'Show')}>${ic(vis ? 'eye' : 'eyeoff')}</button></div>`;
    }
    if (this.root && !this.rows.length && this.filter) html = '<div class="empty">No objects match the filter</div>';
    this.spacer.innerHTML = html;
  }

  select(o: THREE.Object3D | null, reveal = false) {
    if (o && reveal) {
      let changed = false;
      o.traverseAncestors((a) => { if (this.collapsed.has(a)) { this.collapsed.delete(a); changed = true; } });
      if (changed) this.rebuild();
    }
    this.selected = o;
    this.viewer.select(o);
    if ((o as THREE.Camera | null)?.isCamera) this.viewer.lookThrough(o as THREE.Camera);
    if (o && reveal) {
      const i = this.rows.findIndex((r) => r.o === o);
      if (i >= 0) {
        const y = i * ROW_H, h = this.list.clientHeight;
        if (y < this.list.scrollTop || y + ROW_H > this.list.scrollTop + h) this.list.scrollTop = y - h / 2;
      }
    }
    this.paint();
    this.renderDetails();
    this.onSelect();
  }

  get selection() { return this.selected; }

  isolateSelected() {
    this.viewer.isolate(this.selected ?? null);
    this.paint();
  }

  showAll() {
    this.viewer.isolate(null);
    this.paint();
  }

  renderDetails() {
    const d = this.details;
    const o = this.selected;
    d.innerHTML = '';
    d.hidden = !this.root;
    if (!this.root) return;
    const hd = section('info', 'Selection');
    d.appendChild(hd);
    if (!o) {
      d.appendChild(el('div', 'hint f', 'Click: select · double-click: frame · I: isolate'));
      return;
    }
    const r = hd.querySelector('.r') as HTMLElement;
    r.innerHTML = `<button class="b" ${tipAttr('Frame selection', 'Numpad .')}>${ic('frame')}</button><button class="b" ${tipAttr('Isolate', 'I')}>${ic('isolate')}</button>`;
    (r.children[0] as HTMLElement).onclick = () => this.viewer.frameObject(o);
    (r.children[1] as HTMLElement).onclick = () => this.isolateSelected();
    const k = kind(o);
    const h = el('div', 'sel-h', ic(ICON[k]) + `<span class="n"></span><span class="t">${TYPE_NAME[k]}</span>`);
    (h.querySelector('.n') as HTMLElement).textContent = o.name || o.type;
    (h.querySelector('.n') as HTMLElement).title = o.name || o.type;
    d.appendChild(h);
    const grid = (pairs: [string, string, string?][]) => {
      const g = el('div', 'kg');
      g.innerHTML = pairs.map(([k, v, c]) => `<div><span class="k">${esc(k)}</span><span class="v ${c ?? ''}">${esc(v)}</span></div>`).join('');
      d.appendChild(g);
    };
    const yn = (b: unknown): [string, string] => (b ? ['yes', 'yes'] : ['—', 'no']);
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      const g = m.geometry;
      const uvs = ['uv', 'uv1', 'uv2', 'uv3'].filter((n) => g.getAttribute(n)).length;
      const sm = m as THREE.SkinnedMesh;
      const pairs: [string, string, string?][] = [['Tris', fmtInt(tris(m))], ['Verts', fmtInt(g.getAttribute('position').count)]];
      if (sm.isSkinnedMesh) pairs.push(['Bones', String(sm.skeleton.bones.length)], ['Root', sm.skeleton.bones[0]?.name || '—']);
      pairs.push(['UV sets', String(uvs)]);
      const [nv, nc] = yn(g.getAttribute('normal')), [tv, tc] = yn(g.getAttribute('tangent')), [cv, cc] = yn(g.getAttribute('color'));
      pairs.push(['Normals', nv, nc], ['Tangents', tv, tc], ['Vertex col.', cv, cc]);
      grid(pairs);
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const nTex = new Set<THREE.Texture>();
      for (const mat of mats) for (const key in mat) { const t = (mat as any)[key]; if (t?.isTexture) nTex.add(t); }
      const mr = kv('Material', mats.map((x) => x.name || x.type).join(', '), 't');
      if (nTex.size) {
        const a = el('button', 'lnk', `${nTex.size} texture${nTex.size === 1 ? '' : 's'} →`);
        a.style.fontSize = '11px';
        a.onclick = () => this.onShowTextures();
        mr.appendChild(a);
      }
      d.appendChild(mr);
      const b = new THREE.Box3().setFromObject(m, true).getSize(new THREE.Vector3());
      d.appendChild(kv('Bounds', `${b.x.toPrecision(3)} × ${b.y.toPrecision(3)} × ${b.z.toPrecision(3)}`));
      if (m.morphTargetInfluences?.length && m.morphTargetDictionary) {
        const names = Object.entries(m.morphTargetDictionary).sort((a, b) => a[1] - b[1]);
        d.appendChild(section('more', 'Morph targets', String(names.length)));
        for (const [name, i] of names.slice(0, 200)) {
          d.appendChild(slider({
            label: name, title: name, min: 0, max: 1, step: 0.01, value: m.morphTargetInfluences[i], fmtv: (v) => v.toFixed(2),
            onInput: (v) => { m.morphTargetInfluences![i] = v; this.viewer.invalidate(); },
          }));
        }
      }
    } else if ((o as THREE.Camera).isCamera) {
      const c = o as THREE.PerspectiveCamera;
      grid([['Lens', c.isPerspectiveCamera ? `${c.fov.toFixed(1)}° vert.` : 'Ortho'], ['Near', fmtK(c.near)]]);
      d.appendChild(el('div', 'hint f', 'Looking through this camera. Orbit, pan or zoom returns to the viewport lens.'));
    } else {
      grid([['Tris', fmtInt(tris(o))], ['Children', String(o.children.filter(isNode).length)]]);
    }
    d.appendChild(el('div', '', '')).style.height = '6px';
  }
}

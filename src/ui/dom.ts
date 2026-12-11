/** Small DOM helpers shared by the UI modules: icons, menus, tooltips, formatting. */
import sprite from '../icons.svg?raw';

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function injectSprite() {
  const d = document.createElement('div');
  d.innerHTML = sprite;
  const svg = d.firstElementChild as SVGElement;
  svg.setAttribute('aria-hidden', 'true');
  document.body.prepend(svg);
}

/** Inline icon from the sprite. */
export const ic = (name: string, cls = '') => `<svg class="i${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Numbers with a thin group separator, as in the design (7 940). */
export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
export const fmt = (v: number, d = 2) => (Math.abs(v) >= 1000 ? fmtInt(v) : v.toPrecision(Math.max(d, 3)).replace(/\.?0+$/, ''));
/** Short name of a scene unit (meters per unit). Lengths and densities are shown in it. */
export const unitName = (u: number) => ({ 1: 'm', 0.01: 'cm', 0.001: 'mm', 0.0254: 'in' } as Record<number, string>)[u] ?? 'u';
/** Fixed two decimals with space thousands, for densities and lengths. */
export const fmt2 = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/,/g, ' ');
export const fmtK = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(1) + 'k' : fmtInt(n));
export const fmtBytes = (b: number) => (b >= 1 << 20 ? (b / (1 << 20)).toFixed(1) + ' MB' : (b / 1024).toFixed(0) + ' KB');

/** Splits "name.ext" for tabs: the name truncates, the extension stays. */
export function splitExt(name: string): [string, string] {
  const i = name.lastIndexOf('.');
  return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ''];
}

// ------------------------------------------------------------------ menus
export interface MenuItem {
  label?: string;
  html?: string; // extra markup before the label (swatches)
  icon?: string;
  key?: string;
  checked?: boolean;
  check?: boolean; // reserve the check column
  disabled?: boolean;
  head?: string; // section header
  sep?: boolean;
  el?: HTMLElement; // custom row (slider)
  title?: string;
  keepOpen?: boolean;
  onClick?: () => void;
}

let openMenuEl: HTMLElement | null = null;
let openMenuAnchor: HTMLElement | null = null;
let onMenuClose: (() => void) | null = null;

export function closeMenu() {
  if (!openMenuEl) return false;
  openMenuEl.remove();
  openMenuAnchor?.classList.remove('open');
  openMenuEl = openMenuAnchor = null;
  const f = onMenuClose;
  onMenuClose = null;
  f?.();
  return true;
}
export const menuOpen = () => !!openMenuEl;

/**
 * Shows a menu under `anchor` (or at a point). Clamped inside the window with an 8 px margin,
 * flipped above the anchor near the bottom edge, scrolls when taller than the window.
 */
export function openMenu(anchor: HTMLElement | { x: number; y: number }, items: MenuItem[], opts: { width?: number; onClose?: () => void; cls?: string } = {}) {
  const sameAnchor = anchor instanceof HTMLElement && anchor === openMenuAnchor;
  closeMenu();
  if (sameAnchor) return null; // second click on the anchor closes
  const m = document.createElement('div');
  m.className = 'menu' + (opts.cls ? ' ' + opts.cls : '');
  m.setAttribute('role', 'menu');
  if (opts.width) m.style.width = opts.width + 'px';
  const hasCheck = items.some((i) => i.checked !== undefined || i.check);
  for (const it of items) {
    if (it.sep) { m.appendChild(Object.assign(document.createElement('div'), { className: 'ms' })); continue; }
    if (it.head) { const hd = document.createElement('div'); hd.className = 'mh'; hd.textContent = it.head; m.appendChild(hd); continue; }
    if (it.el) { m.appendChild(it.el); continue; }
    const r = document.createElement('div');
    r.className = 'mi' + (it.disabled ? ' x' : '');
    r.setAttribute('role', it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem');
    if (it.title) r.title = it.title;
    r.innerHTML =
      (hasCheck ? (it.checked ? ic('check', 'ck') : '<span class="ck"></span>') : '') +
      (it.icon ? ic(it.icon) : '') + (it.html ?? '') +
      `<span class="ml"></span>` + (it.key ? `<span class="k">${esc(it.key)}</span>` : '');
    (r.querySelector('.ml') as HTMLElement).textContent = it.label ?? '';
    if (!it.disabled && it.onClick) {
      r.onclick = (e) => {
        e.stopPropagation();
        if (!it.keepOpen) closeMenu();
        it.onClick!();
        if (it.keepOpen && it.checked !== undefined) {
          it.checked = !it.checked;
          const ck = r.firstElementChild!;
          ck.outerHTML = it.checked ? ic('check', 'ck') : '<span class="ck"></span>';
        }
      };
    }
    m.appendChild(r);
  }
  document.body.appendChild(m);
  const W = innerWidth, H = innerHeight;
  m.style.maxHeight = H - 16 + 'px';
  const r = m.getBoundingClientRect();
  let x: number, y: number;
  if (anchor instanceof HTMLElement) {
    const a = anchor.getBoundingClientRect();
    x = a.left; y = a.bottom + 4;
    if (y + r.height > H - 8 && a.top - r.height - 4 >= 8) y = a.top - r.height - 4;
    anchor.classList.add('open');
    openMenuAnchor = anchor;
  } else ({ x, y } = anchor);
  m.style.left = Math.max(8, Math.min(x, W - r.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, H - r.height - 8)) + 'px';
  openMenuEl = m;
  onMenuClose = opts.onClose ?? null;
  return m;
}

window.addEventListener('pointerdown', (e) => {
  if (!openMenuEl) return;
  const t = e.target as Node;
  if (openMenuEl.contains(t) || openMenuAnchor?.contains(t)) return;
  closeMenu();
}, true);
window.addEventListener('resize', () => closeMenu());

// ------------------------------------------------------------------ tooltips
// Elements with data-tip get a tooltip after a short delay; data-k adds the shortcut chip,
// data-d a dimmed second line (reason a control is disabled).
const tip = document.createElement('div');
tip.className = 'tip';
tip.hidden = true;
let tipTimer = 0;
let tipFor: HTMLElement | null = null;
function hideTip() { clearTimeout(tipTimer); tip.hidden = true; tipFor = null; }
document.addEventListener('mouseover', (e) => {
  const el = (e.target as HTMLElement).closest?.('[data-tip]') as HTMLElement | null;
  if (el === tipFor) return;
  hideTip();
  if (!el || openMenuEl) return;
  tipFor = el;
  tipTimer = window.setTimeout(() => {
    if (!tip.isConnected) document.body.appendChild(tip);
    tip.innerHTML = `<span></span>` + (el.dataset.d ? `<span class="d">${esc(el.dataset.d)}</span>` : '') + (el.dataset.k ? `<span class="kbd">${esc(el.dataset.k)}</span>` : '');
    (tip.firstChild as HTMLElement).textContent = el.dataset.tip!;
    tip.hidden = false;
    const a = el.getBoundingClientRect(), r = tip.getBoundingClientRect();
    let y = a.bottom + 6;
    if (y + r.height > innerHeight - 8) y = a.top - r.height - 6;
    tip.style.left = Math.max(8, Math.min(a.left + a.width / 2 - r.width / 2, innerWidth - r.width - 8)) + 'px';
    tip.style.top = Math.max(8, y) + 'px';
  }, 450);
});
document.addEventListener('pointerdown', hideTip, true);
document.addEventListener('wheel', hideTip, true);

/** Attributes for a control with a tooltip and an optional key. */
export const tipAttr = (label: string, key?: string, dim?: string) =>
  `aria-label="${esc(label + (key ? ` (${key})` : ''))}" data-tip="${esc(label)}"` + (key ? ` data-k="${esc(key)}"` : '') + (dim ? ` data-d="${esc(dim)}"` : '');

// ------------------------------------------------------------------ toasts
let toastTimer = 0;
export function toast(msg: string, ok = false, action?: { label: string; run: () => void }) {
  const t = $('toast');
  t.className = 'toast' + (ok ? ' ok' : ' bad');
  t.innerHTML = ic(ok ? 'check' : 'err') + '<span class="tm"></span>' + (action ? `<button class="lnk">${esc(action.label)}</button>` : '') + (ok ? '' : `<button class="b tx-x" ${tipAttr('Dismiss')}>${ic('x')}</button>`);
  (t.querySelector('.tm') as HTMLElement).textContent = msg;
  if (action) (t.querySelector('.lnk') as HTMLElement).onclick = action.run;
  const x = t.querySelector('.tx-x') as HTMLElement | null;
  if (x) x.onclick = () => (t.hidden = true);
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ok) toastTimer = window.setTimeout(() => (t.hidden = true), 1800);
}

/** Custom slider row: label, track, value. `fmtv` formats the value chip. */
export function slider(opts: { label?: string; min: number; max: number; step: number; value: number; fmtv: (v: number) => string; onInput: (v: number) => void; cls?: string; title?: string }) {
  const r = document.createElement('div');
  r.className = 'fr' + (opts.cls ? ' ' + opts.cls : '');
  r.innerHTML = (opts.label !== undefined ? `<span class="lab"></span>` : '') + `<input type="range" class="rng" min="${opts.min}" max="${opts.max}" step="${opts.step}"><span class="num"></span>`;
  if (opts.label !== undefined) { const l = r.querySelector('.lab') as HTMLElement; l.textContent = opts.label; l.title = opts.title ?? opts.label; }
  const inp = r.querySelector('input') as HTMLInputElement, num = r.querySelector('.num') as HTMLElement;
  inp.value = String(opts.value);
  const paint = () => {
    const k = (+inp.value - opts.min) / (opts.max - opts.min);
    inp.style.setProperty('--p', (k * 100).toFixed(2) + '%');
    num.textContent = opts.fmtv(+inp.value);
  };
  inp.oninput = () => { paint(); opts.onInput(+inp.value); };
  paint();
  return r;
}

/** Checkbox option row (never takes keyboard focus). */
export function option(label: string, on: boolean, onToggle: (v: boolean) => void, key = '', extra = '') {
  const r = document.createElement('button');
  r.className = 'opt';
  r.setAttribute('role', 'checkbox');
  r.setAttribute('aria-checked', String(on));
  r.innerHTML = `<span class="cb${on ? ' on' : ''}">${on ? ic('check') : ''}</span>${extra}<span class="ol"></span><span class="k">${esc(key)}</span>`;
  (r.querySelector('.ol') as HTMLElement).textContent = label;
  r.onclick = () => onToggle(!on);
  return r;
}

/** Small segmented control. */
export function seg(items: { label: string; value: string; on: boolean; title?: string; disabled?: boolean }[], onPick: (v: string) => void, cls = 's') {
  const s = document.createElement('div');
  s.className = 'seg ' + cls;
  s.setAttribute('role', 'group');
  for (const it of items) {
    const b = document.createElement('button');
    b.textContent = it.label;
    if (it.on) b.className = 'on';
    if (it.disabled) { b.classList.add('x'); b.disabled = true; }
    if (it.title) { b.dataset.tip = it.title; }
    b.onclick = () => onPick(it.value);
    s.appendChild(b);
  }
  return s;
}

/** Section header row inside a panel. */
export function section(icon: string, title: string, right = '') {
  const s = document.createElement('div');
  s.className = 'sh';
  s.innerHTML = ic(icon) + `<span></span><span class="r">${right}</span>`;
  (s.children[1] as HTMLElement).textContent = title;
  return s;
}

export function kv(k: string, v: string, cls = '', vtitle = '') {
  const r = document.createElement('div');
  r.className = 'kv';
  r.innerHTML = `<span class="k"></span><span class="v ${cls}"></span>`;
  (r.children[0] as HTMLElement).textContent = k;
  const ve = r.children[1] as HTMLElement;
  ve.textContent = v;
  if (vtitle || v.length > 24) ve.title = vtitle || v;
  return r;
}

export function el(tag: string, cls = '', html = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

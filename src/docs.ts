import type * as THREE from 'three';
import type { Loaded, Source } from './loaders';
import type { CameraState, ViewMode } from './viewer';

/** Open model tab. */
export interface Doc {
  id: number;
  name: string;
  key: string; // full path on desktop, file name in the browser
  path: string | null;
  src: Source;
  kind: 'model' | 'image';
  status: 'loading' | 'ready' | 'error';
  loaded: Loaded | null; // model tabs, once loaded
  tex?: THREE.Texture; // image tabs
  error?: { message: string; detail: string };
  t0: number; // load start, ms
  loadTime?: number; // seconds
  size?: number; // bytes, when known
  state?: DocState;
}

/** What is remembered per file between tab switches and app restarts. */
export interface DocState {
  cam?: CameraState;
  view?: ViewMode;
  texMode?: number;
  matView?: number;
  uvChannel?: string;
  units?: number;
  disp?: number;
  t?: number; // last used, ms
}

const STATE_KEY = 'h3.state';
const RECENT_KEY = 'h3.recent';
const MAX_STATES = 300;
const MAX_RECENT = 20;

function readJSON<T>(k: string, def: T): T {
  try { return JSON.parse(localStorage.getItem(k) ?? '') as T; } catch { return def; }
}

export function loadState(key: string): DocState | undefined {
  return readJSON<Record<string, DocState>>(STATE_KEY, {})[key];
}

export function saveState(key: string, st: DocState) {
  const all = readJSON<Record<string, DocState>>(STATE_KEY, {});
  all[key] = { ...st, t: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > MAX_STATES) {
    keys.sort((a, b) => (all[a].t ?? 0) - (all[b].t ?? 0)).slice(0, keys.length - MAX_STATES).forEach((k) => delete all[k]);
  }
  localStorage.setItem(STATE_KEY, JSON.stringify(all));
}

export interface RecentItem { name: string; path: string | null; t: number }

export function recent(): RecentItem[] {
  return readJSON<RecentItem[]>(RECENT_KEY, []);
}

export function pushRecent(name: string, path: string | null) {
  const list = recent().filter((r) => (path ? r.path !== path : r.name !== name || r.path));
  list.unshift({ name, path, t: Date.now() });
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
}

export function clearRecent() {
  localStorage.removeItem(RECENT_KEY);
}

// ------------------------------------------------------------------ thumbnails of opened files
const THUMB_KEY = 'h3.thumbs';
const MAX_THUMBS = 60;
/** key → small WebP data URL, most recent last */
export function thumbOf(key: string): string | undefined {
  return readJSON<Record<string, string>>(THUMB_KEY, {})[key];
}
export function saveThumb(key: string, url: string) {
  const m = readJSON<Record<string, string>>(THUMB_KEY, {});
  delete m[key];
  m[key] = url;
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_THUMBS))) delete m[k];
  try { localStorage.setItem(THUMB_KEY, JSON.stringify(m)); } catch { /* storage full: skip */ }
}

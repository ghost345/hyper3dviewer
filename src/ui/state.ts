import type { Viewer } from '../viewer';
import type { SceneTree } from '../tree';
import type { Doc } from '../docs';

export type InspTab = 'material' | 'uv' | 'light' | 'info' | 'image';

/** UI settings that the viewer does not keep itself. */
export const ui = {
  legends: true,
  measure: false,
  gizmo: true,
  grid: true,
  channel: 0, // custom texture channel: 0 rgb, 1 r, 2 g, 3 b, 4 a
  inspTab: 'material' as InspTab,
  scope: 'sel' as 'sel' | 'all',
  exposure: 0,
  envRot: 0,
  bg: 'dark',
  customEnv: '' as string, // name of a loaded HDRI file
  hoverRatio: null as number | null, // texel density under the cursor, for the legend marker
  sliding: false, // a slider is being dragged: do not rebuild panels
};

/** Hooks main.ts provides to the UI modules. */
export interface App {
  viewer: Viewer;
  tree: SceneTree;
  active(): Doc | null;
  refresh(): void;
  pickTexture(): void;
  pickHdri(): void;
  useHdriPreset(id: string): void;
  setInspect(k: 'seams' | 'issues' | 'normals' | 'tangents' | 'skeleton', v: boolean): void;
  setTexMode(m: number): void;
  setView(v: 'model' | 'uv'): void;
  setAO(m: 'off' | 'ssao' | 'rt'): void;
  showInspTab(t: InspTab): void;
  locateTexture(mat: import('three').Material, slot: string): void;
  setGrid(v: boolean): void;
  setGizmo(v: boolean): void;
  setNearest(v: boolean): void;
  setUnits(u: number): void;
  setDispUnits(u: number): void;
  setTexRes(r: number): void;
  setOrtho(v: boolean): void;
  openSettings(section?: 'viewport' | 'textures' | 'units' | 'light' | 'interface'): void;
}

export const app = {} as App;

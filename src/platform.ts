/**
 * Thin platform layer: in the Tauri desktop app files are opened by native path
 * (asset protocol, so relative textures resolve by themselves); in a plain browser
 * everything goes through <input type=file> / drag & drop blobs.
 */
export interface Platform {
  isDesktop: boolean;
  fileUrl(path: string): string;
  pickFiles?(exts: string[]): Promise<string | null>;
  listSiblings?(path: string, exts: string[]): Promise<string[]>;
  initialFile?(): Promise<string | null>;
  onDrop?(cb: (paths: string[], hovering: boolean, pos?: { x: number; y: number }) => void): void;
  onOpenFile?(cb: (path: string) => void): void;
  /** Custom title bar (the desktop window has no native frame). */
  win?: { minimize(): void; toggleMaximize(): void; close(): void; onResize(cb: (maximized: boolean) => void): void };
  /** UI scale as WebView zoom (1 = 100 %). */
  setZoom?(k: number): void;
  fileSize?(path: string): Promise<number | null>;
  /** Windows file associations and Explorer previews (Settings > Files). */
  reveal?(path: string): Promise<void>;
  assoc?: {
    status(exts: string[]): Promise<AssocStatus>;
    apply(all: string[], def: string[], thumbs: boolean): Promise<string[]>;
    openDefaultApps(): Promise<void>;
  };
}

export interface AssocStatus {
  supported: boolean;
  exts: { ext: string; group: string; ours: boolean; current: string }[];
  thumbs: boolean;
  thumbs_available: boolean;
  thumb_exts: string[];
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

function browserPlatform(): Platform {
  return { isDesktop: false, fileUrl: (p) => p };
}

function tauriPlatform(): Platform {
  const core = import('@tauri-apps/api/core');
  return {
    isDesktop: true,
    fileUrl: (p) => {
      // Encode each path segment separately and keep '/' as separator, so loaders can
      // resolve relative files (textures next to .gltf/.obj/.fbx/.glb) against the folder.
      // convertFileSrc() would encode the separators too and break that.
      const base: string = (window as any).__h3convert('').replace(/\/+$/, '/');
      return base + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
    },
    async pickFiles(exts) {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const r = await open({ multiple: false, filters: [{ name: '3D / textures', extensions: exts }] });
      return typeof r === 'string' ? r : null;
    },
    async listSiblings(path, exts) {
      const { invoke } = await core;
      return invoke<string[]>('list_siblings', { path, exts });
    },
    reveal: async (path) => (await core).invoke<void>('reveal_in_explorer', { path }),
    assoc: {
      status: async (exts) => (await core).invoke<AssocStatus>('assoc_status', { exts }),
      apply: async (all, def, thumbs) => (await core).invoke<string[]>('assoc_apply', { all, default: def, thumbs }),
      openDefaultApps: async () => (await core).invoke<void>('assoc_open_default_apps'),
    },
    async initialFile() {
      const { invoke } = await core;
      return invoke<string | null>('initial_file');
    },
    win: {
      minimize: () => import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().minimize()),
      toggleMaximize: () => import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()),
      close: () => import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().close()),
      onResize: (cb) => {
        import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
          const w = getCurrentWindow();
          const upd = () => w.isMaximized().then(cb);
          w.onResized(upd);
          upd();
        });
      },
    },
    setZoom(k) {
      import('@tauri-apps/api/webview').then(({ getCurrentWebview }) => getCurrentWebview().setZoom(k));
    },
    onOpenFile(cb) {
      import('@tauri-apps/api/event').then(({ listen }) => listen<string>('open-file', (e) => cb(e.payload)));
    },
    onDrop(cb) {
      import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((e) => {
          const p = e.payload as any;
          if (p.type === 'over' || p.type === 'enter') cb([], true);
          else if (p.type === 'drop') cb(p.paths ?? [], false, p.position ? { x: p.position.x / devicePixelRatio, y: p.position.y / devicePixelRatio } : undefined);
          else cb([], false);
        }),
      );
    },
  };
}

export const platform: Platform = isTauri ? tauriPlatform() : browserPlatform();

if (isTauri) {
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  (window as any).__h3convert = (p: string) => convertFileSrc(p);
}

import * as THREE from 'three';

export interface Source {
  name: string; // file name with extension
  url: string; // URL of the main file
  files?: Map<string, string>; // lower-case basename -> URL, for multi-file drops
}

export interface Loaded {
  root: THREE.Object3D;
  clips: THREE.AnimationClip[];
  splat?: boolean;
  flipV?: boolean; // UVs stored V-down (glTF)
  unitHint?: number; // scene unit in meters, when the format implies one
  missing: string[]; // referenced files that failed to load (usually textures)
  /** resolves when every texture request issued during loading has settled */
  settled: Promise<void>;
}

export const MODEL_EXTS = [
  'gltf', 'glb', 'fbx', 'obj', 'stl', 'ply', 'dae', '3ds', 'usd', 'usda', 'usdc', 'usdz', '3mf', 'wrl', 'vrml',
  'vtk', 'vtp', 'pcd', 'xyz', 'pts', 'drc', '3dm', 'lwo', 'amf', 'gcode', 'kmz', 'md2', 'vox', 'off', 'bvh',
  'step', 'stp', 'iges', 'igs', 'brep', 'brp', 'dwg', 'sat', 'sab',
  'splat', 'spz', 'ksplat', 'sog',
  // via assimp
  'x', 'ase', 'ms3d', 'b3d', 'lws', 'ac', 'ac3d', 'cob', 'csm', 'dxf', 'hmp', 'irr', 'irrmesh', 'lxo', 'md3', 'md5mesh',
  'mdc', 'mdl', 'nff', 'ogex', 'q3o', 'q3s', 'raw', 'smd', 'ter', 'xgl', 'zgl', 'blend', 'ifc', 'mesh', 'iqm', 'm3d',
];
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'bmp', 'gif', 'tga', 'hdr', 'exr', 'dds', 'ktx2', 'tif', 'tiff'];

export const extOf = (name: string) => name.split(/[?#]/)[0].split('.').pop()!.toLowerCase();
const baseOf = (url: string) => decodeURIComponent(url.split(/[?#]/)[0].split(/[\\/]/).pop() || '').toLowerCase();

export function makeManager(src: Source, missing: string[] = []): THREE.LoadingManager {
  let done: () => void = () => {};
  const settled = new Promise<void>((r) => (done = r));
  const own = new Set(src.files?.values() ?? []);
  const mgr = new THREE.LoadingManager(() => done(), undefined, (url) => {
    // a relative name resolved against a dropped file's blob: URL is a missing file, not an embedded one
    const name = url.startsWith('data:') || (url.startsWith('blob:') && (own.has(url) || !src.files)) ? 'embedded file' : decodeURIComponent(url.split(/[?#]/)[0].split(/[\\/]/).pop() || url);
    if (!missing.includes(name)) missing.push(name);
  });
  (mgr as any).settled = settled;
  // a load that never requests anything still settles
  setTimeout(() => { if (!(mgr as any).h3started) done(); }, 0);
  mgr.onStart = () => ((mgr as any).h3started = true);
  if (src.files) {
    mgr.setURLModifier((url) => {
      // Relative names inside a dropped .gltf/.obj resolve against its blob: URL
      // ("blob:origin/texture.png"), so only our own blob URLs pass through untouched.
      if (url.startsWith('data:') || own.has(url)) return url;
      return src.files!.get(baseOf(url)) ?? url;
    });
  }
  return mgr;
}

async function bytes(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Cannot read file (${r.status})`);
  return r.arrayBuffer();
}

const LIB = (p: string) => new URL(`libs/${p}`, document.baseURI).href;

let gltfLoaderP: Promise<any> | null = null;
async function gltfLoader(mgr: THREE.LoadingManager, renderer: THREE.WebGLRenderer) {
  const [{ GLTFLoader }, { DRACOLoader }, { KTX2Loader }, { MeshoptDecoder }] = await Promise.all([
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/loaders/DRACOLoader.js'),
    import('three/examples/jsm/loaders/KTX2Loader.js'),
    import('three/examples/jsm/libs/meshopt_decoder.module.js'),
  ]);
  const l = new GLTFLoader(mgr);
  l.setDRACOLoader(new DRACOLoader().setDecoderPath(LIB('draco/')));
  l.setKTX2Loader(new KTX2Loader().setTranscoderPath(LIB('basis/')).detectSupport(renderer));
  l.setMeshoptDecoder(MeshoptDecoder);
  return l;
}

const stdMat = () => new THREE.MeshStandardMaterial({ color: 0xb8b8b8, roughness: 0.6, metalness: 0, side: THREE.DoubleSide });

function geoToObject(geo: THREE.BufferGeometry, name: string): THREE.Object3D {
  if (!geo.getIndex() && !geo.getAttribute('normal') && geo.getAttribute('position').count % 3 !== 0) {
    return points(geo, name);
  }
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const mat = stdMat();
  if (geo.getAttribute('color')) mat.vertexColors = true;
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  return m;
}

function points(geo: THREE.BufferGeometry, name: string): THREE.Object3D {
  geo.computeBoundingSphere();
  const size = (geo.boundingSphere?.radius ?? 1) / 400;
  const p = new THREE.Points(geo, new THREE.PointsMaterial({ size, vertexColors: !!geo.getAttribute('color'), color: geo.getAttribute('color') ? 0xffffff : 0xcccccc }));
  p.name = name;
  return p;
}

function parseOFF(text: string): THREE.BufferGeometry {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  let i = 0;
  if (/^C?N?4?OFF/.test(lines[0])) {
    const rest = lines[0].replace(/^\S+/, '').trim();
    if (rest) lines[0] = rest; else i++;
  }
  const [nv, nf] = lines[i++].split(/\s+/).map(Number);
  const pos: number[] = [];
  for (let k = 0; k < nv; k++) pos.push(...lines[i++].split(/\s+/).slice(0, 3).map(Number));
  const idx: number[] = [];
  for (let k = 0; k < nf; k++) {
    const f = lines[i++].split(/\s+/).map(Number);
    const n = f[0];
    for (let t = 2; t < n; t++) idx.push(f[1], f[t], f[t + 1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

async function loadOCCT(src: Source, ext: string): Promise<Raw> {
  // occt-import-js is an emscripten UMD script; load it once as a global.
  const w = window as any;
  if (!w.occtimportjs) await loadScript(LIB('occt/occt-import-js.js'));
  const occt = await w.occtimportjs({ locateFile: (f: string) => LIB('occt/' + f) });
  const data = new Uint8Array(await bytes(src.url));
  const params = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 };
  const res = ext.startsWith('st') ? occt.ReadStepFile(data, params) : ext.startsWith('ig') ? occt.ReadIgesFile(data, params) : occt.ReadBrepFile(data, params);
  if (!res.success) throw new Error('OCCT could not read the file');
  const group = new THREE.Group();
  const build = (node: any, parent: THREE.Object3D) => {
    const g = new THREE.Group();
    g.name = node.name;
    for (const mi of node.meshes) {
      const m = res.meshes[mi];
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
      if (m.attributes.normal) geo.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
      geo.setIndex(m.index.array);
      const mat = stdMat();
      if (m.color) mat.color.setRGB(m.color[0], m.color[1], m.color[2], THREE.SRGBColorSpace);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = m.name;
      g.add(mesh);
    }
    for (const c of node.children) build(c, g);
    parent.add(g);
  };
  build(res.root, group);
  // STEP/IGES are millimeters: left as is, the file-units setting (default mm) gives the real size
  return { root: group, clips: [] };
}

/** earcut with holes, for the DWG/ACIS tessellator */
const triangulate = (contour: { x: number; y: number }[], holes: { x: number; y: number }[][]) =>
  THREE.ShapeUtils.triangulateShape(contour.map((p) => new THREE.Vector2(p.x, p.y)), holes.map((h) => h.map((p) => new THREE.Vector2(p.x, p.y))));

async function loadAssimp(src: Source, mgr: THREE.LoadingManager, renderer: THREE.WebGLRenderer): Promise<Raw> {
  const w = window as any;
  if (!w.assimpjs) await loadScript(LIB('assimp/assimpjs.js'));
  const ajs = await w.assimpjs({ locateFile: (f: string) => LIB('assimp/' + f) });
  const list = new ajs.FileList();
  list.AddFile(src.name, new Uint8Array(await bytes(src.url)));
  if (src.files) {
    for (const [name, url] of src.files) if (name !== src.name.toLowerCase()) list.AddFile(name, new Uint8Array(await bytes(url)));
  }
  const res = ajs.ConvertFileList(list, 'glb2');
  if (!res.IsSuccess() || res.FileCount() === 0) throw new Error('Assimp: ' + res.GetErrorCode());
  const glb = res.GetFile(0).GetContent() as Uint8Array;
  const l = await gltfLoader(mgr, renderer);
  const gltf = await l.parseAsync(glb.slice().buffer, '');
  return { root: gltf.scene, clips: gltf.animations, flipV: true };
}

function loadScript(src: string) {
  return new Promise<void>((ok, fail) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => ok();
    s.onerror = () => fail(new Error('Failed to load ' + src));
    document.head.appendChild(s);
  });
}

async function isSplatPLY(url: string) {
  const r = await fetch(url);
  const reader = r.body!.getReader();
  const { value } = await reader.read();
  reader.cancel();
  const head = new TextDecoder().decode(value!.slice(0, 4096));
  return head.includes('f_dc_0') || head.includes('scale_0');
}

async function loadSplat(src: Source, renderer: THREE.WebGLRenderer): Promise<Raw> {
  const { SplatMesh, SparkRenderer } = await import('@sparkjsdev/spark');
  const root = new THREE.Group();
  const spark = new SparkRenderer({ renderer });
  spark.userData.h3helper = true;
  root.add(spark);
  const fileBytes = new Uint8Array(await bytes(src.url));
  const splat = new SplatMesh({ fileBytes, fileName: src.name });
  await splat.initialized;
  splat.quaternion.set(1, 0, 0, 0); // most capture tools are Y-down
  root.add(splat);
  return { root, clips: [], splat: true };
}

type Raw = Omit<Loaded, 'missing' | 'settled'>;

/**
 * Black that the author did not ask for:
 * - a texture that could not be found samples as black in WebGL and darkens everything it
 *   multiplies: it is replaced by a neutral 1x1 stand-in (white, flat normal, no emission),
 *   still listed as missing so Locate… works;
 * - a black base colour that only multiplied a texture which is now missing, or that every
 *   material of the file has (an exporter default), becomes neutral grey;
 * - vertex colours that are all black (an empty colour channel) are ignored.
 * A black colour that sits next to other colours, with no texture involved, is kept.
 */
const NEUTRAL: Record<string, number[]> = { normalMap: [128, 128, 255, 255], emissiveMap: [0, 0, 0, 255], bumpMap: [128, 128, 128, 255], displacementMap: [0, 0, 0, 255] };
export function isMissingTexture(t: THREE.Texture): boolean {
  return !!t.userData?.h3missing || !t.image || ((t.image as any).width === 0 && !(t as any).isDataTexture);
}
function fixBlack(root: THREE.Object3D) {
  const mats = new Set<THREE.Material>();
  root.traverse((o: any) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) mats.add(m);
    const c = o.geometry?.getAttribute?.('color') as THREE.BufferAttribute | undefined;
    if (c && (Array.isArray(o.material) ? o.material : [o.material]).some((m: any) => m?.vertexColors)) {
      let max = 0;
      const step = Math.max(1, Math.floor(c.count / 5000));
      for (let i = 0; i < c.count && max < 0.02; i += step) max = Math.max(max, c.getX(i), c.getY(i), c.getZ(i));
      if (max < 0.02) for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) { m.vertexColors = false; m.needsUpdate = true; }
    }
  });
  const black = (m: any) => m.color?.isColor && m.color.r + m.color.g + m.color.b < 0.01;
  const lostMap = new Set<THREE.Material>();
  for (const m of mats as Set<any>) {
    for (const k in m) {
      const t = m[k];
      if (!t?.isTexture || t.isRenderTargetTexture || t.userData?.h3missing || !isMissingTexture(t)) continue;
      const px = new Uint8Array(NEUTRAL[k] ?? [255, 255, 255, 255]);
      const stand = new THREE.DataTexture(px, 1, 1, THREE.RGBAFormat);
      stand.name = t.name || (t.image as any)?.src || '';
      stand.userData = { ...t.userData, h3missing: true, h3sourceName: t.name };
      stand.channel = t.channel;
      stand.colorSpace = t.colorSpace;
      stand.needsUpdate = true;
      m[k] = stand;
      m.needsUpdate = true;
      if (k === 'map') lostMap.add(m);
    }
  }
  const all = [...mats] as any[];
  const allBlack = all.length > 0 && all.every((m) => black(m) && !m.map);
  for (const m of all) {
    if (!black(m)) continue;
    if (lostMap.has(m) || (allBlack && !(m.emissive && m.emissive.r + m.emissive.g + m.emissive.b > 0))) {
      m.color.setRGB(0.6, 0.6, 0.6);
      m.userData.h3grey = true;
      m.needsUpdate = true;
    }
  }
}

export async function loadModel(src: Source, renderer: THREE.WebGLRenderer): Promise<Loaded> {
  const missing: string[] = [];
  const mgr = makeManager(src, missing);
  const raw = await loadRaw(src, renderer, mgr);
  const l = raw as Loaded;
  l.missing = missing;
  l.settled = (mgr as any).settled.then(() => {
    // textures whose image never arrived also count as missing
    l.root.traverse((o: any) => {
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) for (const k in m) {
        const t = m[k];
        if (t?.isTexture && !t.image && !t.isRenderTargetTexture && !missing.includes(t.name || k)) missing.push(`${m.name || 'material'}: ${k}`);
      }
    });
    fixBlack(l.root);
  });
  return l;
}

async function loadRaw(src: Source, renderer: THREE.WebGLRenderer, mgr: THREE.LoadingManager): Promise<Raw> {
  const ext = extOf(src.name);
  const url = src.url;
  const J = 'three/examples/jsm/loaders/';
  switch (ext) {
    case 'gltf': case 'glb': {
      const l = await gltfLoader(mgr, renderer);
      const g = await l.loadAsync(url);
      return { root: g.scene, clips: g.animations, flipV: true };
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
      const o = await new FBXLoader(mgr).loadAsync(url);
      return { root: o, clips: o.animations, unitHint: 0.01 }; // FBX is centimeters in practice
    }
    case 'obj': {
      const [{ OBJLoader }, { MTLLoader }] = await Promise.all([
        import('three/examples/jsm/loaders/OBJLoader.js'),
        import('three/examples/jsm/loaders/MTLLoader.js'),
      ]);
      const l = new OBJLoader(mgr);
      const text = await (await fetch(url)).text();
      const mtlName = /^mtllib\s+(.+)$/m.exec(text)?.[1]?.trim();
      if (mtlName) {
        try {
          const mtlUrl = src.files ? src.files.get(baseOf(mtlName)) : new URL(mtlName, url).href;
          if (mtlUrl) {
            const mtl = await new MTLLoader(mgr).setResourcePath(new URL('.', url).href).loadAsync(mtlUrl);
            mtl.preload();
            l.setMaterials(mtl);
          }
        } catch { /* no mtl — default material */ }
      }
      const o = l.parse(text);
      o.traverse((c: any) => { if (c.isMesh && !c.material?.map && !mtlName) c.material = stdMat(); });
      return { root: o, clips: [] };
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const g = await new STLLoader(mgr).loadAsync(url);
      return { root: geoToObject(g, src.name), clips: [] };
    }
    case 'ply': {
      if (await isSplatPLY(url)) return loadSplat(src, renderer);
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      const g = await new PLYLoader(mgr).loadAsync(url);
      return { root: g.getIndex() ? geoToObject(g, src.name) : points(g, src.name), clips: [] };
    }
    case 'splat': case 'spz': case 'ksplat': case 'sog':
      return loadSplat(src, renderer);
    case 'dae': {
      const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
      const c = await new ColladaLoader(mgr).loadAsync(url);
      return { root: c!.scene, clips: (c!.scene as any).animations ?? [] };
    }
    case '3ds': {
      const { TDSLoader } = await import('three/examples/jsm/loaders/TDSLoader.js');
      return { root: await new TDSLoader(mgr).loadAsync(url), clips: [] };
    }
    case 'usd': case 'usda': case 'usdc': case 'usdz': {
      const [{ USDLoader }] = await Promise.all([import('three/examples/jsm/loaders/USDLoader.js'), import('./usdFix')]);
      const o = await new USDLoader(mgr).loadAsync(url);
      return { root: o, clips: (o as any).animations ?? [] };
    }
    case '3mf': {
      const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
      return { root: await new ThreeMFLoader(mgr).loadAsync(url), clips: [] };
    }
    case 'wrl': case 'vrml': {
      const { VRMLLoader } = await import('three/examples/jsm/loaders/VRMLLoader.js');
      return { root: await new VRMLLoader(mgr).loadAsync(url), clips: [] };
    }
    case 'vtk': case 'vtp': {
      const { VTKLoader } = await import('three/examples/jsm/loaders/VTKLoader.js');
      const g = await new VTKLoader(mgr).loadAsync(url);
      return { root: geoToObject(g, src.name), clips: [] };
    }
    case 'pcd': {
      const { PCDLoader } = await import('three/examples/jsm/loaders/PCDLoader.js');
      return { root: await new PCDLoader(mgr).loadAsync(url), clips: [] };
    }
    case 'xyz': case 'pts': {
      const { XYZLoader } = await import('three/examples/jsm/loaders/XYZLoader.js');
      const g = await new XYZLoader(mgr).loadAsync(url);
      return { root: points(g, src.name), clips: [] };
    }
    case 'drc': {
      const { DRACOLoader } = await import('three/examples/jsm/loaders/DRACOLoader.js');
      const l = new DRACOLoader(mgr).setDecoderPath(LIB('draco/'));
      const g = await l.loadAsync(url);
      return { root: geoToObject(g, src.name), clips: [] };
    }
    case '3dm': {
      const { Rhino3dmLoader } = await import('three/examples/jsm/loaders/3DMLoader.js');
      const l = new Rhino3dmLoader(mgr).setLibraryPath(LIB('rhino3dm/'));
      return { root: await l.loadAsync(url), clips: [] };
    }
    case 'lwo': {
      const { LWOLoader } = await import('three/examples/jsm/loaders/LWOLoader.js');
      const r = await new LWOLoader(mgr).loadAsync(url);
      const g = new THREE.Group();
      r.meshes.forEach((m: THREE.Object3D) => g.add(m));
      return { root: g, clips: [] };
    }
    case 'amf': {
      const { AMFLoader } = await import('three/examples/jsm/loaders/AMFLoader.js');
      return { root: await new AMFLoader(mgr).loadAsync(url), clips: [] };
    }
    case 'gcode': {
      const { GCodeLoader } = await import('three/examples/jsm/loaders/GCodeLoader.js');
      return { root: await new GCodeLoader(mgr).loadAsync(url), clips: [] };
    }
    case 'kmz': {
      const { KMZLoader } = await import('three/examples/jsm/loaders/KMZLoader.js');
      return { root: (await new KMZLoader(mgr).loadAsync(url)).scene, clips: [] };
    }
    case 'md2': {
      const { MD2Loader } = await import('three/examples/jsm/loaders/MD2Loader.js');
      const g = await new MD2Loader(mgr).loadAsync(url);
      const m = new THREE.Mesh(g, stdMat());
      m.morphTargetInfluences = [];
      m.updateMorphTargets();
      return { root: m, clips: (g as any).animations ?? [] };
    }
    case 'vox': {
      const { VOXLoader } = await import('three/examples/jsm/loaders/VOXLoader.js');
      const r: any = await new VOXLoader(mgr).loadAsync(url);
      return { root: r.scene ?? r, clips: [] };
    }
    case 'bvh': {
      const { BVHLoader } = await import('three/examples/jsm/loaders/BVHLoader.js');
      const r = await new BVHLoader(mgr).loadAsync(url);
      const root = new THREE.Group();
      const helper = new THREE.SkeletonHelper(r.skeleton.bones[0]);
      root.add(r.skeleton.bones[0]);
      root.add(helper);
      return { root, clips: [r.clip] };
    }
    case 'off': {
      const g = parseOFF(await (await fetch(url)).text());
      return { root: geoToObject(g, src.name), clips: [] };
    }
    case 'step': case 'stp': case 'iges': case 'igs': case 'brep': case 'brp':
      return loadOCCT(src, ext);
    case 'dwg': case 'dxf': {
      const { loadDWG } = await import('./dwg/dwg');
      const data = new Uint8Array(await bytes(url));
      try {
        const r = await loadDWG(data, undefined, triangulate, ext === 'dxf');
        if (Object.keys(r.stats).length) console.info(ext.toUpperCase(), src.name, r.stats);
        return { root: r.root, clips: [], unitHint: r.unitHint };
      } catch (e) {
        if (ext !== 'dxf') throw e;
        console.warn('LibreDWG could not read the DXF, trying Assimp:', e);
        return loadAssimp(src, mgr, renderer);
      }
    }
    case 'sat': case 'sab': {
      // bare ACIS files (the solid modeler behind DWG 3D solids)
      const { acisToMesh } = await import('./dwg/acis');
      const raw = new Uint8Array(await bytes(url));
      const text = ext === 'sat' && raw[0] !== 0x41 /* 'A'SM/ACIS BinaryFile */;
      const m = acisToMesh(text ? new TextDecoder('latin1').decode(raw) : raw, triangulate);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(m.nrm, 3));
      geo.setIndex(m.idx);
      const mesh = new THREE.Mesh(geo, stdMat());
      mesh.name = src.name.replace(/\.[^.]+$/, '');
      const root = new THREE.Group();
      root.name = src.name;
      root.rotation.x = -Math.PI / 2; // ACIS models are Z-up
      root.add(mesh);
      return { root, clips: [] };
    }
    default:
      void J;
      return loadAssimp(src, mgr, renderer);
  }
}

/**
 * Load an image file into a texture (sRGB for LDR, linear for HDR).
 * `vUp` (default) samples with V up like Blender/Maya/OBJ/FBX/USD; pass false for glTF materials.
 */
export async function loadTexture(src: Source, renderer: THREE.WebGLRenderer, vUp = true): Promise<THREE.Texture> {
  const ext = extOf(src.name);
  const mgr = makeManager(src);
  let t: THREE.Texture;
  if (ext === 'hdr') {
    const { HDRLoader } = await import('three/examples/jsm/loaders/HDRLoader.js');
    t = await new HDRLoader(mgr).loadAsync(src.url);
  } else if (ext === 'exr') {
    const { EXRLoader } = await import('three/examples/jsm/loaders/EXRLoader.js');
    t = await new EXRLoader(mgr).loadAsync(src.url);
  } else if (ext === 'tga') {
    const { TGALoader } = await import('three/examples/jsm/loaders/TGALoader.js');
    t = await new TGALoader(mgr).loadAsync(src.url);
    t.colorSpace = THREE.SRGBColorSpace;
  } else if (ext === 'dds') {
    const { DDSLoader } = await import('three/examples/jsm/loaders/DDSLoader.js');
    t = await new DDSLoader(mgr).loadAsync(src.url);
    t.colorSpace = THREE.SRGBColorSpace;
  } else if (ext === 'ktx2') {
    const { KTX2Loader } = await import('three/examples/jsm/loaders/KTX2Loader.js');
    t = await new KTX2Loader(mgr).setTranscoderPath(LIB('basis/')).detectSupport(renderer).loadAsync(src.url);
  } else if (ext === 'tif' || ext === 'tiff') {
    const { TIFFLoader } = await import('three/examples/jsm/loaders/TIFFLoader.js');
    t = await new TIFFLoader(mgr).loadAsync(src.url);
    t.colorSpace = THREE.SRGBColorSpace;
  } else {
    const blob = await (await fetch(src.url)).blob();
    const bmp = await createImageBitmap(blob, { imageOrientation: vUp ? 'flipY' : 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    t = new THREE.Texture(bmp as any);
    t.flipY = false;
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
  }
  if (!(t as any).isCompressedTexture && !(t instanceof THREE.Texture && t.image instanceof ImageBitmap)) t.flipY = vUp;
  // orientation of the pixels as uploaded: true = row 0 is the bottom (v = 0)
  if (!(t as any).isCompressedTexture) t.userData.vUp = vUp;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  t.name = src.name;
  return t;
}

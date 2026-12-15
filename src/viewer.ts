import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ViewHelper } from 'three/examples/jsm/helpers/ViewHelper.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { softStudio, contrastStudio, neutralDome } from './envScenes';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { U, TexMode, ensureViewAttributes, patchMaterial, makeLabelAtlas } from './shaderPatch';
import { meshesOf, listUVChannels, selectUVChannel, uvBounds, computeUVStats, triangleRatio, udimGridGeometry, UVIndex, ratioOf } from './uvTools';
import type { Loaded } from './loaders';
import { AOPipeline, type AOMode } from './ao';
import { inspectMesh, disposeInspection, poseSeams, type MeshInspection, type UVIssueStats } from './inspect';
import { PosedVectorsHelper } from './vectorsHelper';

export interface CameraState { pos: number[]; target: number[] }
export type MapSlot = 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap' | 'aoMap' | 'emissiveMap' | 'alphaMap' | 'bumpMap';

interface DocRT {
  meshes: THREE.Mesh[];
  wires: THREE.Mesh[];
  uvChannels: string[];
  uvChannel: string;
  stats: ReturnType<typeof computeUVStats> | null;
  mixer: THREE.AnimationMixer | null;
  action: THREE.AnimationAction | null;
  playing: boolean;
  clip: number;
  insp: Map<string, MeshInspection[]>; // per UV channel
  helpers: THREE.Object3D[];
}

export type ViewMode = 'model' | 'uv';

export const MAP_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap',
  'displacementMap', 'specularMap', 'clearcoatMap', 'clearcoatNormalMap', 'transmissionMap', 'sheenColorMap', 'lightMap'];

export const HDRIS = [
  { id: 'soft', name: 'Studio soft (procedural)', file: '', scene: softStudio },
  { id: 'contrast', name: 'Studio contrast (procedural)', file: '', scene: contrastStudio },
  { id: 'neutral', name: 'Neutral grey (procedural)', file: '', scene: neutralDome },
  { id: 'room', name: 'Room (procedural, bright)', file: '', scene: () => new RoomEnvironment() },
  { id: 'mono', name: 'Grey photo studio', file: 'hdri/monochrome_studio_02_1k.hdr' },
  { id: 'ferndale', name: 'Interior studio', file: 'hdri/ferndale_studio_04_1k.hdr' },
  { id: 'quarry', name: 'Outdoor day', file: 'hdri/quarry_01_1k.hdr' },
  { id: 'night', name: 'Night', file: 'hdri/moonless_golf_1k.hdr' },
] as { id: string; name: string; file: string; scene?: () => THREE.Scene }[];

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class Viewer {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  content = new THREE.Group();
  meshes: THREE.Mesh[] = [];
  uvChannels: string[] = [];
  uvChannel = 'uv';
  loaded: Loaded | null = null;

  view: ViewMode = 'model';
  texMode: number = TexMode.Material;
  wireOnModel = false;
  wireInUV = true;
  /** meters per file unit (how the file's numbers are read) */
  units = 1;
  /** meters per display unit (lengths and densities are shown in it) */
  dispUnits = 1;
  /** texture resolution for texel density; 0 = auto (largest base color texture of the model) */
  texRes = 0;
  get densityRes(): number {
    if (this.texRes) return this.texRes;
    let best = 0;
    for (const m of this.meshes) {
      for (const mat of (Array.isArray(m.material) ? m.material : [m.material]) as any[]) {
        const img = mat?.userData?.h3orig?.map?.image ?? mat?.map?.image;
        if (img && !mat.map?.userData?.h3missing) best = Math.max(best, img.width || 0, img.height || 0);
      }
    }
    return best || 2048;
  }
  /** px per display unit for a UV ratio given in UV units per file unit */
  pxPer(ratio: number): number { return (ratio * this.densityRes / this.units) * this.dispUnits; }
  /** a length in file units, converted to display units */
  toDisp(len: number): number { return (len * this.units) / this.dispUnits; }
  stats: ReturnType<typeof computeUVStats> | null = null;
  onChange: () => void = () => {};

  private grid: THREE.GridHelper | null = null;
  private showGrid = true;
  private udimLines: THREE.LineSegments;
  private wireMat: THREE.MeshBasicMaterial;
  private selWireMat: THREE.MeshBasicMaterial;
  wires: THREE.Mesh[] = [];
  private plane: THREE.Mesh;
  private planeUniforms: typeof U;
  private morphFrom = 0;
  private morphTo = 0;
  private morphStart = 0;
  morphDur = 450;
  private dirty = true;
  private clock = new THREE.Timer();
  private envCache = new Map<string, THREE.Texture>();
  private envTex: THREE.Texture | null = null;
  private bgMode = 'dark';
  private savedCam: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;

  viewHelper: ViewHelper;
  showGizmo = true;
  mixer: THREE.AnimationMixer | null = null;
  action: THREE.AnimationAction | null = null;
  playing = false;
  speed = 1;
  userTex: THREE.Texture | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // glass (transmission) samples a copy of the scene: render it at ~2x on standard-DPI screens so
    // what is seen through refracting surfaces stays sharp and antialiased
    this.renderer.transmissionResolutionScale = Math.max(1, 2 / this.renderer.getPixelRatio());
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    this.camera.position.set(2, 1.5, 3);
    // orthographic view: same camera and controls, an orthographic projection sized to the
    // view at the orbit target, so framing matches and dolly still zooms
    const perspUpdate = this.camera.updateProjectionMatrix.bind(this.camera);
    this.camera.updateProjectionMatrix = () => {
      const cam = this.camera;
      if (!this.ortho) { perspUpdate(); return; }
      const d = this.controls ? cam.position.distanceTo(this.controls.target) : 5;
      const h = (d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / (cam.zoom || 1);
      const w = h * cam.aspect;
      cam.projectionMatrix.makeOrthographic(-w, w, h, -h, cam.near, cam.far);
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      this.orthoDist = d;
    };
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.15;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.controls.addEventListener('start', () => this.dropCamOverride());
    // Blender-style mouse: MMB orbit, Shift+MMB pan (OrbitControls pans on rotate+Shift), wheel zoom
    this.controls.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
    this.viewHelper = new ViewHelper(this.camera, canvas);
    this.viewHelper.location = { top: 46, right: 8, bottom: 0, left: null };
    this.viewHelper.setLabels('X', 'Y', 'Z');
    this.scene.add(this.content);
    this.scene.background = new THREE.Color(0x1b1b1b);

    U.uLabels.value = makeLabelAtlas();

    this.wireMat = new THREE.MeshBasicMaterial({ wireframe: true, color: 0x0b0b0b, transparent: true, depthWrite: false, toneMapped: false });
    patchMaterial(this.wireMat, { mode: 'wire' });
    this.selWireMat = new THREE.MeshBasicMaterial({ wireframe: true, color: 0x35d0ff, transparent: true, depthWrite: false, toneMapped: false });
    patchMaterial(this.selWireMat, { mode: 'wire' });

    this.udimLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    this.udimLines.matrixAutoUpdate = false;
    this.udimLines.frustumCulled = false;
    this.udimLines.renderOrder = 2;
    this.scene.add(this.udimLines);

    // Texture plane: its own copy of the uniforms so it can show a different texture mode.
    this.planeUniforms = { ...U, uTexMode: { value: TexMode.User }, uMorph: { value: 0 }, uMatView: { value: 0 } };
    const pm = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, toneMapped: false });
    const pu = this.planeUniforms;
    pm.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, pu);
    };
    patchMaterial(pm);
    const pmPrev = pm.onBeforeCompile;
    pm.onBeforeCompile = (s, r) => { pmPrev.call(pm, s, r); Object.assign(s.uniforms, pu); };
    pm.customProgramCacheKey = () => 'h3plane';
    // Texture backdrop of the UV view: covers UV tile 0..1, placed with the layout's basis.
    const pg = new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0);
    ensureViewAttributes(pg);
    this.plane = new THREE.Mesh(pg, pm);
    this.plane.visible = false;
    this.plane.matrixAutoUpdate = false;
    this.plane.frustumCulled = false;
    this.plane.userData.h3helper = true;
    // Drawn first as a pure background (no depth): the morphing mesh never cuts through it.
    // (opaque pass so it comes before the meshes; custom blending keeps texture alpha over the checker)
    pm.transparent = false;
    pm.blending = THREE.CustomBlending;
    pm.depthTest = false;
    pm.depthWrite = false;
    this.plane.renderOrder = -10;
    this.scene.add(this.plane);
    // checkerboard backdrop shows texture alpha
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0), new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: 'uniform vec2 uAsp; varying vec2 vU; void main(){ vec2 c=floor(vU*uAsp*16.); float k=mod(c.x+c.y,2.); gl_FragColor=vec4(vec3(mix(0.18,0.26,k)),1.); }',
      uniforms: { uAsp: { value: new THREE.Vector2(1, 1) } },
    }));
    bg.position.z = -1;
    bg.renderOrder = -11;
    (bg.material as THREE.ShaderMaterial).depthTest = false;
    (bg.material as THREE.ShaderMaterial).depthWrite = false;
    bg.frustumCulled = false;
    bg.userData.h3helper = true;
    this.plane.add(bg);

    this.setGrid(1, 0);
    this.setEnvironment('soft');
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  invalidate() { this.dirty = true; }

  resize() {
    const c = this.renderer.domElement;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    // UI scale (WebView zoom) changes devicePixelRatio: keep the canvas sharp
    const pr = Math.min(window.devicePixelRatio, 2);
    if (pr !== this.renderer.getPixelRatio()) {
      this.renderer.setPixelRatio(pr);
      this.renderer.transmissionResolutionScale = Math.max(1, 2 / pr);
    }
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.ao?.setSize();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- ambient occlusion
  aoMode: AOMode = 'off';
  private ao: AOPipeline | null = null;

  setAO(mode: AOMode) {
    this.aoMode = mode;
    if (mode !== 'off' && !this.ao) {
      this.ao = new AOPipeline(this.renderer, this.scene, this.camera);
      this.ao.setStrength(this.aoStrength);
      this.ao.setOrtho(this.ortho);
      this.syncAO();
    }
    if (this.ao) this.ao.mode = mode;
    this.dirty = true;
  }

  aoStrength = 1;
  setAOStrength(k: number) {
    this.aoStrength = k;
    this.ao?.setStrength(k);
    this.dirty = true;
  }

  /** RTAO refinement 0..1, -1 while waiting or not in RTAO mode. */
  get aoProgress(): number { return this.ao && this.aoMode === 'rt' ? this.ao.rtProgress : -1; }
  get aoFailed(): boolean { return !!this.ao?.rtFailed; }
  /** AO is drawn only in the shaded model view. */
  get aoApplies(): boolean { return U.uMorph.value === 0 && !this.wireDisplay && !this.ghostActive; }

  /** Empties the viewport (no model shown); open models stay in memory. */
  clear() {
    this.highlightTri(null);
    if (this.view === 'uv' && this.loaded) this.setView('model', true);
    this.detach();
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }

  /** Short status line for the UI ('' when nothing to show). */
  get aoStatus(): string {
    if (this.aoMode === 'off' || !this.ao) return '';
    if (U.uMorph.value !== 0 || this.wireDisplay) return 'AO: model view only';
    if (this.ghostActive) return 'AO: off in ghost mode';
    if (this.aoMode === 'ssao') return 'SSAO';
    if (this.ao.rtFailed) return 'RTAO not supported on this GPU';
    const p = this.ao.rtProgress;
    return p < 0 ? 'RTAO: waiting for the view to stop (SSAO meanwhile)' : p >= 1 ? 'RTAO: done' : `RTAO: ${Math.round(p * 100)}%`;
  }

  private syncAO() {
    if (!this.ao) return;
    this.ao.setMeshes(this.meshes);
    this.ao.setScale(this.bounds().getBoundingSphere(new THREE.Sphere()).radius);
  }

  // ---------------------------------------------------------------- model
  /** Runtime state kept per open model, so switching tabs is instant. */
  private rt = new WeakMap<Loaded, DocRT>();

  /** Shows `l` (attaching it the first time). The previous model stays in memory. */
  setModel(l: Loaded, opts: { frame?: boolean } = {}) {
    // the caller re-enters the UV view after restoring this file's camera
    this.highlightTri(null);
    if (this.view === 'uv') this.setView('model', true);
    this.detach();
    let r = this.rt.get(l);
    const first = !r;
    if (!r) {
      const meshes = meshesOf(l.root);
      r = { meshes, wires: [], uvChannels: listUVChannels(meshes), uvChannel: 'uv', stats: null, mixer: null, action: null, playing: false, clip: 0, insp: new Map(), helpers: [] };
      r.uvChannel = r.uvChannels[0] ?? 'uv';
      for (const m of meshes) {
        ensureViewAttributes(m.geometry);
        m.frustumCulled = false;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          mat.polygonOffset = true;
          mat.polygonOffsetFactor = 1;
          mat.polygonOffsetUnits = 1;
          patchMaterial(mat);
        }
        r.wires.push(this.addWire(m));
      }
      if (l.clips.length) r.mixer = new THREE.AnimationMixer(l.root);
      this.rt.set(l, r);
    }
    this.loaded = l;
    this.cur = r;
    this.content.add(l.root);
    this.meshes = r.meshes;
    this.wires = r.wires;
    this.uvChannels = r.uvChannels;
    this.uvChannel = r.uvChannel;
    selectUVChannel(this.meshes, this.uvChannel, !!l.flipV);
    if (!r.stats) this.recomputeStats(); else { this.stats = r.stats; U.uDensRef.value = r.stats.median; }
    this.mixer = r.mixer;
    if (first && l.clips.length) this.playClip(0);
    else { this.action = r.action; this.playing = r.playing; }
    if (first || opts.frame) this.frame();
    else this.setGrid(this.bounds().getBoundingSphere(new THREE.Sphere()).radius, this.bounds().min.y);
    this.applyGhost();
    this.selected.clear();
    this.selObject = null;
    this.applyFaceVis();
    this.applyFilter();
    this.applyNormalFlip();
    this.syncAO();
    this.updateWireVis();
    this.refreshInspection();
    this.dirty = true;
    this.onChange();
  }

  private cur: DocRT | null = null;

  /** Removes the current model from the scene, keeping it in memory. */
  detach() {
    const l = this.loaded, r = this.cur;
    if (!l || !r) return;
    r.uvChannel = this.uvChannel;
    r.action = this.action;
    r.playing = this.playing;
    this.clearHelpers();
    this.content.remove(l.root);
    this.loaded = null;
    this.cur = null;
    this.meshes = [];
    this.wires = [];
    this.stats = null;
    this.mixer = null;
    this.action = null;
    this.playing = false;
  }

  /** Frees GPU memory of a model that is no longer open anywhere. */
  disposeModel(l: Loaded) {
    if (this.loaded === l) this.detach();
    const r = this.rt.get(l);
    r?.mixer?.stopAllAction();
    r?.insp.forEach((list) => list.forEach(disposeInspection));
    this.rt.delete(l);
    l.root.traverse((o: any) => {
      if (o.userData?.h3helper) return;
      o.geometry?.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        for (const k in m) if (m[k]?.isTexture) m[k].dispose();
        m.dispose();
      }
      o.dispose?.();
    });
    if (!this.loaded) this.onChange();
  }

  private addWire(m: THREE.Mesh): THREE.Mesh {
    let w: THREE.Mesh;
    if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
      const sm = m as THREE.SkinnedMesh;
      const s = new THREE.SkinnedMesh(sm.geometry, this.wireMat);
      s.bindMode = sm.bindMode;
      s.bind(sm.skeleton, sm.bindMatrix);
      w = s;
    } else {
      w = new THREE.Mesh(m.geometry, this.wireMat);
    }
    if (m.morphTargetInfluences) {
      w.morphTargetInfluences = m.morphTargetInfluences;
      w.morphTargetDictionary = m.morphTargetDictionary;
    }
    w.userData.h3helper = true;
    w.frustumCulled = false;
    w.renderOrder = 1;
    w.raycast = () => {};
    m.add(w);
    return w;
  }

  private updateWireVis() {
    const m = U.uMorph.value;
    const on = m > 0.001 ? this.wireInUV : this.wireOnModel;
    const showAll = on || this.wireDisplay;
    for (const w of this.wires) {
      const sel = this.selected.has(w.parent as THREE.Mesh);
      w.material = sel ? this.selWireMat : this.wireMat;
      w.renderOrder = sel ? 2 : 1;
      w.visible = (showAll || sel) && w.parent!.visible;
    }
    // accent-blue wire on the model (readable on both dark and light materials), light wire on the layout
    this.wireMat.color.setRGB(0.25, 0.6, 1.0).lerp(new THREE.Color(0.88, 0.88, 0.88), m);
    if (this.wireDisplay && m < 0.001) this.wireMat.color.setRGB(0.75, 0.8, 0.88);
    U.uWireOpacity.value = this.wireDisplay ? 0.55 : m > 0.001 ? 0.7 : 0.75;
    for (const h of this.helpers) if (h.userData.h3modelOnly) h.visible = m < 0.001 && this.view === 'model';
  }

  setUVChannel(name: string) {
    this.uvChannel = name;
    if (this.cur) this.cur.uvChannel = name;
    selectUVChannel(this.meshes, name, !!this.loaded?.flipV);
    this.recomputeStats();
    if (this.view === 'uv') this.layoutUV();
    this.refreshInspection();
    this.dirty = true;
    this.onChange();
  }

  recomputeStats() {
    this.stats = this.meshes.length ? computeUVStats(this.meshes) : null;
    if (this.cur) this.cur.stats = this.stats;
    U.uDensRef.value = this.stats?.median ?? 1;
  }

  // ---------------------------------------------------------------- inspection
  inspect = { seams: false, issues: false, normals: false, tangents: false, skeleton: false };
  issueStats: UVIssueStats | null = null;
  private helpers: THREE.Object3D[] = [];
  /** Length multiplier for the normal / tangent lines. */
  helperScale = 1;
  setHelperScale(k: number) {
    this.helperScale = k;
    if (this.inspect.normals || this.inspect.tangents) this.refreshInspection();
  }

  setInspect(k: keyof Viewer['inspect'], v: boolean) {
    this.inspect[k] = v;
    this.refreshInspection();
    this.onChange();
  }

  private clearHelpers() {
    for (const h of this.helpers) {
      h.removeFromParent();
      if (h.userData.h3dispose) (h as any).dispose?.();
    }
    this.helpers = [];
  }

  /** UV inspection results of the current UV set, per mesh (empty until seams or issues were shown once). */
  get inspections(): { mesh: THREE.Mesh; stats: UVIssueStats }[] {
    const list = this.cur?.insp.get(this.uvChannel);
    return list ? list.map((ins, i) => ({ mesh: this.meshes[i], stats: ins.stats })) : [];
  }

  /** Rebuilds seam/issue overlays and normal/tangent/skeleton helpers for the current model. */
  refreshInspection() {
    this.clearHelpers();
    const r = this.cur, l = this.loaded;
    this.issueStats = null;
    if (!r || !l) return;
    if (this.inspect.seams || this.inspect.issues) {
      let list = r.insp.get(this.uvChannel);
      if (!list) {
        list = this.meshes.map((m) => inspectMesh(m));
        r.insp.set(this.uvChannel, list);
      }
      const tot: UVIssueStats = { tris: 0, flipped: 0, overlapped: 0, seamEdges: 0, borderEdges: 0 };
      list.forEach((ins, i) => {
        const m = this.meshes[i];
        for (const k of Object.keys(tot) as (keyof UVIssueStats)[]) tot[k] += ins.stats[k];
        if (this.inspect.seams && ins.seams) { m.add(ins.seams); ins.seams.visible = m.visible; this.helpers.push(ins.seams); }
        if (this.inspect.issues && ins.issues) { m.add(ins.issues); ins.issues.visible = m.visible; this.helpers.push(ins.issues); }
      });
      this.issueStats = tot;
    }
    const b = this.bounds();
    const len = b.getSize(new THREE.Vector3()).length() * 0.012 * this.helperScale;
    let budget = 400_000; // vertices, keeps helpers cheap on dense meshes
    for (const m of this.meshes) {
      if (!m.visible) continue;
      const n = m.geometry.getAttribute('position').count;
      if (n > budget) continue;
      if (this.inspect.normals && m.geometry.getAttribute('normal')) {
        const h = new PosedVectorsHelper(m, len, 'normal', 0x5cd16a);
        h.userData.h3modelOnly = true;
        h.userData.h3dispose = true;
        h.userData.h3helper = true;
        this.scene.add(h);
        this.helpers.push(h);
        budget -= n;
      }
      if (this.inspect.tangents) {
        const g = m.geometry;
        if (!g.getAttribute('tangent') && g.getIndex() && g.getAttribute('normal') && g.getAttribute('uv')) {
          try { g.computeTangents(); } catch { /* degenerate UVs */ }
        }
        if (g.getAttribute('tangent')) {
          const h = new PosedVectorsHelper(m, len, 'tangent', 0xff9a3d);
          h.userData.h3modelOnly = true;
          h.userData.h3dispose = true;
          h.userData.h3helper = true;
          this.scene.add(h);
          this.helpers.push(h);
          budget -= n;
        }
      }
    }
    if (this.inspect.skeleton) {
      l.root.traverse((o) => {
        const sm = o as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh && !this.helpers.some((h) => (h as any).root === sm.skeleton.bones[0])) {
          const h = new THREE.SkeletonHelper(sm.skeleton.bones[0].parent ?? sm.skeleton.bones[0]);
          h.userData.h3modelOnly = true;
          h.userData.h3dispose = true;
          h.userData.h3helper = true;
          (h.material as THREE.LineBasicMaterial).depthTest = false;
          h.renderOrder = 5;
          this.scene.add(h);
          this.helpers.push(h);
        }
      });
    }
    this.poseHelpers();
    this.updateWireVis();
    this.dirty = true;
  }

  /** Seams on skinned or morphed meshes follow the animation (CPU, seams only). */
  poseHelpers() {
    for (const h of this.helpers) {
      if (h instanceof PosedVectorsHelper) { if (h.isAnimated) h.update(); continue; }
      const m = h.parent as THREE.Mesh | null;
      if (m && (h as THREE.LineSegments).isLineSegments && ((m as THREE.SkinnedMesh).isSkinnedMesh || m.morphTargetInfluences)) {
        poseSeams(h as THREE.LineSegments, m);
      }
    }
  }

  /** Visibility / isolate from the scene tree. */
  setVisible(o: THREE.Object3D, v: boolean) {
    o.visible = v;
    this.afterVisibility();
  }

  isolate(o: THREE.Object3D | null) {
    if (!this.loaded) return;
    if (!o) {
      this.loaded.root.traverse((x) => { if (!x.userData.h3helper) x.visible = true; });
    } else {
      const keep = new Set<THREE.Object3D>();
      o.traverse((x) => keep.add(x));
      o.traverseAncestors((x) => keep.add(x));
      this.loaded.root.traverse((x) => {
        if (x.userData.h3helper) return;
        if ((x as THREE.Mesh).isMesh || (x as THREE.Points).isPoints || (x as THREE.Line).isLine) x.visible = keep.has(x);
        else if (keep.has(x)) x.visible = true;
      });
    }
    this.afterVisibility();
  }

  private afterVisibility() {
    this.ao?.invalidateGeometry();
    this.updateWireVis();
    this.refreshInspection();
    if (this.view === 'uv') this.layoutUV();
    this.dirty = true;
    this.onChange();
  }

  /** Selected meshes are drawn with a highlighted wireframe (works in UV view too). */
  selected = new Set<THREE.Mesh>();
  selObject: THREE.Object3D | null = null;
  select(o: THREE.Object3D | null) {
    this.selected.clear();
    this.selObject = o;
    o?.traverse((x) => { if ((x as THREE.Mesh).isMesh && !x.userData.h3helper) this.selected.add(x as THREE.Mesh); });
    this.updateWireVis();
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }

  /** See-through wireframe display without surfaces. */
  wireDisplay = false;
  setWireDisplay(v: boolean) {
    this.wireDisplay = v;
    this.applyFaceVis();
    this.wireMat.depthTest = !v;
    this.selWireMat.depthTest = !v;
    this.updateWireVis();
    this.dirty = true;
    this.onChange();
  }

  /** Surfaces are hidden in wireframe display, and in the UV view when "faces" is off. */
  uvFaces = true;
  private applyFaceVis() {
    const flat = this.view === 'uv' && U.uMorph.value > 0.999;
    const hide = this.wireDisplay || (!this.uvFaces && flat);
    for (const m of this.meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        mat.visible = !hide;
        // All faces of the flat layout lie in one plane: overlapping islands would z-fight.
        // Without the depth test they simply draw in a stable order.
        // (depth func ALWAYS, not depthTest = false: WebGL skips depth writes without the test,
        // and the texture backdrop behind the layout would then cover the faces)
        if (flat) {
          if (mat.userData.h3depth === undefined) mat.userData.h3depth = mat.depthFunc;
          mat.depthFunc = THREE.AlwaysDepth;
        } else if (mat.userData.h3depth !== undefined) {
          mat.depthFunc = mat.userData.h3depth;
          delete mat.userData.h3depth;
        }
      }
    }
  }

  setUVFaces(v: boolean) {
    this.uvFaces = v;
    this.applyFaceVis();
    this.dirty = true;
  }

  /** Nearest-neighbour sampling: see individual texels of stylized / low-res textures. */
  nearest = false;
  setNearest(v: boolean) {
    this.nearest = v;
    this.applyFilter();
    this.dirty = true;
  }

  private applyFilter() {
    const texs = new Set<THREE.Texture>();
    if (this.userTex) texs.add(this.userTex);
    for (const m of this.meshes) {
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        for (const k in mat) { const t = (mat as any)[k]; if (t?.isTexture && !t.isRenderTargetTexture) texs.add(t); }
      }
    }
    const f = this.nearest ? THREE.NearestFilter : THREE.LinearFilter;
    for (const t of texs) {
      if (t.magFilter === f || (t as any).isCubeTexture) continue;
      t.magFilter = f;
      t.needsUpdate = true;
    }
  }

  /** Flip the green channel of normal maps (DirectX-style maps). */
  normalFlipY = false;
  setNormalFlipY(v: boolean) {
    this.normalFlipY = v;
    this.applyNormalFlip();
    this.dirty = true;
  }

  private applyNormalFlip() {
    U.uNormFlipY.value = this.normalFlipY ? 1 : 0;
    for (const m of this.meshes) {
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        const sm = mat as THREE.MeshStandardMaterial;
        if (!sm.normalScale) continue;
        if (sm.userData.h3ny === undefined) sm.userData.h3ny = sm.normalScale.y;
        sm.normalScale.y = sm.userData.h3ny * (this.normalFlipY ? -1 : 1);
      }
    }
  }

  /** Textures in use per slot, on the selection (or everything). */
  mapsInUse(): { slot: string; count: number; names: string[] }[] {
    const targets = this.selected.size ? [...this.selected] : this.meshes;
    const by = new Map<string, Set<THREE.Texture>>();
    for (const m of targets) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const k of MAP_SLOTS) { const t = (mat as any)[k]; if (t?.isTexture) { if (!by.has(k)) by.set(k, new Set()); by.get(k)!.add(t); } }
    }
    return [...by].map(([slot, set]) => ({ slot, count: set.size, names: [...set].map((t) => t.name || '(embedded)') }));
  }

  /** Removes the texture of a slot from the selection (or all materials). */
  removeSlot(slot: string) {
    const targets = this.selected.size ? [...this.selected] : this.meshes;
    for (const m of targets) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) this.removeMap(mat, slot);
  }

  /** Keeps the texture a slot had when the file was loaded, before the first change. */
  private rememberOriginal(mat: THREE.Material, slot: string) {
    const o = (mat.userData.h3orig ??= {}) as Record<string, THREE.Texture | null>;
    if (!(slot in o)) o[slot] = (mat as any)[slot] ?? null;
  }

  // ---------------------------------------------------------------- texture channel masks
  /** Channels shown for a slot ("RGBA" = all). Off channels read 0 (normal maps: 0.5, alpha: 1). */
  channelMask(mat: THREE.Material, slot: string): string {
    return (mat.userData.h3mask?.[slot] as string | undefined) ?? 'RGBA';
  }
  /** The slot's texture before masking (what the file or the user put there). */
  unmaskedMap(mat: THREE.Material, slot: string): THREE.Texture | null {
    return (mat.userData.h3src?.[slot] as THREE.Texture | undefined) ?? (mat as any)[slot] ?? null;
  }
  setChannelMask(mat: THREE.Material, slot: string, mask: string) {
    const ud = mat.userData, m = mat as any;
    const src = this.unmaskedMap(mat, slot);
    if (!src) return;
    this.rememberOriginal(mat, slot);
    const cur = m[slot] as THREE.Texture | null;
    if (cur && cur !== src && cur.userData.h3masked) cur.dispose();
    if (mask === 'RGBA') {
      m[slot] = src;
      if (ud.h3src) delete ud.h3src[slot];
      if (ud.h3mask) delete ud.h3mask[slot];
    } else {
      (ud.h3src ??= {})[slot] = src;
      (ud.h3mask ??= {})[slot] = mask;
      m[slot] = this.maskTexture(src, mask, slot === 'normalMap' ? 0.5 : 0);
    }
    mat.needsUpdate = true;
    this.applyFilter();
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }
  /** Drops the masks of a slot (its texture was replaced or removed). */
  private dropMask(mat: THREE.Material, slot: string) {
    const ud = mat.userData, cur = (mat as any)[slot] as THREE.Texture | null;
    if (cur?.userData.h3masked) cur.dispose();
    if (ud.h3src) delete ud.h3src[slot];
    if (ud.h3mask) delete ud.h3mask[slot];
  }
  private maskScene: { scene: THREE.Scene; cam: THREE.OrthographicCamera; mat: THREE.ShaderMaterial } | null = null;
  private maskTexture(src: THREE.Texture, mask: string, off: number): THREE.Texture {
    const img: any = src.image;
    const w = Math.max(1, img?.width ?? img?.videoWidth ?? 1024), h = Math.max(1, img?.height ?? img?.videoHeight ?? 1024);
    if (!this.maskScene) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { t: { value: null }, k: { value: new THREE.Vector4() }, off: { value: 0 } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'uniform sampler2D t; uniform vec4 k; uniform float off; varying vec2 vUv;\n' +
          'void main() { vec4 c = texture2D(t, vUv); gl_FragColor = vec4(mix(vec3(off), c.rgb, k.rgb), mix(1.0, c.a, k.a)); }',
        depthTest: false, depthWrite: false,
      });
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
      this.maskScene = { scene, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), mat };
    }
    const ms = this.maskScene;
    ms.mat.uniforms.t.value = src;
    ms.mat.uniforms.k.value.set(+mask.includes('R'), +mask.includes('G'), +mask.includes('B'), +mask.includes('A'));
    ms.mat.uniforms.off.value = off;
    const rt = new THREE.WebGLRenderTarget(w, h, { colorSpace: src.colorSpace as THREE.ColorSpace });
    const r = this.renderer, prev = r.getRenderTarget(), tm = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(rt);
    r.render(ms.scene, ms.cam);
    r.setRenderTarget(prev);
    r.toneMapping = tm;
    // read back into a plain texture so filtering, mipmaps and disposal work like any other map
    const px = new Uint8Array(w * h * 4);
    r.readRenderTargetPixels(rt, 0, 0, w, h, px);
    rt.dispose();
    const t = new THREE.DataTexture(px, w, h, THREE.RGBAFormat);
    t.colorSpace = src.colorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = this.nearest ? THREE.NearestFilter : THREE.LinearFilter;
    t.needsUpdate = true;
    // same placement on the model as the source
    t.wrapS = src.wrapS; t.wrapT = src.wrapT; t.channel = src.channel;
    t.offset.copy(src.offset); t.repeat.copy(src.repeat); t.center.copy(src.center); t.rotation = src.rotation;
    t.anisotropy = src.anisotropy;
    t.name = src.name;
    t.userData = { ...src.userData, h3masked: true, h3src: src };
    return t;
  }

  /** True when materials of the selection (or all) have replaced or removed textures. */
  get hasChangedMaps(): boolean {
    const targets = this.selected.size ? [...this.selected] : this.meshes;
    return targets.some((m) => (Array.isArray(m.material) ? m.material : [m.material]).some((mat) => mat.userData.h3orig && Object.keys(mat.userData.h3orig).length));
  }

  /** Puts back the textures the file came with (selection or all). */
  restoreOriginalMaps() {
    const targets = this.selected.size ? [...this.selected] : this.meshes;
    for (const m of targets) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      const o = mat.userData.h3orig as Record<string, THREE.Texture | null> | undefined;
      if (!o) continue;
      for (const [slot, t] of Object.entries(o)) {
        const cur = (mat as any)[slot] as THREE.Texture | null;
        const src = mat.userData.h3src?.[slot] as THREE.Texture | undefined;
        if (cur && cur !== t) cur.dispose();
        if (src && src !== t && src !== cur) src.dispose();
        (mat as any)[slot] = t;
      }
      delete mat.userData.h3orig;
      delete mat.userData.h3src;
      delete mat.userData.h3mask;
      mat.needsUpdate = true;
    }
    this.applyFilter();
    this.applyNormalFlip();
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }

  clearUserTexture() {
    if (this.userTex && !this.userTex.userData.h3borrowed) this.userTex.dispose();
    this.userTex = null;
    U.uUserTex.value = null;
    if (this.texMode === TexMode.User) this.setTexMode(TexMode.Material);
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }

  /** Removes a texture from a material slot. */
  removeMap(mat: THREE.Material, slot: string) {
    const m = mat as any;
    if (!m[slot]) return;
    this.rememberOriginal(mat, slot);
    this.dropMask(mat, slot);
    m[slot] = null;
    mat.needsUpdate = true;
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }

  // ---------------------------------------------------------------- scene cameras
  /** Default lens of the viewport; a scene camera's lens is used only until the user navigates. */
  private readonly defaultFov = 40;
  private camOverride = false;

  /** Puts the viewport camera where a camera from the file is, with its field of view. */
  lookThrough(c: THREE.Camera) {
    if (this.view === 'uv') this.setView('model', true);
    c.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    c.matrixWorld.decompose(pos, q, sc);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const sphere = this.bounds().getBoundingSphere(new THREE.Sphere());
    // orbit pivot: the point on the view axis closest to the model center
    const dist = Math.max(fwd.dot(sphere.center.clone().sub(pos)), sphere.radius * 0.1, 1e-4);
    this.camera.position.copy(pos);
    this.camera.quaternion.copy(q);
    this.camera.up.set(0, 1, 0);
    this.controls.target.copy(pos).addScaledVector(fwd, dist);
    const pc = c as THREE.PerspectiveCamera;
    if (pc.isPerspectiveCamera) {
      const f = THREE.MathUtils.degToRad(pc.fov);
      this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(f / 2) / (pc.zoom || 1)));
    }
    const far = pos.distanceTo(sphere.center) + sphere.radius * 2;
    this.camera.near = Math.max(far / 2000, 1e-5);
    this.camera.far = far * 10;
    this.camera.updateProjectionMatrix();
    this.camOverride = true;
    this.dirty = true;
  }

  /** Any navigation returns the viewport to its own lens. */
  private dropCamOverride() {
    if (!this.camOverride) return;
    this.camOverride = false;
    this.camera.fov = this.defaultFov;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  frameObject(o: THREE.Object3D) {
    this.dropCamOverride();
    const b = new THREE.Box3().setFromObject(o, true);
    if (b.isEmpty()) return;
    const sphere = b.getBoundingSphere(new THREE.Sphere());
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = Math.max(sphere.radius, 1e-4) / Math.sin(Math.min(fov, fov * this.camera.aspect) / 2) * 1.05;
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.controls.target.copy(sphere.center);
    this.controls.update();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- camera state (per file)
  getCameraState(): CameraState {
    // in the UV view the 3D camera is parked; remember the one the model was seen from
    if (this.view === 'uv' && this.savedCam) return { pos: this.savedCam.pos.toArray(), target: this.savedCam.target.toArray() };
    return { pos: this.camera.position.toArray(), target: this.controls.target.toArray() };
  }

  setCameraState(c: CameraState) {
    if (this.view === 'uv') return;
    this.camera.position.fromArray(c.pos);
    this.controls.target.fromArray(c.target);
    const d = this.camera.position.distanceTo(this.controls.target);
    this.camera.near = Math.max(d / 1000, 1e-5);
    this.camera.far = d * 400;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.dirty = true;
  }

  /**
   * Puts a texture into a material slot of the selected meshes (all meshes if nothing is selected).
   * Texture orientation must already match the model's UV convention.
   */
  assignMap(tex: THREE.Texture, slot: MapSlot, only?: THREE.Material[]): number {
    const targets = this.selected.size ? [...this.selected] : this.meshes;
    const mats = new Set<THREE.Material>(only ?? []);
    if (!only) for (const m of targets) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mats.add(mat);
    let n = 0;
    for (const mat of mats) {
      const sm = mat as THREE.MeshStandardMaterial;
      if (!(slot in sm) && slot !== 'map') continue;
      const t = tex.clone();
      t.colorSpace = slot === 'map' || slot === 'emissiveMap' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.needsUpdate = true;
      this.rememberOriginal(sm, slot);
      this.dropMask(sm, slot);
      (sm as any)[slot] = t;
      if (slot === 'map') sm.color?.setRGB(1, 1, 1);
      if (slot === 'roughnessMap') sm.roughness = 1;
      if (slot === 'metalnessMap') sm.metalness = 1;
      if (slot === 'emissiveMap') sm.emissive?.setRGB(1, 1, 1);
      if (slot === 'alphaMap') sm.transparent = true;
      sm.needsUpdate = true;
      n++;
    }
    if (this.texMode !== TexMode.Material) this.setTexMode(TexMode.Material);
    this.applyFilter();
    this.applyNormalFlip();
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
    return n;
  }

  /** Blender numpad views: look along -dir at the orbit target. */
  viewAxis(dir: THREE.Vector3) {
    this.dropCamOverride();
    if (this.view === 'uv') return;
    const d = this.camera.position.distanceTo(this.controls.target);
    const v = dir.clone().normalize();
    if (Math.abs(v.y) > 0.999) v.z += 1e-4; // avoid the gimbal pole
    this.camera.position.copy(this.controls.target).addScaledVector(v.normalize(), d);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.dirty = true;
  }

  gizmoClick(e: PointerEvent | MouseEvent): boolean {
    if (!this.showGizmo || this.view === 'uv') return false;
    this.viewHelper.center.copy(this.controls.target);
    const hit = this.viewHelper.handleClick(e);
    if (hit) this.dirty = true;
    return hit;
  }

  orbitBy(dx: number, dy: number) {
    if (this.view === 'uv') return;
    this.dropCamOverride();
    const h = this.renderer.domElement.clientHeight || 1;
    this.controls.rotateLeft((2 * Math.PI * dx) / h);
    this.controls.rotateUp((2 * Math.PI * dy) / h);
    this.controls.update();
  }

  panBy(dx: number, dy: number) {
    this.dropCamOverride();
    this.controls.pan(dx, dy);
    this.controls.update();
  }

  orbitStep(degH: number, degV: number) {
    if (this.view === 'uv') return;
    this.dropCamOverride();
    this.controls.rotateLeft((-degH * Math.PI) / 180);
    this.controls.rotateUp((-degV * Math.PI) / 180);
    this.controls.update();
    this.dirty = true;
  }

  zoomBy(dy: number) {
    this.dropCamOverride();
    const k = Math.pow(1.01, Math.abs(dy));
    // drag up = zoom in (Blender); OrbitControls.dollyOut() moves the camera closer
    if (dy < 0) this.controls.dollyOut(k); else this.controls.dollyIn(k);
    this.controls.update();
  }

  /** Material channel view; it applies only in Material texture mode. */
  matView = 0;
  setMatView(v: number) {
    this.matView = v;
    U.uMatView.value = this.texMode === TexMode.Material ? v : 0;
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }

  // ---------------------------------------------------------------- camera
  bounds(): THREE.Box3 {
    const b = new THREE.Box3();
    if (this.loaded) b.setFromObject(this.loaded.root, true);
    if (b.isEmpty()) b.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    return b;
  }

  frame(dir?: THREE.Vector3) {
    if (this.view === 'uv') return this.frameUV();
    this.dropCamOverride();
    const b = this.bounds();
    const sphere = b.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1e-4);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = r / Math.sin(Math.min(fov, fov * this.camera.aspect) / 2) * 1.05;
    const d = dir ?? new THREE.Vector3(0.6, 0.45, 1).normalize();
    this.camera.near = dist / 200;
    this.camera.far = dist * 200;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(sphere.center).addScaledVector(d, dist);
    this.controls.target.copy(sphere.center);
    this.controls.update();
    this.setGrid(r, b.min.y);
    this.dirty = true;
  }

  private setGrid(r: number, y: number) {
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); }
    const step = Math.pow(10, Math.floor(Math.log10(r * 2)));
    const size = step * 10;
    this.grid = new THREE.GridHelper(size, 20, 0x4a4a4a, 0x2c2c2c);
    this.grid.position.y = y;
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.6;
    this.grid.visible = this.showGrid && this.view === 'model';
    this.grid.userData.h3helper = true;
    this.scene.add(this.grid);
  }

  setShowGrid(v: boolean) {
    this.showGrid = v;
    if (this.grid) this.grid.visible = v && this.view === 'model';
    this.dirty = true;
  }

  // ---------------------------------------------------------------- views
  setView(v: ViewMode, instant = false) {
    const prev = this.view;
    if (v === prev && !instant) return;
    if (prev === 'uv' && (v !== 'uv' || instant)) this.leaveUV();
    this.view = v;
    this.applyGhost(); // off before the UV morph saves and changes the material sides
    if (v === 'uv') {
      this.enterUV();
      this.startMorph(1, instant);
    } else {
      this.startMorph(0, instant);
    }
    this.applyFaceVis();
    if (this.grid) this.grid.visible = this.showGrid && v === 'model';
    this.updateWireVis();
    this.dirty = true;
    this.onChange();
  }

  /** Place the flat UV layout in front of the camera, fitted to the view. */
  private layoutUV() {
    const ub = uvBounds(this.meshes);
    // include full integer tiles so the 0..1 square is always visible
    const tb = new THREE.Box2(ub.min.clone().floor(), ub.max.clone().ceil());
    if (tb.max.x <= tb.min.x) tb.max.x = tb.min.x + 1;
    if (tb.max.y <= tb.min.y) tb.max.y = tb.min.y + 1;
    this.uvTiles.copy(tb);
    const c = this.controls.target.clone();
    const cam = this.camera;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();
    const normal = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).normalize();
    const dist = cam.position.distanceTo(c);
    const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    const w = h * cam.aspect;
    // a lone image keeps its pixel aspect; with a model, UV space is square
    const img: any = this.backdropTex()?.image;
    const ax = !this.meshes.length && img?.width && img?.height ? img.width / img.height : 1;
    const size = tb.getSize(new THREE.Vector2());
    size.x *= ax;
    const S = 0.86 * Math.min(w / size.x, h / size.y);
    const center = tb.getCenter(new THREE.Vector2());
    const origin = c.clone().addScaledVector(right, -center.x * S * ax).addScaledVector(up, -center.y * S);
    U.uUVOrigin.value.copy(origin);
    U.uUVRight.value.copy(right).multiplyScalar(S * ax);
    U.uUVUp.value.copy(up).multiplyScalar(S);
    U.uUVNormal.value.copy(normal);
    // tile grid lines
    this.udimLines.geometry.dispose();
    this.udimLines.geometry = udimGridGeometry(ub);
    const m = new THREE.Matrix4().makeBasis(U.uUVRight.value, U.uUVUp.value, normal);
    m.setPosition(origin.clone().addScaledVector(normal, dist * 0.0005));
    this.udimLines.matrix.copy(m);
    this.udimLines.matrixWorldNeedsUpdate = true;
    // texture backdrop just behind the layout
    const pm = new THREE.Matrix4().makeBasis(U.uUVRight.value, U.uUVUp.value, normal.clone().multiplyScalar(dist * 0.001));
    pm.setPosition(origin.clone().addScaledVector(normal, -dist * 0.001));
    this.plane.matrix.copy(pm);
    this.plane.matrixWorldNeedsUpdate = true;
    this.updateBackdrop();
  }

  private startMorph(to: number, instant: boolean) {
    this.morphFrom = U.uMorph.value;
    this.morphTo = to;
    this.morphStart = performance.now();
    if (instant) this.morphFrom = to;
    if (to > 0) this.setDoubleSided(true);
  }

  private setDoubleSided(on: boolean) {
    for (const m of this.meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (on) {
          if (mat.userData.h3side === undefined) mat.userData.h3side = mat.side;
          mat.side = THREE.DoubleSide;
        } else if (mat.userData.h3side !== undefined) {
          mat.side = mat.userData.h3side;
          delete mat.userData.h3side;
        }
      }
    }
  }

  /** The UV view is a 2D editor: no orbiting, LMB pans; the 3D camera is restored on exit. */
  private enterUV() {
    if (!this.savedCam) this.savedCam = { pos: this.camera.position.clone(), target: this.controls.target.clone() };
    this.controls.enableRotate = false;
    this.controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
    this.controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
    this.layoutUV();
    this.updateBackdrop();
  }

  private leaveUV() {
    this.controls.enableRotate = true;
    this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    this.controls.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
    this.plane.visible = false;
    if (this.savedCam) {
      this.camera.position.copy(this.savedCam.pos);
      this.controls.target.copy(this.savedCam.target);
      this.controls.update();
    }
    this.savedCam = null;
  }

  private frameUV() {
    if (!this.savedCam) return;
    this.camera.position.copy(this.savedCam.pos);
    this.controls.target.copy(this.savedCam.target);
    this.controls.update();
    this.layoutUV();
    this.dirty = true;
  }

  /**
   * Texture shown under the UV layout: the custom texture, or in Material mode the map of the
   * selected (or first) mesh for the current material channel.
   */
  private backdropTex(): THREE.Texture | null {
    const tm = this.texMode;
    if (tm === TexMode.User) return this.userTex;
    if (tm !== TexMode.Material) return null;
    const slot = ({ 2: 'roughnessMap', 3: 'metalnessMap', 4: 'normalMap', 9: 'normalMap', 5: 'aoMap', 6: 'emissiveMap', 7: 'alphaMap' } as Record<number, string>)[this.matView] ?? 'map';
    const pool = this.selected.size ? [...this.selected, ...this.meshes] : this.meshes;
    for (const m of pool) {
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        const t = (mat as any)[slot];
        if (t?.isTexture && t.image) return t;
      }
    }
    return this.meshes.length ? null : this.userTex;
  }

  private uvTiles = new THREE.Box2(new THREE.Vector2(0, 0), new THREE.Vector2(1, 1));

  private updateBackdrop() {
    const uv = this.view === 'uv';
    const tm = this.texMode;
    const tex = uv ? this.backdropTex() : null;
    const procedural = tm === TexMode.Checker || tm === TexMode.Gradient || tm === TexMode.Udim;
    this.plane.visible = uv && (!!tex || procedural);
    if (!this.plane.visible) return;
    this.planeUniforms.uTexMode.value = tex ? TexMode.User : tm;
    this.planeUniforms.uUserTex.value = tex;
    // The backdrop spans every UV tile the layout touches and samples the texture with the same
    // coordinates the model uses (so wrapping matches). Textures stored top row first
    // (glTF style) are sampled at 1 - v.
    const flip = !!tex && !(tex.userData.vUp ?? tex.flipY);
    const tb = this.uvTiles;
    const g = this.plane.geometry;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const a = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
    const corners = [[tb.min.x, tb.max.y], [tb.max.x, tb.max.y], [tb.min.x, tb.min.y], [tb.max.x, tb.min.y]];
    corners.forEach(([u, v], i) => { pos.setXYZ(i, u, v, 0); a.setXY(i, u, flip ? 1 - v : v); });
    pos.needsUpdate = true;
    g.setAttribute('uvView', a);
    const bg = this.plane.children[0] as THREE.Mesh;
    const w = tb.max.x - tb.min.x, h = tb.max.y - tb.min.y;
    bg.position.set(tb.min.x, tb.min.y, -1);
    bg.scale.set(w, h, 1);
    const img: any = tex?.image;
    const asp = img?.width && img?.height && !this.meshes.length ? img.width / img.height : 1;
    ((bg.material as THREE.ShaderMaterial).uniforms.uAsp.value as THREE.Vector2).set(w * asp, h);
  }

  // ---------------------------------------------------------------- textures
  setTexMode(m: number) {
    this.texMode = m;
    U.uTexMode.value = m;
    U.uMatView.value = m === TexMode.Material ? this.matView : 0;
    this.applyGhost();
    this.updateBackdrop();
    this.dirty = true;
    this.onChange();
  }

  /** Texture of the Custom mode. `borrowed` textures belong to an image tab and are not disposed here. */
  setUserTexture(t: THREE.Texture, borrowed = false) {
    if (this.userTex && !this.userTex.userData.h3borrowed && this.userTex !== t) this.userTex.dispose();
    t.userData.h3borrowed = borrowed;
    this.userTex = t;
    U.uUserTex.value = t;
    this.applyFilter();
    if (this.view === 'uv') { this.layoutUV(); this.updateBackdrop(); }
    this.dirty = true;
    this.onChange();
  }

  setChannel(ch: number) {
    U.uChannel.value = ch;
    this.dirty = true;
  }

  distMax = 3;
  setDistMax(v: number) {
    this.distMax = v;
    U.uDistMax.value = v;
    this.dirty = true;
    this.onChange();
  }

  checkerScale = 8;
  setCheckerScale(v: number) {
    this.checkerScale = v;
    U.uCheckerScale.value = v;
    this.dirty = true;
  }

  /** Clay ghost mode: Fresnel transparency (see CLAY in shaderPatch.ts). */
  clayGhost = false;
  setClayGhost(v: boolean) {
    this.clayGhost = v;
    this.applyGhost();
    this.dirty = true;
    this.onChange();
  }

  /** Ghost is drawn in the Clay mode of the 3D view only, not during or after the UV morph. */
  get ghostActive(): boolean {
    return this.clayGhost && this.texMode === TexMode.Clay && this.view === 'model' && U.uMorph.value === 0;
  }

  /** Makes surfaces see-through (blended, no depth writes, both sides) while ghost is active. */
  private applyGhost() {
    const on = this.ghostActive;
    U.uClayGhost.value = on ? 1 : 0;
    for (const m of this.meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        const saved = mat.userData.h3ghost;
        if (on && !saved) {
          mat.userData.h3ghost = { transparent: mat.transparent, depthWrite: mat.depthWrite, side: mat.side };
          mat.transparent = true;
          mat.depthWrite = false;
          mat.side = THREE.DoubleSide;
          mat.needsUpdate = true;
        } else if (!on && saved) {
          mat.transparent = saved.transparent;
          mat.depthWrite = saved.depthWrite;
          mat.side = saved.side;
          delete mat.userData.h3ghost;
          mat.needsUpdate = true;
        }
      }
    }
  }

  setWire(onModel: boolean, inUV: boolean) {
    this.wireOnModel = onModel;
    this.wireInUV = inUV;
    this.updateWireVis();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- environment
  /** Neutralize the color cast of HDRIs (gray-world white balance). */
  neutralEnv = true;
  envId = 'soft';
  private customEnv: { name: string; url: string } | null = null;

  async setEnvironment(id: string) {
    this.envId = id;
    const h = HDRIS.find((x) => x.id === id);
    const key = id + (this.neutralEnv ? '|n' : '');
    let tex = this.envCache.get(key);
    if (!tex) {
      if (h?.scene) {
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        tex = pmrem.fromScene(h.scene(), 0.035).texture;
        pmrem.dispose();
      } else {
        const url = id === 'custom' && this.customEnv ? this.customEnv.url : new URL((h ?? HDRIS[4]).file, document.baseURI).href;
        const name = id === 'custom' && this.customEnv ? this.customEnv.name : (h ?? HDRIS[4]).file;
        tex = await this.loadEquirect(url, name);
      }
      this.envCache.set(key, tex);
    }
    this.envTex = tex;
    this.scene.environment = tex;
    this.applyBackground();
  }

  /** Use an .hdr/.exr file from disk as environment. */
  async setCustomEnvironment(name: string, url: string) {
    for (const k of [...this.envCache.keys()]) if (k.startsWith('custom')) { this.envCache.get(k)!.dispose(); this.envCache.delete(k); }
    this.customEnv = { name, url };
    await this.setEnvironment('custom');
  }

  setNeutralEnv(v: boolean) {
    this.neutralEnv = v;
    return this.setEnvironment(this.envId);
  }

  private async loadEquirect(url: string, name: string): Promise<THREE.Texture> {
    const exr = /\.exr$/i.test(name);
    const loader = exr
      ? new (await import('three/examples/jsm/loaders/EXRLoader.js')).EXRLoader().setDataType(THREE.FloatType)
      : new HDRLoader().setDataType(THREE.FloatType);
    const tex = (await loader.loadAsync(url)) as THREE.DataTexture;
    tex.mapping = THREE.EquirectangularReflectionMapping;
    if (this.neutralEnv) {
      // gray-world white balance, weighted by solid angle (cos latitude)
      const d = tex.image.data as Float32Array, W = tex.image.width, H = tex.image.height, ch = d.length / (W * H);
      const sum = [0, 0, 0];
      for (let y = 0; y < H; y++) {
        const w = Math.cos(((y + 0.5) / H - 0.5) * Math.PI);
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * ch;
          sum[0] += Math.min(d[i], 50) * w; sum[1] += Math.min(d[i + 1], 50) * w; sum[2] += Math.min(d[i + 2], 50) * w;
        }
      }
      const g = (sum[0] + sum[1] + sum[2]) / 3;
      const k = sum.map((v) => (v > 0 ? g / v : 1));
      for (let i = 0; i < d.length; i += ch) { d[i] *= k[0]; d[i + 1] *= k[1]; d[i + 2] *= k[2]; }
      tex.needsUpdate = true;
    }
    return tex;
  }

  setBackground(mode: string) {
    this.bgMode = mode;
    this.applyBackground();
  }

  private applyBackground() {
    const s = this.scene;
    const procedural = !!this.envTex && (this.envTex as any).isRenderTargetTexture;
    if ((this.bgMode === 'blur' || this.bgMode === 'hdri') && this.envTex && !procedural) {
      s.background = this.envTex;
      s.backgroundBlurriness = this.bgMode === 'blur' ? 0.35 : 0;
      s.backgroundIntensity = 1;
    } else {
      s.background = new THREE.Color(this.bgMode === 'grey' ? 0x5a5d63 : this.bgMode === 'blur' || this.bgMode === 'hdri' ? 0x34363b : 0x1b1b1b);
    }
    this.dirty = true;
  }

  setExposure(ev: number) {
    this.renderer.toneMappingExposure = Math.pow(2, ev);
    this.dirty = true;
  }

  setEnvRotation(deg: number) {
    const r = THREE.MathUtils.degToRad(deg);
    this.scene.environmentRotation.set(0, r, 0);
    this.scene.backgroundRotation.set(0, r, 0);
    this.dirty = true;
  }

  // ---------------------------------------------------------------- animation
  playClip(i: number) {
    if (!this.mixer || !this.loaded) return;
    this.mixer.stopAllAction();
    const clip = this.loaded.clips[i];
    if (!clip) return;
    this.action = this.mixer.clipAction(clip);
    this.action.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    this.action.clampWhenFinished = !this.loop;
    this.action.play();
    this.playing = true;
    if (this.cur) this.cur.clip = i;
    this.onChange();
  }

  loop = true;
  setLoop(v: boolean) {
    this.loop = v;
    if (this.action) {
      this.action.setLoop(v ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      this.action.clampWhenFinished = !v;
    }
    this.onChange();
  }

  togglePlay() {
    if (!this.action) return;
    this.playing = !this.playing;
    if (this.playing) {
      // play again from the start after a non-looping clip ended
      const d = this.action.getClip().duration;
      if (!this.loop && this.action.time >= d - 1e-4) this.action.time = 0;
      this.action.paused = false;
      this.action.enabled = true;
    }
    this.onChange();
  }

  seek(t: number) {
    if (!this.action || !this.mixer) return;
    this.action.time = t * this.action.getClip().duration;
    this.action.enabled = true;
    this.mixer.update(0);
    this.poseHelpers();
    this.ao?.invalidateGeometry();
    this.dirty = true;
  }

  get animTime(): { t: number; dur: number } {
    if (!this.action) return { t: 0, dur: 0 };
    return { t: this.action.time, dur: this.action.getClip().duration };
  }

  // ---------------------------------------------------------------- measure
  private ray = new THREE.Raycaster();
  private uvIndex: { key: unknown; idx: UVIndex } | null = null;
  private getUVIndex(): UVIndex {
    const key = this.cur ? this.cur.uvChannel + '|' + this.meshes.map((m) => +m.visible).join('') + '|' + this.meshes.length : '';
    if (!this.uvIndex || this.uvIndex.key !== key || (this.uvIndex as any).loaded !== this.loaded) {
      this.uvIndex = { key, idx: new UVIndex(this.meshes) };
      (this.uvIndex as any).loaded = this.loaded;
    }
    return this.uvIndex.idx;
  }

  /** Mesh triangle under the cursor, in model view (ray) or UV view (flat layout). */
  pick(ndc: THREE.Vector2): { mesh: THREE.Mesh; a: number; b: number; c: number; uv: THREE.Vector2 | null; ratio: number | null } | null {
    if (!this.meshes.length) return null;
    this.ray.setFromCamera(ndc, this.camera);
    if (this.ortho) {
      // parallel rays: start on the near plane under the cursor, look along the view
      this.ray.ray.origin.set(ndc.x, ndc.y, -1).unproject(this.camera);
      this.camera.getWorldDirection(this.ray.ray.direction);
    }
    if (this.view === 'uv' && U.uMorph.value > 0.999) {
      // intersect the layout plane, convert to UV, look the triangle up
      const n = U.uUVNormal.value;
      const p = new THREE.Vector3();
      if (!this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, U.uUVOrigin.value), p)) return null;
      p.sub(U.uUVOrigin.value);
      const R = U.uUVRight.value, Up = U.uUVUp.value;
      const uv = new THREE.Vector2(p.dot(R) / R.lengthSq(), p.dot(Up) / Up.lengthSq());
      const t = this.getUVIndex().query(uv.x, uv.y);
      if (!t) return null;
      return { ...t, uv, ratio: ratioOf(t.mesh, t.a, t.b, t.c) };
    }
    if (this.view !== 'model') return null;
    const hit = this.ray.intersectObjects(this.meshes.filter((m) => m.visible), false)[0];
    if (!hit || !hit.face) return null;
    const m = hit.object as THREE.Mesh, f = hit.face;
    let uv: THREE.Vector2 | null = null;
    const a = m.geometry.getAttribute('uvView');
    if (a && hit.barycoord) {
      const b = hit.barycoord;
      uv = new THREE.Vector2(
        a.getX(f.a) * b.x + a.getX(f.b) * b.y + a.getX(f.c) * b.z,
        a.getY(f.a) * b.x + a.getY(f.b) * b.y + a.getY(f.c) * b.z,
      );
    }
    return { mesh: m, a: f.a, b: f.b, c: f.c, uv, ratio: triangleRatio(hit) };
  }

  /** Square picture of the current view, for tabs and the recent list. */
  snapshot(size = 96): string | null {
    const c = this.renderer.domElement;
    const hl = this.hiTri?.visible;
    if (this.hiTri) this.hiTri.visible = false;
    // the WebGL buffer is valid only right after drawing: draw and copy in the same task
    if (this.ao && this.aoMode !== 'off') this.ao.render(false); else this.renderer.render(this.scene, this.camera);
    if (this.hiTri) this.hiTri.visible = !!hl;
    // crop a square around the model on screen
    let sx = (c.width - Math.min(c.width, c.height)) / 2, sy = (c.height - Math.min(c.width, c.height)) / 2, s = Math.min(c.width, c.height);
    if (this.loaded && this.view === 'model') {
      const b = this.bounds();
      if (!b.isEmpty()) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const p = new THREE.Vector3();
        for (let i = 0; i < 8; i++) {
          p.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(this.camera);
          const x = (p.x * 0.5 + 0.5) * c.width, y = (0.5 - p.y * 0.5) * c.height;
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
        const side = Math.min(Math.max(x1 - x0, y1 - y0) * 1.05, Math.min(c.width, c.height));
        if (side > 8) {
          s = side;
          sx = Math.min(Math.max((x0 + x1) / 2 - s / 2, 0), c.width - s);
          sy = Math.min(Math.max((y0 + y1) / 2 - s / 2, 0), c.height - s);
        }
      }
    }
    const out = document.createElement('canvas');
    out.width = out.height = size;
    const g = out.getContext('2d');
    if (!g) return null;
    g.drawImage(c, sx, sy, s, s, 0, 0, size, size);
    this.dirty = true;
    return out.toDataURL('image/webp', 0.8);
  }

  /** Outline + fill of the triangle under the cursor (Measure under cursor). */
  private hiTri: THREE.Group | null = null;
  highlightTri(hit: { mesh: THREE.Mesh; a: number; b: number; c: number } | null) {
    if (!hit) {
      if (this.hiTri?.visible) { this.hiTri.visible = false; this.dirty = true; }
      return;
    }
    if (!this.hiTri) {
      const g = new THREE.Group();
      g.userData.h3helper = true;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
      const line = new THREE.LineLoop(geo, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
      fill.renderOrder = line.renderOrder = 999;
      fill.frustumCulled = line.frustumCulled = false;
      g.add(fill, line);
      this.scene.add(g);
      this.hiTri = g;
    }
    const pos = ((this.hiTri.children[0] as THREE.Mesh).geometry.getAttribute('position')) as THREE.BufferAttribute;
    const m = hit.mesh, p = new THREE.Vector3();
    const uvA = m.geometry.getAttribute('uvView');
    [hit.a, hit.b, hit.c].forEach((idx, k) => {
      if (this.view === 'uv' && uvA) {
        p.copy(U.uUVOrigin.value).addScaledVector(U.uUVRight.value, uvA.getX(idx)).addScaledVector(U.uUVUp.value, uvA.getY(idx));
      } else {
        m.getVertexPosition(idx, p);
        m.localToWorld(p);
      }
      pos.setXYZ(k, p.x, p.y, p.z);
    });
    pos.needsUpdate = true;
    this.hiTri.visible = true;
    this.dirty = true;
  }

  measureAt(ndc: THREE.Vector2): { ratio: number; uv: THREE.Vector2 | null; mesh: THREE.Mesh } | null {
    const p = this.pick(ndc);
    if (!p || p.ratio === null) return null;
    return { ratio: p.ratio, uv: p.uv, mesh: p.mesh };
  }

  // ---------------------------------------------------------------- loop
  ortho = false;
  private orthoDist = 0;
  setOrtho(v: boolean) {
    this.ortho = v;
    this.camera.updateProjectionMatrix();
    this.ao?.setOrtho(v);
    this.dirty = true;
    this.onChange();
  }

  /** Frames drawn and CPU time spent drawing them, for the FPS indicator. */
  renderCount = 0;
  renderMs = 0;
  private lastCam = new THREE.Vector3(); private lastTgt = new THREE.Vector3(); private lastQuat = new THREE.Quaternion();
  private tick() {
    const dt = (this.clock.update(), this.clock.getDelta());
    let busy = false;
    if (this.controls.update()) busy = true;
    if (this.ortho && Math.abs(this.camera.position.distanceTo(this.controls.target) - this.orthoDist) > this.orthoDist * 1e-6) {
      this.camera.updateProjectionMatrix();
      busy = true;
      this.dirty = true;
    }
    // OrbitControls reports a change only past an absolute 1e-3 displacement, which is
    // several percent of a tiny model (BoomBox is 2 cm): compare relative to the view distance
    {
      const c = this.camera.position, t = this.controls.target, q = this.camera.quaternion;
      const eps = Math.max(c.distanceTo(t), 1e-9) * 1e-5;
      if (c.distanceTo(this.lastCam) > eps || t.distanceTo(this.lastTgt) > eps || 1 - Math.abs(q.dot(this.lastQuat)) > 1e-10) {
        this.lastCam.copy(c); this.lastTgt.copy(t); this.lastQuat.copy(q);
        busy = true;
        this.dirty = true;
      }
    }
    if (U.uMorph.value !== this.morphTo) {
      const k = Math.min(1, (performance.now() - this.morphStart) / this.morphDur);
      U.uMorph.value = this.morphFrom + (this.morphTo - this.morphFrom) * ease(k);
      if (k >= 1) {
        U.uMorph.value = this.morphTo;
        if (this.morphTo === 0) this.setDoubleSided(false);
        this.applyFaceVis();
        this.applyGhost();
      }
      (this.udimLines.material as THREE.LineBasicMaterial).opacity = 0.5 * U.uMorph.value;
      this.updateWireVis();
      busy = true;
    }
    if (this.mixer && this.playing) {
      this.mixer.update(dt * this.speed);
      if (!this.loop && this.action && this.action.time >= this.action.getClip().duration - 1e-4) {
        this.playing = false;
        this.onChange();
      }
      this.poseHelpers();
      this.ao?.invalidateGeometry();
      busy = true;
    }
    if (this.viewHelper.animating) {
      this.viewHelper.update(dt);
      if (!this.viewHelper.animating) this.controls.update();
      busy = true;
    }
    if (this.loaded?.splat) busy = true;
    const ao = this.ao && this.aoMode !== 'off' && this.aoApplies && !this.loaded?.splat && this.meshes.length ? this.ao : null;
    const changed = busy || this.dirty;
    if (changed || ao?.accumulating) {
      const r = this.renderer;
      // AO depends only on geometry and camera; the pipeline tracks both itself
      const t0 = performance.now();
      if (ao) ao.render(false); else r.render(this.scene, this.camera);
      this.renderCount++;
      this.renderMs += performance.now() - t0;
      if (this.showGizmo && this.view !== 'uv') {
        this.viewHelper.center.copy(this.controls.target);
        r.autoClear = false;
        this.viewHelper.render(r);
        r.autoClear = true;
      }
      this.dirty = false;
    }
  }
}

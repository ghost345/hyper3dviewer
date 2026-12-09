import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { U, TexMode, ensureViewAttributes, patchMaterial, makeLabelAtlas } from './shaderPatch';
import { meshesOf, listUVChannels, selectUVChannel, uvBounds, computeUVStats, triangleRatio, udimGridGeometry } from './uvTools';
import type { Loaded } from './loaders';

export type ViewMode = 'model' | 'uv' | 'plane';

export const HDRIS = [
  { id: 'studio', name: 'Студия (процедурная)', file: '' },
  { id: 'venice', name: 'Закат, Венеция', file: 'hdri/venice_sunset_1k.hdr' },
  { id: 'quarry', name: 'Карьер, день', file: 'hdri/quarry_01_1k.hdr' },
  { id: 'spruit', name: 'Рассвет, поле', file: 'hdri/spruit_sunrise_1k.hdr' },
  { id: 'overpass', name: 'Город, пасмурно', file: 'hdri/pedestrian_overpass_1k.hdr' },
  { id: 'night', name: 'Ночь', file: 'hdri/moonless_golf_1k.hdr' },
];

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
  units = 1;
  texRes = 2048;
  stats: ReturnType<typeof computeUVStats> | null = null;
  onChange: () => void = () => {};

  private grid: THREE.GridHelper | null = null;
  private showGrid = true;
  private udimLines: THREE.LineSegments;
  private wireMat: THREE.MeshBasicMaterial;
  private wires: THREE.Mesh[] = [];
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

  mixer: THREE.AnimationMixer | null = null;
  action: THREE.AnimationAction | null = null;
  playing = false;
  speed = 1;
  userTex: THREE.Texture | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    this.camera.position.set(2, 1.5, 3);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.15;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.scene.add(this.content);
    this.scene.background = new THREE.Color(0x1b1c20);

    U.uLabels.value = makeLabelAtlas();

    this.wireMat = new THREE.MeshBasicMaterial({ wireframe: true, color: 0x0b0b0b, transparent: true, depthWrite: false, toneMapped: false });
    patchMaterial(this.wireMat, { wire: true });

    this.udimLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    this.udimLines.matrixAutoUpdate = false;
    this.udimLines.frustumCulled = false;
    this.udimLines.renderOrder = 2;
    this.scene.add(this.udimLines);

    // Texture plane: its own copy of the uniforms so it can show a different texture mode.
    this.planeUniforms = { ...U, uTexMode: { value: TexMode.User }, uMorph: { value: 0 } };
    const pm = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true });
    const pu = this.planeUniforms;
    pm.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, pu);
    };
    patchMaterial(pm);
    const pmPrev = pm.onBeforeCompile;
    pm.onBeforeCompile = (s, r) => { pmPrev.call(pm, s, r); Object.assign(s.uniforms, pu); };
    pm.customProgramCacheKey = () => 'h3plane';
    const pg = new THREE.PlaneGeometry(1, 1);
    ensureViewAttributes(pg);
    this.plane = new THREE.Mesh(pg, pm);
    this.plane.visible = false;
    this.plane.userData.h3helper = true;
    this.scene.add(this.plane);
    // checkerboard backdrop shows texture alpha
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: 'uniform vec2 uAsp; varying vec2 vU; void main(){ vec2 c=floor(vU*uAsp*16.); float k=mod(c.x+c.y,2.); gl_FragColor=vec4(vec3(mix(0.18,0.26,k)),1.); }',
      uniforms: { uAsp: { value: new THREE.Vector2(1, 1) } },
    }));
    bg.position.z = -0.001;
    bg.userData.h3helper = true;
    this.plane.add(bg);

    this.setGrid(1, 0);
    this.setEnvironment('studio');
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  invalidate() { this.dirty = true; }

  resize() {
    const c = this.renderer.domElement;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- model
  setModel(l: Loaded) {
    this.clearModel();
    this.loaded = l;
    this.content.add(l.root);
    this.meshes = meshesOf(l.root);
    for (const m of this.meshes) {
      ensureViewAttributes(m.geometry);
      m.frustumCulled = false;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        mat.polygonOffset = true;
        mat.polygonOffsetFactor = 1;
        mat.polygonOffsetUnits = 1;
        patchMaterial(mat);
      }
      this.addWire(m);
    }
    this.uvChannels = listUVChannels(this.meshes);
    this.uvChannel = this.uvChannels[0] ?? 'uv';
    selectUVChannel(this.meshes, this.uvChannel, !!l.flipV);
    this.recomputeStats();

    if (l.clips.length) {
      this.mixer = new THREE.AnimationMixer(l.root);
      this.playClip(0);
    }
    this.frame();
    if (this.view === 'plane') this.setView('model', true);
    this.updateWireVis();
    this.dirty = true;
    this.onChange();
  }

  clearModel() {
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.action = null;
    this.playing = false;
    for (const w of this.wires) w.removeFromParent();
    this.wires = [];
    if (this.loaded) {
      this.content.remove(this.loaded.root);
      this.loaded.root.traverse((o: any) => {
        o.geometry?.dispose?.();
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of mats) {
          for (const k in m) if (m[k]?.isTexture) m[k].dispose();
          m.dispose();
        }
        o.dispose?.();
      });
    }
    this.loaded = null;
    this.meshes = [];
    this.stats = null;
  }

  private addWire(m: THREE.Mesh) {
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
    this.wires.push(w);
  }

  private updateWireVis() {
    const m = U.uMorph.value;
    const on = this.view !== 'plane' && (m > 0.001 ? this.wireInUV : this.wireOnModel);
    for (const w of this.wires) w.visible = on;
    // dark wire on the model, light wire on the flat layout
    // accent-blue wire on the model (readable on both dark and light materials), light wire on the layout
    this.wireMat.color.setRGB(0.25, 0.6, 1.0).lerp(new THREE.Color(0.88, 0.88, 0.88), m);
    U.uWireOpacity.value = m > 0.001 ? 0.7 : 0.75;
  }

  setUVChannel(name: string) {
    this.uvChannel = name;
    selectUVChannel(this.meshes, name, !!this.loaded?.flipV);
    this.recomputeStats();
    if (this.view === 'uv') this.layoutUV();
    this.dirty = true;
    this.onChange();
  }

  recomputeStats() {
    this.stats = this.meshes.length ? computeUVStats(this.meshes) : null;
    U.uDensRef.value = this.stats?.median ?? 1;
  }

  // ---------------------------------------------------------------- camera
  bounds(): THREE.Box3 {
    const b = new THREE.Box3();
    if (this.loaded) b.setFromObject(this.loaded.root, true);
    if (b.isEmpty()) b.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    return b;
  }

  frame(dir?: THREE.Vector3) {
    if (this.view === 'plane') return this.framePlane();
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
    this.grid = new THREE.GridHelper(size, 20, 0x555a66, 0x2f333a);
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
    this.view = v;
    if (prev === 'plane' && v !== 'plane') this.leavePlane();
    if (v === 'uv') {
      this.layoutUV();
      this.startMorph(1, instant);
    } else if (v === 'model') {
      this.startMorph(0, instant);
    } else if (v === 'plane') {
      this.startMorph(0, true);
      this.enterPlane();
    }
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
    const c = this.controls.target.clone();
    const cam = this.camera;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();
    const normal = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).normalize();
    const dist = cam.position.distanceTo(c);
    const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    const w = h * cam.aspect;
    const size = tb.getSize(new THREE.Vector2());
    const S = 0.86 * Math.min(w / size.x, h / size.y);
    const center = tb.getCenter(new THREE.Vector2());
    const origin = c.clone().addScaledVector(right, -center.x * S).addScaledVector(up, -center.y * S);
    U.uUVOrigin.value.copy(origin);
    U.uUVRight.value.copy(right).multiplyScalar(S);
    U.uUVUp.value.copy(up).multiplyScalar(S);
    U.uUVNormal.value.copy(normal);
    // tile grid lines
    this.udimLines.geometry.dispose();
    this.udimLines.geometry = udimGridGeometry(ub);
    const m = new THREE.Matrix4().makeBasis(U.uUVRight.value, U.uUVUp.value, normal);
    m.setPosition(origin.clone().addScaledVector(normal, dist * 0.0005));
    this.udimLines.matrix.copy(m);
    this.udimLines.matrixWorldNeedsUpdate = true;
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

  private enterPlane() {
    this.savedCam = { pos: this.camera.position.clone(), target: this.controls.target.clone() };
    this.content.visible = false;
    this.plane.visible = true;
    this.controls.enableRotate = false;
    this.controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
    this.controls.screenSpacePanning = true;
    this.updatePlane();
    this.framePlane();
  }

  private leavePlane() {
    this.content.visible = true;
    this.plane.visible = false;
    this.controls.enableRotate = true;
    this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    if (this.savedCam) {
      this.camera.position.copy(this.savedCam.pos);
      this.controls.target.copy(this.savedCam.target);
      this.controls.update();
    }
  }

  private updatePlane() {
    const img: any = this.userTex?.image;
    const aspect = img && img.width && img.height ? img.width / img.height : 1;
    // plane lives far from the model, in its own place
    this.plane.scale.set(aspect, 1, 1);
    this.plane.position.set(0, 0, 0);
    this.plane.quaternion.identity();
    const bg = this.plane.children[0] as THREE.Mesh;
    ((bg.material as THREE.ShaderMaterial).uniforms.uAsp.value as THREE.Vector2).set(aspect, 1);
    // Material/density modes have no meaning on a bare plane: show the texture (or checker if none).
    const tm = this.texMode;
    this.planeUniforms.uTexMode.value =
      tm === TexMode.Material || tm === TexMode.Density || tm === TexMode.Clay || tm === TexMode.User
        ? (this.userTex ? TexMode.User : TexMode.Checker)
        : tm;
  }

  private framePlane() {
    const s = this.plane.scale;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = Math.max(s.y, s.x / this.camera.aspect) / 2 / Math.tan(fov / 2) * 1.12;
    this.camera.near = dist / 500;
    this.camera.far = dist * 50;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(0, 0, dist);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- textures
  setTexMode(m: number) {
    this.texMode = m;
    U.uTexMode.value = m;
    if (this.view === 'plane') this.updatePlane();
    this.dirty = true;
    this.onChange();
  }

  setUserTexture(t: THREE.Texture) {
    this.userTex?.dispose();
    this.userTex = t;
    U.uUserTex.value = t;
    this.planeUniforms.uUserTex.value = t;
    if (this.view === 'plane') { this.updatePlane(); this.framePlane(); }
    this.dirty = true;
    this.onChange();
  }

  setChannel(ch: number) {
    U.uChannel.value = ch;
    this.dirty = true;
  }

  setCheckerScale(v: number) {
    U.uCheckerScale.value = v;
    this.dirty = true;
  }

  setWire(onModel: boolean, inUV: boolean) {
    this.wireOnModel = onModel;
    this.wireInUV = inUV;
    this.updateWireVis();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- environment
  async setEnvironment(id: string) {
    const h = HDRIS.find((x) => x.id === id) ?? HDRIS[0];
    let tex = this.envCache.get(h.id);
    if (!tex) {
      if (!h.file) {
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        tex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        pmrem.dispose();
      } else {
        tex = await new HDRLoader().setDataType(THREE.HalfFloatType).loadAsync(new URL(h.file, document.baseURI).href);
        tex.mapping = THREE.EquirectangularReflectionMapping;
      }
      this.envCache.set(h.id, tex);
    }
    this.envTex = tex;
    this.scene.environment = tex;
    this.applyBackground();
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
      s.background = new THREE.Color(this.bgMode === 'grey' ? 0x5a5d63 : this.bgMode === 'blur' || this.bgMode === 'hdri' ? 0x34363b : 0x1b1c20);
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
    this.action.play();
    this.playing = true;
    this.onChange();
  }

  togglePlay() {
    if (!this.action) return;
    this.playing = !this.playing;
    this.onChange();
  }

  seek(t: number) {
    if (!this.action || !this.mixer) return;
    this.action.time = t * this.action.getClip().duration;
    this.mixer.update(0);
    this.dirty = true;
  }

  get animTime(): { t: number; dur: number } {
    if (!this.action) return { t: 0, dur: 0 };
    return { t: this.action.time, dur: this.action.getClip().duration };
  }

  // ---------------------------------------------------------------- measure
  private ray = new THREE.Raycaster();
  measureAt(ndc: THREE.Vector2): { ratio: number; point: THREE.Vector3; uv: THREE.Vector2 | null } | null {
    if (this.view !== 'model' || !this.meshes.length) return null;
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObjects(this.meshes, false)[0];
    if (!hit) return null;
    const r = triangleRatio(hit);
    if (r === null) return null;
    let uv: THREE.Vector2 | null = null;
    const f = hit.face, a = (hit.object as THREE.Mesh).geometry.getAttribute('uvView');
    if (f && a && hit.barycoord) {
      const b = hit.barycoord;
      uv = new THREE.Vector2(
        a.getX(f.a) * b.x + a.getX(f.b) * b.y + a.getX(f.c) * b.z,
        a.getY(f.a) * b.x + a.getY(f.b) * b.y + a.getY(f.c) * b.z,
      );
    }
    return { ratio: r, point: hit.point, uv };
  }

  // ---------------------------------------------------------------- loop
  private tick() {
    const dt = (this.clock.update(), this.clock.getDelta());
    let busy = false;
    if (this.controls.update()) busy = true;
    if (U.uMorph.value !== this.morphTo) {
      const k = Math.min(1, (performance.now() - this.morphStart) / this.morphDur);
      U.uMorph.value = this.morphFrom + (this.morphTo - this.morphFrom) * ease(k);
      if (k >= 1) {
        U.uMorph.value = this.morphTo;
        if (this.morphTo === 0) this.setDoubleSided(false);
      }
      (this.udimLines.material as THREE.LineBasicMaterial).opacity = 0.5 * U.uMorph.value;
      this.updateWireVis();
      busy = true;
    }
    if (this.mixer && this.playing) {
      this.mixer.update(dt * this.speed);
      busy = true;
    }
    if (this.loaded?.splat) busy = true;
    if (busy || this.dirty) {
      this.renderer.render(this.scene, this.camera);
      this.dirty = false;
    }
  }
}

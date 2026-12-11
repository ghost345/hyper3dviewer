import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { MeshBVH, MeshBVHUniformStruct, BVHShaderGLSL, StaticGeometryGenerator } from 'three-mesh-bvh';

export type AOMode = 'off' | 'ssao' | 'rt';

/** Ray-traced AO frames accumulated before the image is considered converged. */
const RT_FRAMES = 128;
/** Rays per pixel per frame. */
const RT_SPP = 2;

/**
 * Full-resolution depth + view-space normals, shared by GTAO (which runs at half resolution)
 * and the ray tracer. Lines and points do not contribute.
 */
class GBufferPass extends Pass {
  target: THREE.WebGLRenderTarget;
  private mat = new THREE.MeshNormalMaterial();
  private hidden: THREE.Object3D[] = [];
  private clearCol = new THREE.Color();
  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    super();
    this.needsSwap = false;
    this.mat.blending = THREE.NoBlending;
    this.target = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, type: THREE.HalfFloatType });
    this.target.depthTexture = new THREE.DepthTexture(1, 1);
    this.target.depthTexture.type = THREE.UnsignedIntType;
  }
  setSize(w: number, h: number) { this.target.setSize(w, h); }
  render(renderer: THREE.WebGLRenderer) {
    this.scene.traverseVisible((o: any) => { if (o.isLine || o.isPoints || o.isLine2 || o.isSprite) this.hidden.push(o); });
    for (const o of this.hidden) o.visible = false;
    const bg = this.scene.background, ov = this.scene.overrideMaterial;
    const ca = renderer.getClearAlpha();
    renderer.getClearColor(this.clearCol);
    this.scene.background = null;
    this.scene.overrideMaterial = this.mat;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x7777ff, 1);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = ov;
    this.scene.background = bg;
    renderer.setClearColor(this.clearCol, ca);
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;
  }
  dispose() { this.target.dispose(); this.mat.dispose(); }
}

/**
 * Progressive ray-traced ambient occlusion.
 * Reads depth + normals from the GTAO G-buffer, traces cosine-weighted rays against a BVH of the
 * posed scene and keeps a running mean. While the view moves the image shows GTAO; once the camera
 * stops the traced result fades in and converges in about a second, so no denoiser is needed.
 */
class RTAOPass extends Pass {
  frames = 0;
  bvhDirty = true;
  meshes: THREE.Mesh[] = [];
  private bvh: MeshBVH | null = null;
  private bvhGeo: THREE.BufferGeometry | null = null;
  private accum: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private trace: THREE.ShaderMaterial;
  private blend: THREE.ShaderMaterial;
  private quad = new FullScreenQuad();

  constructor(private gtao: GTAOPass, private camera: THREE.PerspectiveCamera) {
    super();
    const opt = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.accum = [new THREE.WebGLRenderTarget(1, 1, opt), new THREE.WebGLRenderTarget(1, 1, opt)];
    this.trace = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      defines: { SPP: RT_SPP },
      uniforms: {
        bvh: { value: new MeshBVHUniformStruct() },
        tDepth: { value: null }, tNormal: { value: null }, tPrev: { value: null },
        projInv: { value: new THREE.Matrix4() }, camWorld: { value: new THREE.Matrix4() },
        camPos: { value: new THREE.Vector3() },
        frame: { value: 0 }, radius: { value: 1 }, eps: { value: 1e-3 },
      },
      vertexShader: 'out vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        precision highp isampler2D;
        precision highp usampler2D;
        ${BVHShaderGLSL.common_functions}
        ${BVHShaderGLSL.bvh_struct_definitions}
        ${BVHShaderGLSL.bvh_ray_functions}
        uniform BVH bvh;
        uniform sampler2D tDepth, tNormal, tPrev;
        uniform mat4 projInv, camWorld;
        uniform vec3 camPos;
        uniform float frame, radius, eps;
        in vec2 vUv;
        out vec4 outColor;
        uint h3seed;
        float rnd() {
          h3seed = h3seed * 747796405u + 2891336453u;
          uint w = ( ( h3seed >> ( ( h3seed >> 28u ) + 4u ) ) ^ h3seed ) * 277803737u;
          return float( ( w >> 22u ) ^ w ) / 4294967295.0;
        }
        void main() {
          float prev = texture( tPrev, vUv ).r;
          float d = texture( tDepth, vUv ).r;
          if ( d >= 1.0 ) { outColor = vec4( 1.0 ); return; }
          vec4 vp = projInv * vec4( vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 );
          vp /= vp.w;
          vec3 wp = ( camWorld * vp ).xyz;
          vec3 n = normalize( ( camWorld * vec4( texture( tNormal, vUv ).xyz * 2.0 - 1.0, 0.0 ) ).xyz );
          if ( dot( n, camPos - wp ) < 0.0 ) n = -n;
          uvec2 px = uvec2( gl_FragCoord.xy );
          h3seed = px.x * 1973u + px.y * 9277u + uint( frame ) * 26699u;
          rnd();
          vec3 t = normalize( abs( n.y ) < 0.99 ? cross( n, vec3( 0.0, 1.0, 0.0 ) ) : cross( n, vec3( 1.0, 0.0, 0.0 ) ) );
          vec3 b = cross( n, t );
          // larger offset at grazing angles, where depth reconstruction is least precise
          float facing = abs( dot( n, normalize( camPos - wp ) ) );
          float bias = eps * ( 1.0 + length( vp.xyz ) * 0.002 ) * ( 1.0 + 6.0 * ( 1.0 - facing ) );
          vec3 o = wp + n * bias;
          float occ = 0.0;
          for ( int i = 0; i < SPP; i++ ) {
            // cosine-weighted hemisphere sample
            float r1 = rnd(), r2 = rnd();
            float r = sqrt( r1 ), phi = 6.2831853 * r2;
            vec3 dir = normalize( t * ( r * cos( phi ) ) + b * ( r * sin( phi ) ) + n * sqrt( max( 0.0, 1.0 - r1 ) ) );
            uvec4 faceIndices; vec3 faceNormal; vec3 bary; float side; float dist;
            if ( bvhIntersectFirstHit( bvh, o, dir, faceIndices, faceNormal, bary, side, dist ) && dist < radius ) {
              float k = dist / radius;
              occ += 1.0 - k * k;
            }
          }
          float ao = 1.0 - occ / float( SPP );
          outColor = vec4( vec3( ( prev * frame + ao ) / ( frame + 1.0 ) ), 1.0 );
        }`,
    });
    this.blend = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, tAO: { value: null }, amount: { value: 0 }, debug: { value: 0 }, power: { value: 1.6 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        uniform sampler2D tDiffuse, tAO; uniform float amount, debug, power; varying vec2 vUv;
        void main(){ vec4 c = texture2D(tDiffuse, vUv); float ao = pow(max(texture2D(tAO, vUv).r, 0.0), power);
          gl_FragColor = vec4(mix(c.rgb, vec3(1.0), debug) * mix(1.0, ao, amount), c.a); }`,
      depthTest: false, depthWrite: false,
    });
  }

  setSize(w: number, h: number) {
    for (const t of this.accum) t.setSize(w, h);
    this.frames = 0;
  }

  /** Set when the trace shader failed to compile on this GPU. */
  failed = false;
  private checked = false;
  get progress() { return Math.min(1, this.frames / RT_FRAMES); }

  setPower(p: number) { this.blend.uniforms.power.value = p; }

  /** Crossfade weight of the traced result (GTAO is shown for the rest). */
  // hard switch (no crossfade: two AO terms multiplied together look too dark)
  get amount() { return this.frames >= 12 ? 1 : 0; }
  get converged() { return this.frames >= RT_FRAMES; }

  private rebuild() {
    this.bvhDirty = false;
    this.bvhGeo?.dispose();
    this.bvh = null;
    this.bvhGeo = null;
    const vis = this.meshes.filter((m) => {
      let o: THREE.Object3D | null = m;
      while (o) { if (!o.visible) return false; o = o.parent; }
      return true;
    });
    if (!vis.length) return;
    const gen = new StaticGeometryGenerator(vis);
    // the generator also collects child meshes: drop wireframe and inspection overlays,
    // they duplicate the surface and would double the work for every ray
    gen.meshes = gen.meshes.filter((m: THREE.Mesh) => !m.userData.h3helper && !(m.material as any)?.wireframe);
    (gen as any)._intermediateGeometry = gen.meshes.map(() => new THREE.BufferGeometry());
    gen.attributes = ['position'];
    gen.useGroups = false;
    this.bvhGeo = gen.generate();
    this.bvh = new MeshBVH(this.bvhGeo, { maxLeafSize: 8 } as any);
    this.trace.uniforms.bvh.value.updateFrom(this.bvh);
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    if (this.bvhDirty) this.rebuild();
    if (this.bvh && this.frames < RT_FRAMES) {
      const u = this.trace.uniforms, cam = this.camera;
      u.tDepth.value = this.gtao.depthTexture;
      u.tNormal.value = this.gtao.normalTexture;
      u.tPrev.value = this.accum[0].texture;
      u.projInv.value.copy(cam.projectionMatrixInverse);
      u.camWorld.value.copy(cam.matrixWorld);
      u.camPos.value.setFromMatrixPosition(cam.matrixWorld);
      u.frame.value = this.frames;
      this.quad.material = this.trace;
      renderer.setRenderTarget(this.accum[1]);
      this.quad.render(renderer);
      this.accum.reverse();
      this.frames++;
      if (!this.checked) {
        this.checked = true;
        const prog = (renderer.properties.get(this.trace) as any).currentProgram;
        if (prog && prog.diagnostics && prog.diagnostics.runnable === false) this.failed = true;
      }
    }
    this.blend.uniforms.tDiffuse.value = readBuffer.texture;
    this.blend.uniforms.tAO.value = this.accum[0].texture;
    this.blend.uniforms.amount.value = this.bvh && !this.failed ? this.amount : 0;
    this.quad.material = this.blend;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  setRadius(r: number) {
    this.trace.uniforms.radius.value = r;
    this.trace.uniforms.eps.value = r * 2e-3;
  }

  dispose() {
    this.accum.forEach((t) => t.dispose());
    this.bvhGeo?.dispose();
    this.trace.dispose();
    this.blend.dispose();
    this.quad.dispose();
  }
}

/** Post-processing chain used only while AO is on (otherwise the viewer renders directly). */
export class AOPipeline {
  private composer: EffectComposer;
  private gtao: GTAOPass;
  private gtaoHalf: GTAOPass;
  private gtaoFull: GTAOPass;
  private gbuf: GBufferPass;
  private rt: RTAOPass;
  mode: AOMode = 'ssao';

  /** Fake orthographic projection on the viewer's camera: GTAO must reconstruct depth linearly. */
  setOrtho(v: boolean) {
    for (const p of [this.gtaoHalf, this.gtaoFull]) {
      const m = (p as any).gtaoMaterial as THREE.ShaderMaterial;
      m.defines.PERSPECTIVE_CAMERA = v ? 0 : 1;
      m.needsUpdate = true;
    }
  }

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, private camera: THREE.PerspectiveCamera) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.composer.addPass(new RenderPass(scene, camera));
    this.gbuf = new GBufferPass(scene, camera);
    this.composer.addPass(this.gbuf);
    const gb = { depthTexture: this.gbuf.target.depthTexture!, normalTexture: this.gbuf.target.texture };
    // half resolution while the view moves, full resolution once it stops
    this.gtaoHalf = new GTAOPass(scene, camera, size.x, size.y, gb);
    this.gtaoHalf.updatePdMaterial({ lumaPhi: 10, depthPhi: 4, normalPhi: 4, radius: 3, rings: 2, samples: 8 });
    this.gtaoFull = new GTAOPass(scene, camera, size.x, size.y, gb);
    this.gtaoFull.updatePdMaterial({ lumaPhi: 10, depthPhi: 4, normalPhi: 4, radius: 4, rings: 2, samples: 16 });
    this.composer.addPass(this.gtaoHalf);
    this.composer.addPass(this.gtaoFull);
    this.gtao = this.gtaoHalf;
    this.rt = new RTAOPass(this.gtao, camera);
    this.composer.addPass(this.rt);
    this.composer.addPass(new OutputPass());
    this.setSize();
  }

  setSize() {
    const r = this.renderer;
    const s = r.getSize(new THREE.Vector2());
    this.composer.setPixelRatio(r.getPixelRatio());
    this.composer.setSize(s.x, s.y);
    // screen-space AO is low frequency: compute it at half resolution (4x fewer pixels);
    // the ray tracer runs at full resolution, but only while the view is still
    const pr = r.getPixelRatio();
    const w = Math.max(1, Math.round((s.x * pr) / 2)), h = Math.max(1, Math.round((s.y * pr) / 2));
    this.gtaoHalf.setSize(w, h);
  }

  private power = 1.6;
  /** Strength as an exponent on the AO term (1 = default). */
  setStrength(k: number) {
    this.power = 1.6 * k;
    for (const g of [this.gtaoHalf, this.gtaoFull]) g.updateGtaoMaterial({ scale: this.power });
    this.rt.setPower(this.power);
  }

  /** 0..1 progress of the ray-traced AO, or -1 when it is not running. */
  get rtProgress() { return this.mode === 'rt' && this.rt.enabled ? this.rt.progress : -1; }
  get rtFailed() { return this.rt.failed; }

  /** World-space AO radius, derived from the model size. */
  setScale(sceneRadius: number) {
    const r = Math.max(sceneRadius, 1e-4);
    // thin thickness: only geometry close behind the surface occludes, which avoids dark halos
    // around silhouettes in front of distant parts
    const p = { radius: r * 0.08, thickness: r * 0.03, distanceExponent: 1.5, distanceFallOff: 1, scale: this.power };
    this.gtaoHalf.updateGtaoMaterial({ ...p, samples: 8 });
    this.gtaoFull.updateGtaoMaterial({ ...p, samples: 16 });
    this.rt.setRadius(r * 0.25);
    this.reset();
  }

  setMeshes(meshes: THREE.Mesh[]) {
    this.rt.meshes = meshes;
    this.invalidateGeometry();
  }

  /** Geometry or pose changed: rebuild the BVH before the next traced frame. */
  invalidateGeometry() { this.rt.bvhDirty = true; this.rt.frames = 0; }

  /** View changed: restart accumulation. */
  reset() { this.rt.frames = 0; }

  /** True while ray-traced AO still wants more frames. */
  get accumulating() { return this.lastMoving || (this.mode === 'rt' && !this.rt.converged && !this.rt.failed); }
  private lastMoving = false;

  private lastView = new THREE.Matrix4();
  private lastProj = new THREE.Matrix4();

  /** True when the camera really moved since the last frame (damping noise ignored). */
  private cameraMoved(cam: THREE.PerspectiveCamera) {
    const a = cam.matrixWorld.elements, b = this.lastView.elements;
    const p = cam.projectionMatrix.elements, q = this.lastProj.elements;
    let d = 0;
    for (let i = 0; i < 16; i++) d = Math.max(d, Math.abs(a[i] - b[i]) / (1 + Math.abs(a[i])), Math.abs(p[i] - q[i]) / (1 + Math.abs(p[i])));
    this.lastView.copy(cam.matrixWorld);
    this.lastProj.copy(cam.projectionMatrix);
    return d > 1e-6;
  }

  render(sceneChanged: boolean) {
    const moving = this.cameraMoved(this.camera);
    if (moving || sceneChanged) this.rt.frames = 0;
    const rt = this.mode === 'rt' && !moving && !this.rt.failed;
    this.lastMoving = moving;
    this.gtaoHalf.enabled = moving;
    this.gtaoFull.enabled = !moving;
    this.gtao = moving ? this.gtaoHalf : this.gtaoFull;
    (this.rt as any).gtao = this.gtao;
    this.rt.enabled = rt;
    // once the traced AO is shown (from this frame on), screen-space AO is switched off completely
    if (rt && this.rt.frames + 1 >= 12) { this.gtaoHalf.enabled = false; this.gtaoFull.enabled = false; }
    this.gtao.blendIntensity = 1;
    this.composer.render();
  }

  dispose() {
    this.rt.dispose();
    this.gbuf.dispose();
    this.gtaoHalf.dispose();
    this.gtaoFull.dispose();
    this.composer.dispose();
  }
}

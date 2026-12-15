import * as THREE from 'three';

/**
 * Global uniforms shared by every patched material in the scene.
 * One object, so switching modes is just a uniform write: no shader recompiles.
 */
export const U = {
  uMorph: { value: 0 },
  // lit-side colour of the clay (linear); default = ZBrush red wax
  uClayColor: { value: new THREE.Color(0.2745, 0.1243, 0.0985) },
  uClayGhost: { value: 0 },

  uUVOrigin: { value: new THREE.Vector3() },
  uUVRight: { value: new THREE.Vector3(1, 0, 0) },
  uUVUp: { value: new THREE.Vector3(0, 1, 0) },
  uUVNormal: { value: new THREE.Vector3(0, 0, 1) },
  uTexMode: { value: 0 },
  uCheckerScale: { value: 8 },
  uUserTex: { value: null as THREE.Texture | null },
  uChannel: { value: 0 }, // 0 rgb, 1 r, 2 g, 3 b, 4 a
  uLabels: { value: null as THREE.Texture | null },
  uDensRef: { value: 1 },
  uDistMax: { value: 3 }, // distortion ramp: red at this stretch
  uWireColor: { value: new THREE.Color(0x111111) },
  uWireOpacity: { value: 1 },
  uMatView: { value: 0 },
  uNormFlipY: { value: 0 },
};

/** Texture modes (keep in sync with the UI buttons). */
export const TexMode = {
  Material: 0,
  Checker: 1,
  Gradient: 2,
  Udim: 3,
  Density: 4,
  User: 5,
  Clay: 6,
  Distortion: 7,
} as const;

/** Material channel shown instead of the shaded result (0 = normal shading). */
export const MatView = { Off: 0, BaseColor: 1, Roughness: 2, Metallic: 3, Normal: 4, AO: 5, Emissive: 6, Alpha: 7, UV: 8, TangentNormal: 9 } as const;

/**
 * Clay: the look of ZBrush's default red wax MatCap. Like a matcap, the shading is a function of
 * the view-space normal only, so the environment and exposure do not change it. The terms were
 * fitted to a ZBrush render of a sphere (about 8/255 RMS error):
 * - a wrapped key light from the front, slightly above;
 * - wax tint: shadowed areas are not just darker but more saturated (base^(1 + 3.75 * shadow)),
 *   which gives the deep red falloff towards the edges;
 * - a dark band on surfaces facing down;
 * - a broad, soft, pinkish highlight around the view axis;
 * - mild screen-space curvature, so creases darken and ridges catch light at any distance.
 * Ghost: white, with Fresnel transparency: faces turned to the camera fade out and silhouettes stay solid.
 */
const CLAY = /* glsl */ `
#if defined( H3_NORMAL ) && defined( H3_VIEWPOS )
if ( uTexMode == 6 && uMatView == 0 && uMorph < 0.001 ) {
  vec3 cn = normalize( normal );
  vec3 cv = normalize( vViewPosition );
  vec3 cp = - vViewPosition;
  vec3 base = uClayColor;
  vec3 tint = base / max( max( base.r, base.g ), max( base.b, 1e-4 ) );
  float d = clamp( ( dot( cn, vec3( 0.0508, 0.4616, 0.8856 ) ) + 0.2 ) / 1.2, 0.0, 1.0 );
  vec3 col = base * ( 0.1 + 0.9 * d ) * pow( tint, vec3( 3.75 * ( 1.0 - d ) ) );
  col *= smoothstep( -1.03, -0.73, cn.y );
  float sp = pow( max( dot( cn, vec3( 0.034, 0.1257, 0.9915 ) ), 0.0 ), 32.0 );
  col += 0.15 * mix( tint, vec3( 1.0, 0.3, 0.65 ), 0.5 ) * sp;
  vec3 dpx = dFdx( cp ), dpy = dFdy( cp );
  float den = max( dot( dpx, dpx ) + dot( dpy, dpy ), 1e-24 );
  float curv = ( dot( dFdx( cn ), dpx ) + dot( dFdy( cn ), dpy ) ) / sqrt( den );
  col *= clamp( 1.0 + 1.6 * clamp( curv, -0.4, 0.4 ), 0.5, 1.4 );
  float alpha = 1.0;
  if ( uClayGhost == 1 ) {
    // white, softly shaded; silhouettes glow so the outline reads against a dark background
    float f = 1.0 - abs( dot( cn, cv ) );
    alpha = clamp( 0.06 + 1.1 * f * f, 0.0, 1.0 );
    col = mix( vec3( 0.18 + 0.3 * d ), vec3( 0.85 ), f * f ) + 0.12 * sp;
  }
  gl_FragColor = linearToOutputTexel( vec4( col, alpha ) );
}
#endif
`;

const MATVIEW = /* glsl */ `
if ( uMatView > 0 ) {
  vec3 mv = vec3( 0.0 );
  if ( uMatView == 1 ) mv = linearToOutputTexel( vec4( diffuseColor.rgb, 1.0 ) ).rgb;
  #ifdef STANDARD
  else if ( uMatView == 2 ) mv = vec3( roughnessFactor );
  else if ( uMatView == 3 ) mv = vec3( metalnessFactor );
  #else
  else if ( uMatView == 2 || uMatView == 3 ) mv = vec3( 1.0, 0.0, 1.0 );
  #endif
  #ifdef H3_NORMAL
  // in the UV layout show the model's own orientation, not the flat sheet's
  else if ( uMatView == 4 ) {
    vec3 wn = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
    if ( uMorph > 0.001 ) {
      // smooth vertex normal if the mesh has one, else the face normal of the original 3D triangle
      if ( dot( vH3WN, vH3WN ) > 0.25 ) wn = normalize( vH3WN );
      else {
        wn = normalize( cross( dFdx( vH3WP ), dFdy( vH3WP ) ) );
        if ( ! gl_FrontFacing ) wn = -wn;
      }
    }
    mv = wn * 0.5 + 0.5;
  }
  #endif
  #ifdef USE_AOMAP
  else if ( uMatView == 5 ) mv = vec3( texture2D( aoMap, vAoMapUv ).r );
  #else
  else if ( uMatView == 5 ) mv = vec3( 1.0 );
  #endif
  #ifdef H3_EMISSIVE
  else if ( uMatView == 6 ) mv = linearToOutputTexel( vec4( totalEmissiveRadiance, 1.0 ) ).rgb;
  #else
  else if ( uMatView == 6 ) mv = vec3( 0.0 );
  #endif
  else if ( uMatView == 7 ) mv = vec3( diffuseColor.a );
  else if ( uMatView == 8 ) mv = vec3( fract( vUVv ), 0.0 );
  #ifdef USE_NORMALMAP
  else if ( uMatView == 9 ) { mv = texture2D( normalMap, vNormalMapUv ).rgb; if ( uNormFlipY == 1 ) mv.g = 1.0 - mv.g; }
  #else
  else if ( uMatView == 9 ) mv = vec3( 0.5, 0.5, 1.0 );
  #endif
  gl_FragColor = vec4( mv, 1.0 );
}
`;

const VERT_HEAD = /* glsl */ `
attribute vec2 uvView;
attribute float texDensity;
attribute float texStretch;
varying float vStretch;
varying vec3 vH3WN;
varying vec3 vH3WP;
uniform float uMorph;
uniform vec3 uUVOrigin, uUVRight, uUVUp, uUVNormal;
varying vec2 vUVv;
varying float vDens;
`;

const PROJECT = /* glsl */ `
vec4 h3p = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  h3p = batchingMatrix * h3p;
#endif
#ifdef USE_INSTANCING
  h3p = instanceMatrix * h3p;
#endif
h3p = modelMatrix * h3p;
vH3WP = h3p.xyz;
vec3 h3uv = uUVOrigin + uvView.x * uUVRight + uvView.y * uUVUp;
h3p.xyz = mix( h3p.xyz, h3uv, uMorph );
vec4 mvPosition = viewMatrix * h3p;
gl_Position = projectionMatrix * mvPosition;
vUVv = uvView;
vDens = texDensity;
vStretch = texStretch;
`;

const NORMAL_FIX = /* glsl */ `
vH3WN = inverseTransformDirection( transformedNormal, viewMatrix );
transformedNormal = normalize( mix( transformedNormal, ( viewMatrix * vec4( uUVNormal, 0.0 ) ).xyz, uMorph ) );
`;

const FRAG_HEAD = /* glsl */ `
uniform int uTexMode;
uniform vec3 uClayColor;
uniform int uClayGhost;
uniform float uCheckerScale;
uniform sampler2D uUserTex;
uniform sampler2D uLabels;
uniform int uChannel;
uniform float uDensRef;
uniform float uDistMax;
uniform float uMorph;
uniform int uMatView;
uniform int uNormFlipY;
varying vec2 vUVv;
varying float vDens;
varying float vStretch;
varying vec3 vH3WN;
varying vec3 vH3WP;

vec3 h3hsv( vec3 c ) {
  vec3 p = abs( fract( c.xxx + vec3( 0.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 );
  return c.z * mix( vec3( 1.0 ), clamp( p - 1.0, 0.0, 1.0 ), c.y );
}
vec3 h3lin( vec3 s ) { return pow( s, vec3( 2.2 ) ); }
float h3grid( vec2 uv, float n, float w ) {
  vec2 g = abs( fract( uv * n - 0.5 ) - 0.5 ) / fwidth( uv * n );
  return 1.0 - clamp( min( g.x, g.y ) - w, 0.0, 1.0 );
}
// UDIM number label (1001..1100) sampled from a 10x10 atlas.
vec4 h3label( vec2 uv, vec2 box ) {
  vec2 tile = floor( uv );
  if ( tile.x < 0.0 || tile.x > 9.0 || tile.y < 0.0 || tile.y > 9.0 ) return vec4( 0.0 );
  vec2 l = ( fract( uv ) - 0.5 ) / box + 0.5;
  if ( any( lessThan( l, vec2( 0.0 ) ) ) || any( greaterThan( l, vec2( 1.0 ) ) ) ) return vec4( 0.0 );
  return texture2D( uLabels, ( tile + l ) / 10.0 );
}
// design ramps (tokens.css): density blue - white - red, distortion blue - teal - yellow - red
vec3 h3ramp4( float t, vec3 a, vec3 b, vec3 c, vec3 d, vec3 e ) {
  t = clamp( t, 0.0, 1.0 ) * 4.0;
  if ( t < 1.0 ) return mix( a, b, t );
  if ( t < 2.0 ) return mix( b, c, t - 1.0 );
  if ( t < 3.0 ) return mix( c, d, t - 2.0 );
  return mix( d, e, t - 3.0 );
}
vec3 h3ramp3( float t, vec3 a, vec3 b, vec3 c, vec3 d ) {
  t = clamp( t, 0.0, 1.0 ) * 3.0;
  if ( t < 1.0 ) return mix( a, b, t );
  if ( t < 2.0 ) return mix( b, c, t - 1.0 );
  return mix( c, d, t - 2.0 );
}
vec3 h3heat( float t ) { // t in -1..1, blue -> green -> red
  t = clamp( t * 0.5 + 0.5, 0.0, 1.0 );
  return h3hsv( vec3( ( 1.0 - t ) * 0.66, 0.85, 0.95 ) );
}
vec3 h3tex( vec2 uv, inout float alpha ) {
  vec2 tile = floor( uv );
  if ( uTexMode == 1 ) { // checker
    vec2 c = floor( uv * uCheckerScale );
    float k = mod( c.x + c.y, 2.0 );
    vec3 col = mix( vec3( 0.12 ), vec3( 0.92 ), k );
    // red marker in the 0,0 corner of each tile so orientation is readable
    // (one cell at fine scales, never more than 1/8 of the tile)
    vec2 f = fract( uv );
    float mk = min( 1.0 / uCheckerScale, 0.125 );
    if ( f.x < mk && f.y < mk ) col = mix( col, vec3( 0.95, 0.2, 0.2 ), 0.85 );
    return h3lin( col );
  }
  if ( uTexMode == 2 ) { // coordinate gradient
    vec2 f = fract( uv );
    vec3 col = vec3( f.x, f.y, 0.15 + 0.35 * mod( tile.x + tile.y, 2.0 ) );
    col = mix( col, vec3( 1.0 ), 0.35 * h3grid( uv, 10.0, 0.0 ) );
    col = mix( col, vec3( 0.0 ), 0.9 * h3grid( uv, 1.0, 1.0 ) );
    vec4 lab = h3label( uv, vec2( 0.35, 0.14 ) );
    col = mix( col, lab.rgb, lab.a );
    return h3lin( col );
  }
  if ( uTexMode == 3 ) { // UDIM colors
    float id = tile.x + tile.y * 10.0;
    vec3 base = h3hsv( vec3( fract( id * 0.6180339 + 0.05 ), 0.62, 0.95 ) );
    vec2 c = floor( uv * uCheckerScale );
    float k = mod( c.x + c.y, 2.0 );
    vec3 col = base * mix( 0.72, 1.0, k );
    vec2 f = fract( uv );
    col *= mix( 0.75, 1.05, f.y ); // vertical gradient inside the tile
    col = mix( col, vec3( 0.0 ), 0.9 * h3grid( uv, 1.0, 1.0 ) );
    vec4 lab = h3label( uv, vec2( 0.5, 0.2 ) );
    col = mix( col, lab.rgb, lab.a );
    return h3lin( col );
  }
  if ( uTexMode == 4 ) { // texel density heatmap
    float r = log2( max( vDens, 1e-8 ) / uDensRef ); // -1 = half the median, +1 = twice
    return h3lin( h3ramp4( r * 0.5 + 0.5, vec3( 0.239, 0.427, 1.0 ), vec3( 0.561, 0.69, 1.0 ), vec3( 0.925 ), vec3( 1.0, 0.604, 0.549 ), vec3( 1.0, 0.294, 0.243 ) ) );
  }
  if ( uTexMode == 7 ) { // angular distortion: ratio of the UV map's singular values
    float t = ( max( vStretch, 1.0 ) - 1.0 ) / max( uDistMax - 1.0, 0.01 ); // 1 = conformal, uDistMax = red
    vec3 col = h3ramp3( t, vec3( 0.239, 0.427, 1.0 ), vec3( 0.2, 0.765, 0.69 ), vec3( 1.0, 0.824, 0.247 ), vec3( 1.0, 0.294, 0.243 ) );
    col = mix( col, vec3( 0.0 ), 0.5 * h3grid( uv, 1.0, 0.5 ) );
    return h3lin( col );
  }
  if ( uTexMode == 5 ) { // user texture
    vec4 t = texture2D( uUserTex, uv );
    if ( uChannel == 1 ) return vec3( t.r );
    if ( uChannel == 2 ) return vec3( t.g );
    if ( uChannel == 3 ) return vec3( t.b );
    if ( uChannel == 4 ) return vec3( t.a );
    alpha *= t.a;
    return t.rgb;
  }
  return uClayColor; // clay
}
`;

const FRAG_MAP = /* glsl */ `
#include <map_fragment>
if ( uTexMode > 0 ) {
  float h3a = 1.0;
  diffuseColor.rgb = h3tex( vUVv, h3a );
  diffuseColor.a = h3a;
}
`;

/** Ensure geometry has the attributes the patched shader reads. */
export function ensureViewAttributes(geo: THREE.BufferGeometry) {
  const n = geo.getAttribute('position')?.count ?? 0;
  if (!geo.getAttribute('uvView')) {
    geo.setAttribute('uvView', geo.getAttribute('uv') ?? new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  }
  if (!geo.getAttribute('texStretch')) {
    geo.setAttribute('texStretch', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  }
  if (!geo.getAttribute('texDensity')) {
    geo.setAttribute('texDensity', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  }
}

const patched = new WeakSet<THREE.Material>();

/** Patch a material in place so it supports UV morph + override textures. */
export function patchMaterial(mat: THREE.Material, opts: { mode?: 'surface' | 'wire' | 'overlay' } = {}) {
  const mode = opts.mode ?? 'surface';
  if (patched.has(mat)) return;
  patched.add(mat);
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    Object.assign(shader.uniforms, U);
    let v = shader.vertexShader;
    v = VERT_HEAD + v;
    v = v.replace('void main() {', 'void main() {\n vH3WN = vec3( 0.0 );');
    v = v.replace('#include <project_vertex>', PROJECT);
    if (v.includes('#include <defaultnormal_vertex>')) {
      v = v.replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\n' + NORMAL_FIX);
    }
    shader.vertexShader = v;
    if (mode === 'surface') {
      let f = shader.fragmentShader;
      const emissive = f.includes('totalEmissiveRadiance');
      const hasNormal = f.includes('#include <normal_fragment_begin>');
      // material channel view goes after colorspace conversion so data values stay raw
      const anchor = f.includes('#include <colorspace_fragment>') ? '#include <colorspace_fragment>' : '#include <dithering_fragment>';
      const viewPos = f.includes('vViewPosition') || /lights_(lambert|phong|toon)_pars_fragment/.test(f);
      f = f.replace(anchor, anchor + '\n' + CLAY + MATVIEW);
      shader.fragmentShader = (emissive ? '#define H3_EMISSIVE\n' : '') + (hasNormal ? '#define H3_NORMAL\n' : '') + (viewPos ? '#define H3_VIEWPOS\n' : '') + FRAG_HEAD + f
        .replace('#include <map_fragment>', FRAG_MAP)
        // Diagnostic textures must read as plain diffuse: drop metal, glow and clear-coat effects.
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n if ( uTexMode > 0 && uMatView == 0 ) metalnessFactor = 0.0;')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n if ( uTexMode > 0 && uMatView == 0 ) roughnessFactor = 0.7;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n if ( uTexMode > 0 && uMatView == 0 ) totalEmissiveRadiance = vec3( 0.0 );');
    } else if (mode === 'wire') {
      shader.fragmentShader = 'uniform float uWireOpacity;\n' + shader.fragmentShader.replace(
        '#include <opaque_fragment>', '#include <opaque_fragment>\n gl_FragColor.a *= uWireOpacity;');
    }
  };
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => prevKey() + '|h3' + mode;
  mat.needsUpdate = true;
}

/** 10x10 atlas with UDIM numbers 1001..1100, white text with dark outline. */
export function makeLabelAtlas(): THREE.Texture {
  // cells are 2.5:1, the same aspect as the label boxes in UV space, so digits keep their shape
  const CW = 250, CH = 100, W = CW * 10, H = CH * 10;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold ${CH * 0.74}px Consolas, monospace`;
  g.lineJoin = 'round';
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 10; x++) {
      const label = String(1001 + x + y * 10);
      const cx = (x + 0.5) * CW;
      const cy = H - (y + 0.5) * CH + CH * 0.04; // canvas y is flipped vs. UV v
      g.lineWidth = CH * 0.12;
      g.strokeStyle = 'rgba(0,0,0,0.85)';
      g.strokeText(label, cx, cy);
      g.fillStyle = '#fff';
      g.fillText(label, cx, cy);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  return t;
}

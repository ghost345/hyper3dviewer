import * as THREE from 'three';

const p = new THREE.Vector3(), q = new THREE.Vector3(), d = new THREE.Vector3();
const nm = new THREE.Matrix3();

/**
 * Vertex normals or tangents drawn as lines in world space.
 * Unlike three's VertexNormalsHelper it follows skinning and morph targets: each vector is
 * posed by deforming a point slightly along it and measuring the direction afterwards.
 */
export class PosedVectorsHelper extends THREE.LineSegments {
  private animated: boolean;
  constructor(private mesh: THREE.Mesh, private size: number, private attr: 'normal' | 'tangent', color: number) {
    const n = mesh.geometry.getAttribute('position').count;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    super(g, new THREE.LineBasicMaterial({ color, toneMapped: false }));
    this.matrixAutoUpdate = false;
    this.frustumCulled = false;
    this.animated = !!(mesh as THREE.SkinnedMesh).isSkinnedMesh || !!mesh.morphTargetInfluences?.length;
    this.update();
  }

  update() {
    const m = this.mesh, geo = m.geometry;
    const vec = geo.getAttribute(this.attr);
    const out = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    if (!vec) return;
    m.updateWorldMatrix(true, false);
    const mw = m.matrixWorld;
    nm.getNormalMatrix(mw);
    const sk = m as THREE.SkinnedMesh;
    const skinned = !!sk.isSkinnedMesh;
    const posA = geo.getAttribute('position');
    // small step relative to the model, so bending bones barely bend the probe
    const eps = this.size * 0.05;
    for (let i = 0; i < vec.count; i++) {
      if (this.animated) {
        // getVertexPosition applies morph targets and skinning
        m.getVertexPosition(i, p);
        d.fromBufferAttribute(vec, i).normalize();
        if (skinned) {
          // morphed rest position + offset, then skinned the same way
          q.fromBufferAttribute(posA, i);
          const mi = m.morphTargetInfluences;
          if (mi?.length) {
            const mp = geo.morphAttributes.position;
            const rel = geo.morphTargetsRelative;
            const base = q.clone();
            for (let k = 0; k < mi.length; k++) {
              const w = mi[k];
              if (!w || !mp?.[k]) continue;
              d.set(mp[k].getX(i), mp[k].getY(i), mp[k].getZ(i));
              if (rel) q.addScaledVector(d, w); else q.addScaledVector(d.sub(base), w);
            }
            d.fromBufferAttribute(vec, i).normalize();
          }
          q.addScaledVector(d, eps);
          sk.applyBoneTransform(i, q);
          d.subVectors(q, p).transformDirection(mw);
        } else if (this.attr === 'normal') d.applyMatrix3(nm).normalize();
        else d.transformDirection(mw);
        p.applyMatrix4(mw);
      } else {
        p.fromBufferAttribute(posA, i).applyMatrix4(mw);
        d.fromBufferAttribute(vec, i);
        if (this.attr === 'normal') d.applyMatrix3(nm).normalize(); else d.transformDirection(mw);
      }
      out.setXYZ(i * 2, p.x, p.y, p.z);
      out.setXYZ(i * 2 + 1, p.x + d.x * this.size, p.y + d.y * this.size, p.z + d.z * this.size);
    }
    out.needsUpdate = true;
  }

  get isAnimated() { return this.animated; }

  dispose() {
    this.geometry.dispose();
    (this.material as THREE.Material).dispose();
  }
}

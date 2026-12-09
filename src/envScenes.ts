import * as THREE from 'three';

/**
 * Procedural studio environments (no files). Unlike three's RoomEnvironment they keep
 * dark areas around the softboxes, so models get readable shape and contrast.
 */
function box(scene: THREE.Scene, w: number, h: number, d: number, pos: [number, number, number], intensity: number, rotY = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(intensity) }));
  m.position.set(...pos);
  m.rotation.y = rotY;
  scene.add(m);
  return m;
}

function room(wall: number, floor: number): THREE.Scene {
  const s = new THREE.Scene();
  const walls = new THREE.Mesh(new THREE.BoxGeometry(30, 16, 30), new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(wall), side: THREE.BackSide }));
  walls.position.y = 6;
  s.add(walls);
  const fl = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(floor) }));
  fl.rotation.x = -Math.PI / 2;
  fl.position.y = -1.99;
  s.add(fl);
  return s;
}

/** Soft studio: big overhead box, key and fill strips, dim walls and dark floor. */
export function softStudio(): THREE.Scene {
  const s = room(0.06, 0.02);
  box(s, 8, 0.2, 6, [0, 13.5, 0], 6); // overhead
  box(s, 0.2, 7, 4, [-12, 5, 4], 9, 0.5); // key
  box(s, 0.2, 5, 3, [12, 4, -2], 2.5, -0.4); // fill
  box(s, 6, 3, 0.2, [0, 6, -14], 3); // rim
  return s;
}

/** High-contrast studio: one key softbox, a thin rim, everything else almost black. */
export function contrastStudio(): THREE.Scene {
  const s = room(0.012, 0.005);
  box(s, 0.2, 6, 5, [-11, 6, 6], 18, 0.6); // key
  box(s, 0.3, 10, 0.6, [10, 5, -10], 6); // rim strip
  return s;
}

/** Flat neutral grey dome with a gentle top light: for judging colors/materials. */
export function neutralDome(): THREE.Scene {
  const s = room(0.35, 0.18);
  box(s, 14, 0.2, 14, [0, 13.8, 0], 1.6);
  return s;
}

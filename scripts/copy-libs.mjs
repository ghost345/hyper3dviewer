// Copies WASM decoders/importers from node_modules into public/libs (not committed).
import { cpSync, mkdirSync } from 'node:fs';

const jobs = [
  ['node_modules/three/examples/jsm/libs/draco/gltf', 'public/libs/draco'],
  ['node_modules/three/examples/jsm/libs/basis', 'public/libs/basis'],
  ['node_modules/occt-import-js/dist/occt-import-js.js', 'public/libs/occt/occt-import-js.js'],
  ['node_modules/occt-import-js/dist/occt-import-js.wasm', 'public/libs/occt/occt-import-js.wasm'],
  ['node_modules/assimpjs/dist/assimpjs.js', 'public/libs/assimp/assimpjs.js'],
  ['node_modules/assimpjs/dist/assimpjs.wasm', 'public/libs/assimp/assimpjs.wasm'],
  ['node_modules/rhino3dm/rhino3dm.js', 'public/libs/rhino3dm/rhino3dm.js'],
  ['node_modules/rhino3dm/rhino3dm.wasm', 'public/libs/rhino3dm/rhino3dm.wasm'],
];
mkdirSync('public/libs', { recursive: true });
for (const [from, to] of jobs) cpSync(from, to, { recursive: true });
console.log('libs copied');

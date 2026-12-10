# Hyper3DViewer

A fast 3D model and texture viewer for Windows (Tauri 2 + Three.js).

## Features

- **Model formats:** glTF/GLB, FBX, OBJ+MTL, STL, PLY, DAE, 3DS, USD/USDA/USDC/USDZ, 3MF, VRML, VTK/VTP, PCD, XYZ, DRC, 3DM, LWO, AMF, OFF, BVH, G-code, KMZ, MD2, VOX;
  STEP/IGES/BREP (OCCT, WASM); Gaussian splats (.ply/.splat/.spz/.ksplat, Spark); everything else (.x, .ase, .ms3d, .b3d, .dxf, older .blend…) through Assimp (WASM).
  Heavy modules load only when needed, so the window opens instantly.
- **Image formats:** PNG, JPG, WEBP, AVIF, BMP, TGA, TIFF, HDR, EXR, DDS, KTX2.
- **Textures:** on the model and in the UV view (texture under the layout; without a model, just the image with pan/zoom and a checkerboard for alpha), RGB/R/G/B/A channels, pixelated (unfiltered) mode.
- **UVs:** UV set selection, animated model ↔ layout morph (ZBrush style), UDIM tile grid.
- **UV diagnostics:** checker, coordinate gradient (U→R, V→G), per-UDIM colors with tile numbers, texel density heatmap, distortion map (blue = none, red = 2.8× stretch).
- **UV scale:** px/m for the chosen resolution, "1 tile = N m", per object, measure under the cursor (in the model and UV views).
- **Lighting:** procedural studios, neutral HDRIs (Poly Haven, CC0), your own .hdr/.exr, neutral white balance, background, exposure, rotation.
- **Ambient occlusion:** screen-space (GTAO) or ray-traced against a BVH, refined progressively while the camera is still.
- **Animation:** clips, timeline, speed.
- **Inspection:** wireframe over shading, normals and tangents, UV seams and open borders, overlapping and flipped UV triangles with statistics (also in the UV view; seams follow the animation).
- **Material channels:** base color, roughness, metallic, normal (world and tangent map), AO, emissive, alpha, UV; missing texture list.
- **Scene tree:** visibility, isolate, selection highlight, morph sliders, skeleton.
- **Tabs and recent files:** up to 8 models open at once; camera, view and channel are remembered per file.

Blender-style navigation: MMB orbit, Shift+MMB pan, wheel zoom, axis gizmo and pan/zoom buttons in the viewport corner.
An image dropped onto an open model asks for the material slot (base color, normal, roughness, metallic, AO, emissive, opacity, bump) for the selected object or all materials.

## Hotkeys

| Key | Action |
|---|---|
| U | Model ↔ UV layout |
| M | Model view |
| V | Faces in the UV view on/off |
| N | Pixelated textures (no filtering) |
| O | AO: off → SSAO → RTAO (also buttons in the top bar) |
| 1–8 | Material / Checker / UV gradient / UDIM / Density / Custom / Clay / Distortion |
| W | Wireframe on the model |
| Shift+Z | See-through wireframe display |
| Numpad 1 / 3 / 7 (+Ctrl) | Front / right / top view (opposite side) |
| Numpad . | Frame selection |
| G | Floor grid |
| F / Home | Frame all |
| H | Hide panels |
| I / Shift+I | Isolate selection / show all |
| Esc | Deselect |
| Ctrl+Tab / Ctrl+W | Next tab / close tab |
| Space | Play / pause animation |
| ← / → | Previous / next file in the folder |
| Ctrl+O | Open |

## Development

```bash
npm install
npm run dev            # browser: http://localhost:1420
npx tauri dev          # desktop (requires Rust)
npx tauri build        # installer in src-tauri/target/release/bundle
```

The Windows build (.exe, NSIS and MSI) runs in GitHub Actions on every push to `main`; the artifact `Hyper3DViewer-windows` is on the Actions tab. A `v*` tag publishes a release.

HDRIs: Poly Haven (CC0). Third-party libraries: three.js (MIT), three-mesh-bvh (MIT), Spark (MIT), occt-import-js (LGPL-2.1), assimpjs (BSD-3), rhino3dm (MIT).

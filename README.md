# Hyper3DViewer

A fast 3D model and texture viewer for Windows (Tauri 2 + Three.js).

**Web version:** https://ghost345.github.io/hyper3dviewer/ — runs in the browser, nothing is uploaded: files are opened locally. Drop a model (with its textures and .bin/.mtl files, if any) or use Open.

## Features

- **Model formats:** glTF/GLB, FBX, OBJ+MTL, STL, PLY, DAE, 3DS, USD/USDA/USDC/USDZ, 3MF, VRML, VTK/VTP, PCD, XYZ, DRC, 3DM, LWO, AMF, OFF, BVH, G-code, KMZ, MD2, VOX;
  STEP/IGES/BREP (OCCT, WASM); Gaussian splats (.ply/.splat/.spz/.ksplat, Spark); everything else (.x, .ase, .ms3d, .b3d, .dxf, older .blend…) through Assimp (WASM).
  Heavy modules load only when needed, so the window opens instantly.
- **Image formats:** PNG, JPG, WEBP, AVIF, BMP, TGA, TIFF, HDR, EXR, DDS, KTX2.
- **Textures:** on the model and in the UV view (texture under the layout; without a model, just the image with pan/zoom and a checkerboard for alpha), RGB/R/G/B/A channels, pixelated (unfiltered) mode.
- **UVs:** UV set selection, animated model ↔ layout morph (ZBrush style), UDIM tile grid.
- **UV diagnostics:** checker, coordinate gradient (U→R, V→G), per-UDIM colors with tile numbers, texel density heatmap, distortion map (blue = none, red at an adjustable stretch, 3× by default), legends on the viewport.
- **UV scale:** px/m for the chosen resolution, "1 tile = N m", per object, measure under the cursor (in the model and UV views).
- **Lighting:** procedural studios, neutral HDRIs (Poly Haven, CC0), your own .hdr/.exr, neutral white balance, background, exposure, rotation.
- **Ambient occlusion:** screen-space (GTAO) or ray-traced against a BVH, refined progressively while the camera is still.
- **Animation:** clips, frame stepping, loop, timeline with frame numbers, speed.
- **Inspection:** wireframe over shading, normals and tangents, UV seams and open borders, overlapping and flipped UV triangles with statistics (also in the UV view; seams follow the animation).
- **Material channels:** base color, roughness, metallic, normal (world and tangent map), AO, emissive, alpha, UV; missing texture list.
- **Scene tree:** filter, visibility, isolate, selection details, morph sliders, skeleton; handles thousands of objects.
- **Tabs and recent files:** models and images open in tabs; loading and errors stay inside their own tab; camera, view and channel are remembered per file.
- **Interface:** dark UI in the Hyper Texture Viewer family; one-row viewport header that collapses into menus on narrow windows; Inspector (Material / UV / Light / Info) and Scene panels become drawers when the window is small; UI scale 80–200 %.

Blender-style navigation: MMB orbit, Shift+MMB pan, wheel zoom, axis gizmo and pan/zoom buttons in the viewport corner.
An image dropped onto a texture row in the Inspector replaces that texture; dropped onto the model it asks for the material slot (base color, normal, roughness, metallic, AO, emissive, opacity, bump) for the selected object or all materials.

## Hotkeys

| Key | Action |
|---|---|
| U | Model ↔ UV layout |
| M | Model view |
| V | Faces in the UV view on/off |
| N | Pixelated textures (no filtering) |
| O | AO: off → SSAO → RTAO (also the AO menu in the viewport header) |
| 1–8 (top row) | Material / Checker / UV gradient / UDIM / Density / Clay / Distortion / Custom |
| W | Wireframe on the model |
| Shift+Z | See-through wireframe display |
| Numpad 1 / 3 / 7 (+Ctrl) | Front / right / top view (opposite side) |
| Numpad 2 / 4 / 6 / 8, 9 | Orbit by 15°, jump to the other side |
| Numpad + / − | Zoom |
| Numpad . | Frame selection |
| Ctrl+, | Settings (defaults: viewport, FPS indicator, textures, units per format, light & AO, navigation) |
| G | Floor grid |
| F / Home | Frame all |
| H | Hide panels |
| I / Shift+I | Isolate selection / show all |
| Esc | Deselect |
| Ctrl+Tab / Ctrl+W | Next tab / close tab |
| Space | Play / pause animation |
| , / . (Shift: first / last) | Previous / next frame |
| L | Loop animation |
| Ctrl+F | Filter the scene tree |
| Ctrl+= / Ctrl+− / Ctrl+0 | UI scale (desktop app) |
| F1 | All shortcuts |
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

## Web version

`.github/workflows/pages.yml` builds the same app with Vite on every push to `main` and deploys `dist/` to GitHub Pages (Settings → Pages → Source: **GitHub Actions**). In the browser there are no Windows-only features: file associations and Explorer previews, the custom window frame, UI scale, and previous/next file in the folder. Recent files list only shows names, since a browser can't reopen a file by path.

## Windows integration

Settings → Files (desktop app, per user, no admin rights):

- choose which formats open in Hyper3DViewer on double click (checklist; "Recommended" takes only the formats people open to look at, the rest stay under "Open with");
- file-type icons per format (`src-tauri/file-icons/`, embedded in the exe);
- 3D previews on file icons in Explorer for glTF/GLB, FBX (binary and ASCII), OBJ, STL, PLY, OFF, 3MF and .blend: a thumbnail provider DLL (`thumbs/`, a small software renderer) embedded in the exe and registered under HKCU.

The NSIS uninstaller runs `hyper3dviewer.exe --unregister` to remove these entries. `cargo run --release --bin thumbtest -- <file> out.png` (in `thumbs/`) renders a preview the way Explorer gets it.

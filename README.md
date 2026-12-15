# Hyper3DViewer

<img src="src-tauri/icons/128x128.png" width="64" height="64" alt="">

Fast 3D model and texture viewer for Windows. Early prototype.

![Hyper3DViewer with the glTF DamagedHelmet sample open](docs/screenshot.png)

## Download

**[Download Hyper3DViewer-win64.zip](https://github.com/ghost345/hyper3dviewer/releases/latest/download/Hyper3DViewer-win64.zip)** (Windows 10/11, 64-bit). Unzip it anywhere and run `hyper3dviewer.exe`; nothing to install. Prefer an installer (Start menu entry, uninstaller)? Use **[Hyper3DViewer-setup-x64.exe](https://github.com/ghost345/hyper3dviewer/releases/latest/download/Hyper3DViewer-setup-x64.exe)**. Earlier versions are on the [Releases](https://github.com/ghost345/hyper3dviewer/releases) page.

**[Open in the browser](https://ghost345.github.io/hyper3dviewer/)**: the same viewer without installing anything (Chrome, Edge, Firefox or Safari with WebGL 2). Files are opened locally and never uploaded. Drop a model together with its textures and .bin/.mtl files, or use Open. The browser version has no file associations or Explorer previews, no previous/next file in the folder, no recent files list, and no UI scale.

Windows may warn that the app is from an unknown publisher, since the exe is not code-signed: click "More info", then "Run anyway". The app uses Microsoft Edge WebView2, which Windows 10/11 already have.

## Features

- **Model formats:** glTF/GLB, FBX, OBJ+MTL, STL, PLY, DAE, 3DS, USD/USDA/USDC/USDZ, 3MF, VRML, VTK/VTP, PCD, XYZ, DRC, 3DM, LWO, AMF, OFF, BVH, G-code, KMZ, MD2, VOX;
  STEP/IGES/BREP (OCCT, WASM); AutoCAD DWG and DXF with 3D content (LibreDWG, WASM, see below); ACIS .sat/.sab; Gaussian splats (.ply/.splat/.spz/.ksplat, Spark); everything else (.x, .ase, .ms3d, .b3d, older .blend…) through Assimp (WASM).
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

## DWG and DXF

DWG (R13 to AutoCAD 2018+ files) and DXF are read with [LibreDWG](https://www.gnu.org/software/libredwg/) compiled to WebAssembly ([@mlightcad/libredwg-web](https://github.com/mlightcad/libredwg-web)); a DXF LibreDWG can't read falls back to Assimp.

- **3D solids, regions and surfaces** (3DSOLID, REGION, SURFACE, BODY) are ACIS B-rep data. There is no open ACIS kernel, so the viewer has its own tessellator (`src/dwg/acis.ts`) for SAT and SAB data: faces on planes, cylinders and cones, spheres, tori and NURBS surfaces (exact ones, and the NURBS approximation ACIS stores with blends such as fillets), trimmed by their edges (lines, arcs/ellipses, NURBS curves). A face on a procedural surface without NURBS data (a swept thread, for example) is drawn as a flat patch over its edges.
- **Meshes:** MESH (the control mesh; smoothing levels are not applied), 3DFACE, polyface and polygon meshes, SOLID/TRACE.
- **Lines:** LINE, ARC, CIRCLE, ELLIPSE, SPLINE, polylines (with bulges), in their object coordinate systems.
- Blocks (INSERT, including arrays) are expanded; each layer is a group in the Scene tree; colors follow BYLAYER/BYBLOCK; layers that are off or frozen and paper space are skipped. Text, dimensions, hatches, images, xrefs and proxy objects (Civil 3D, Plant 3D…) are not shown.
- The drawing's $INSUNITS sets the file units; Z-up is turned to the viewer's Y-up.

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
| X | Clay ghost mode (Fresnel see-through, solid silhouettes) |
| Numpad 1 / 3 / 7 (+Ctrl) | Front / right / top view (opposite side) |
| Numpad 2 / 4 / 6 / 8, 9 | Orbit by 15°, jump to the other side |
| Numpad 5 | Perspective / orthographic |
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

The Windows build (.exe, NSIS and MSI) runs in GitHub Actions on every push to `main`; the artifact `Hyper3DViewer-windows` is on the Actions tab. Publishing a release on GitHub (tag `v*`) builds the app and attaches `Hyper3DViewer-win64.zip` (portable exe), `Hyper3DViewer-setup-x64.exe` (NSIS) and the MSI to it; the download links above always point to the latest release.

HDRIs: Poly Haven (CC0). Third-party libraries: three.js (MIT), three-mesh-bvh (MIT), Spark (MIT), occt-import-js (LGPL-2.1), assimpjs (BSD-3), rhino3dm (MIT), LibreDWG / @mlightcad/libredwg-web (GPL-3.0).

## License

Hyper3DViewer is free software under the [GNU General Public License v3.0](LICENSE) (it includes LibreDWG, which is GPL-3.0).

## Web version

`.github/workflows/pages.yml` builds the same app with Vite on every push to `main` and deploys `dist/` to GitHub Pages (Settings → Pages → Source: **GitHub Actions**). In the browser there are no Windows-only features: file associations and Explorer previews, the custom window frame, UI scale, and previous/next file in the folder. There is no recent files list, since a browser can't reopen a file by path.

## Windows integration

Settings → Files (desktop app, per user, no admin rights):

- choose which formats open in Hyper3DViewer on double click (checklist; "Recommended" takes only the formats people open to look at, the rest stay under "Open with");
- file-type icons per format (`src-tauri/file-icons/`, embedded in the exe);
- 3D previews on file icons in Explorer for glTF/GLB, FBX (binary and ASCII), OBJ, STL, PLY, OFF, 3MF and .blend: a thumbnail provider DLL (`thumbs/`, a small software renderer) embedded in the exe and registered under HKCU.

The NSIS uninstaller runs `hyper3dviewer.exe --unregister` to remove these entries. `cargo run --release --bin thumbtest -- <file> out.png` (in `thumbs/`) renders a preview the way Explorer gets it.

# Hyper3DViewer file icons

Shown by Windows when a file has no thumbnail: the app icon with the extension on a coloured tag, like Hyper Texture Viewer.

| Folder | Tag colour | Formats |
|---|---|---|
| `model/` | blue `#3f63e8` | gltf glb fbx obj usd usda usdc usdz dae 3ds stl ply 3mf off amf 3dm lwo wrl vrml drc kmz vox md2 bvh |
| `cad/` | teal `#1f9a8a` | step stp iges igs brep |
| `points/` | violet `#8a5cf0` | pcd xyz pts vtk vtp splat spz ksplat sog gcode |
| `assimp/` | slate `#5b6070` | x ase ms3d b3d lws ac cob csm dxf hmp irr irrmesh lxo md3 md5mesh mdc mdl nff ogex q3o q3s raw smd ter xgl zgl blend ifc mesh iqm m3d |

Each `.ico` has 16, 20, 24, 32, 40, 48, 64, 128 and 256 px. From 40 px up the tag carries the extension; at 16–32 px it is a coloured corner mark on the hand-drawn small app icon (text would be unreadable). `png256/` has a 256 px PNG of each for docs; `preview.png` shows them in Explorer views, light and dark.

## Registering them (Windows)

`bundle.fileAssociations` in `tauri.conf.json` registers the extensions, but the installer points every type's `DefaultIcon` at the app executable, so all files get the app icon. To get these icons:

1. Ship the folder with the app (`bundle.resources`, e.g. to `file-icons/`).
2. In an NSIS post-install hook, set the default value of `HKCR\<ProgID>\DefaultIcon` (or `HKCU\Software\Classes\<ProgID>\DefaultIcon` for per-user installs) to the full path of the matching `.ico`, e.g. `…\file-icons\model\glb.ico`. Take the ProgID names from the installer script Tauri generates; remove the keys in the uninstall hook.
3. Call `SHChangeNotify(SHCNE_ASSOCCHANGED, …)` (or tell users to run `ie4uinit.exe -show`) so Explorer refreshes its icon cache.

## Which formats to make default

Take over by default only formats people open to look at: glTF/GLB, FBX, OBJ, USD*, DAE, 3DS, STL, PLY, 3MF, splats (splat, spz, ksplat, sog). Register the rest only under “Open with” (`OpenWithProgids`) so the viewer does not steal files that belong to other tools: `.raw` (camera RAW), `.blend` (Blender), `.dxf` / `.3dm` / `.step` / `.stp` / `.iges` / `.igs` (CAD apps), `.ifc` (BIM), `.vtk` / `.vtp` (ParaView), `.gcode` (slicers), and generic names like `.x`, `.xyz`, `.mesh`, `.mdl`, `.ter`, `.off`, `.pts`.

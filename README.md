# Hyper3DViewer

Быстрый просмотрщик 3D-моделей и текстур для Windows (Tauri 2 + Three.js).

## Возможности

- **Форматы:** glTF/GLB, FBX, OBJ+MTL, STL, PLY, DAE, 3DS, USD/USDA/USDC/USDZ, 3MF, VRML, VTK/VTP, PCD, XYZ, DRC, 3DM, LWO, AMF, OFF, BVH, G-code, KMZ, MD2, VOX;
  STEP/IGES/BREP (OCCT, WASM); Gaussian splats (.ply/.splat/.spz/.ksplat, Spark); остальное (.x, .ase, .ms3d, .b3d, .dxf, .blend старые…) через Assimp (WASM).
  Тяжёлые модули грузятся только когда нужны, поэтому окно открывается мгновенно.
- **Текстуры:** на плоскости (панорамирование/зум, фон-шахматка для альфы) и на модели, каналы RGB/R/G/B/A.
  PNG, JPG, WEBP, AVIF, BMP, TGA, TIFF, HDR, EXR, DDS, KTX2.
- **UV:** выбор UV-канала, анимированный переход модель ↔ развёртка (как в ZBrush), сетка UDIM-тайлов.
- **Диагностика UV:** чекер, градиент координат (U→R, V→G), цвет на каждый UDIM с номером тайла, тепловая карта тексельной плотности.
- **UV scale:** px/м для выбранного разрешения, «1 тайл = N м», по объектам, замер под курсором.
- **Окружение:** процедурная студия + 5 HDRI 1K (Poly Haven, CC0), фон, экспозиция, поворот.
- **Анимация:** клипы, таймлайн, скорость.

## Горячие клавиши

| Клавиша | Действие |
|---|---|
| U | Модель ↔ развёртка |
| P | Текстура на плоскости |
| M | Модель |
| 1–7 | Материал / Чекер / Градиент UV / UDIM / Плотность / Своя / Глина |
| W | Сетка на модели |
| G | Сетка пола |
| F | Показать всё |
| H | Скрыть панель |
| Пробел | Пауза анимации |
| ← / → | Предыдущий / следующий файл в папке |
| Ctrl+O | Открыть |

## Разработка

```bash
npm install
npm run dev            # в браузере: http://localhost:1420
npx tauri dev          # десктоп (нужен Rust)
npx tauri build        # установщик в src-tauri/target/release/bundle
```

Сборка Windows (.exe, NSIS и MSI) идёт в GitHub Actions на каждый push в `main`; артефакт `Hyper3DViewer-windows` во вкладке Actions. Тег `v*` публикует релиз.

HDRI: Poly Haven (CC0). Сторонние библиотеки: three.js (MIT), Spark (MIT), occt-import-js (LGPL-2.1), assimpjs (BSD-3), rhino3dm (MIT).

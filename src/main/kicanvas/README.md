# KiCanvas (copied)

The parts of [KiCanvas](https://github.com/theacodes/kicanvas) that read KiCad files and paint them: its S-expression parser and document model (`kicad/`), the board, schematic and drawing-sheet painters (`viewers/`), the renderer interface and shapes (`graphics/`), the KiCad colour theme (`kicanvas/themes/kicad-default.ts`) and the helpers they use (`base/`). DiffStation draws with them through `../kicanvasSvg.ts`, which keeps the shapes and writes SVG, and `../kicad.ts`, which makes one picture per layer.

KiCanvas is (c) 2022 by Alethea Katherine Flowers, under the MIT License: see [LICENSE.md](LICENSE.md), which also lists the works it includes. `kicad/text/newstroke-glyphs.ts` is KiCad's Newstroke font (GPL-2.0-or-later, see its header).

Copied from commit `b031159` (2026-04-29). Only the files the painters need are here, in the same folders, so upstream changes can be compared file by file.

## Changes from upstream

- `kicad/default_drawing_sheet.ts`: the default drawing sheet (`default_drawing_sheet.kicad_wks`) as a module, so it loads the same in Vite and in the browser preview's tsx. `kicad/drawing-sheet.ts` imports it.
- `kicad/drawing-sheet.ts`: `${KICAD_VERSION}` is empty (it read "KiCanvas Alpha").
- `kicanvas/project.ts`: a stand-in for KiCanvas's Project, which loads whole projects; only the type the documents refer to is kept.
- `base/log.ts`: quiet unless asked (only errors), and `globalThis.console` instead of `window.console` (this runs in Electron's main process). `kicad/parser.ts`: its warnings name the unknown element instead of printing the whole expression (megabytes for a board).
- `base/math/matrix3.ts`, `base/math/camera2.ts`, `graphics/renderer.ts`: the DOM-only parts (DOMMatrix, canvas types) left out or made opaque.
- `viewers/board/painter.ts`: imports `common` without the `.ts` extension.
- KiCad 5 boards (`.kicad_pcb` version 20171130): `kicad/board.ts` reads `module` as well as `footprint`, and pad numbers written without quotes (numbers to the tokenizer) as text; `kicad/parser.ts`'s `P.start` takes other words that start the same thing.
- Fields that the parser fills (`Object.assign(this, parse_expr(…))`) carry `!`, for DiffStation's stricter type checking. This changes nothing at run time.

KiCanvas relies on TypeScript's older class-field semantics (`useDefineForClassFields: false`): it fills objects in constructors that newer semantics would undo in subclasses. DiffStation's main process is compiled that way (`tsconfig.node.json`, `electron.vite.config.ts`, and `npm run web`'s `--tsconfig`).

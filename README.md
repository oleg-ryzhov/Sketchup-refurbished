# Sketch Up Refurbished

An unofficial, refurbished version of the original 2009 SketchUp program: a light, fast push/pull 3D drawing program in one HTML file, rebuilt from scratch.

![The program with a brick house](docs/img/screen.webp)

Open `sketch-up-refurbished.html` in Safari, Chrome, Edge or Firefox (WebGL 2 needed). It makes no network requests.

- `sketch-up-refurbished.html`: the program, built from `src/`
- `manual.html`: the illustrated user manual, one file that works offline; written in `docs/manual.src.html`
- `src/kernel.js`: geometry (edges, automatic faces, push/pull, follow me, undo)
- `src/render.js`: WebGL drawing and camera; `src/infer.js`: snapping and picking
- `src/tools.js`: drawing and editing tools, commands; `src/sandbox.js`: terrain tools; `src/photo.js`: matching the camera to a photo
- `src/dynamic.js`: dynamic components and the built-in library
- `src/io.js`: saving, OBJ, STL, Collada and picture export; `src/formats.js`: Collada, 3DS and DXF import, DXF, Google Earth, print and video export
- `src/state.js`: units and materials; `src/ui.js`: menus, windows, mouse and keys
- `src/classic.js`: axes, styles, fog, outliner, instructor, welcome window, templates, toolbars, scene playback, preferences
- `node build.mjs` rebuilds the program and the manual. Comments stay in `src/`; the built page leaves out comment-only lines to stay small.
- `test/run.sh` builds and runs every test (needs Playwright)
- `test/run.sh webkit` runs the browser suite in WebKitGTK, the engine Safari is built on (needs `webkit2gtk-driver`, `xvfb`, `xdotool`)

Models save as `.refurb` (JSON, millimetres). Files saved as `.boxwood`, the earlier name, still open.

An independent, unofficial project with its own code and artwork, not connected to Google or Trimble.

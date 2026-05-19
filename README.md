# Chapter 1: Hydrogen Atom

An interactive, scroll-driven lesson about the hydrogen atom: classical vs quantum models, electron probability, and s/p orbitals. It is built as a single-page static site (no bundler or build step).

## How it works

- **`index.html`** loads styles, CDN libraries, and scripts. It defines the page sections (`#scene_1` … `#scene_10`) with explanatory text.
- **`scroll.js`** drives the experience with [ScrollMagic](https://scrollmagic.io/). As you scroll, each section gets a `fade-in` class and callbacks update a shared “scene” counter so the visuals stay in sync with the narrative.
- **`sketch.js`** is the main [p5.js](https://p5js.org/) sketch. It creates the canvas in `#visualization`, loads orbital sample data from `data/*.json`, and draws electrons, experiments, and related interactions.
- **`hydrogen.js`** defines helpers such as the `Particle` class used in the p5 scenes (electron, proton, nucleus, etc.).
- **`prob.js`** and **`graph.js`** add probability-related visuals and D3-based charts (SVG elements like `#d3-viz` in the HTML).
- **`orbitals-xr.js`** — Three.js WebGL scenes with optional WebXR (VR) in fixed page containers; scroll logic calls `window.XRScenes.show` / `hide`. See [WebXR and 3D orbital scenes](#webxr-and-3d-orbital-scenes).
- **`style.css`** holds layout and animation styles (including scroll-triggered fades).

Libraries are pulled from CDNs (Bootstrap, p5.js, ScrollMagic, D3, Three.js). There is no `package.json`; everything runs in the browser.

## WebXR and 3D orbital scenes

All of this lives in **`orbitals-xr.js`**. The file is a classic (non-module) script so **`scroll.js`** can call **`window.XRScenes`** when ScrollMagic scenes fire.

### What stack is used?

Each 3D block uses the same browser APIs and Three.js pieces:

- **[Three.js](https://threejs.org/)** (r163 from the CDN import map in `index.html`) for `WebGLRenderer`, scenes, lights, meshes, and instancing.
- **`WebGLRenderer`** with **`renderer.xr.enabled = true`** and **`setReferenceSpaceType('local-floor')`** so seated or standing VR uses a floor-relative space.
- **`VRButton`** from `three/addons/webxr/VRButton.js` — a small “Enter VR” control is created **per container** and tied to that container’s renderer.
- **`OrbitControls`** for desktop/tablet: you can orbit and zoom with the mouse until an XR session starts; while presenting, controls update is skipped so XR owns the camera.

If the import map fails, the script can still **`import()`** the same modules from jsDelivr and attach `THREE`, `VRButton`, and `OrbitControls` on `window`.

### How scenes are shown and hidden

- **`XRScenes.show(key)`** (`key` is `'zoomout'`, `'2s'`, or `'2pyz'`) finds the matching DOM node (`#three-container-zoomout`, `#three-container-2s`, `#three-container-2pyz`), waits until the engine is ready, **disposes any previous** 3D scene, **hides the main p5 canvas** in `#visualization`, and builds a new visualizer in that container.
- **`XRScenes.hide()`** disposes the active visualizer and **shows the p5 canvas** again.

So only **one** WebXR-capable Three.js scene runs at a time, and the big p5 sketch is temporarily hidden while a chapter section is using the 3D panel.

**Scroll integration:** in `scroll.js`, entering “Zooming out” (`#scene_6`) calls `XRScenes.show('zoomout')`; the 2s section (`#scene_7`) switches to `'2s'`; scrolling back restores `'zoomout'`. The 2p D3 section (`#scene_8`) calls `hide()` for 2D charts. The 2p<sub>y</sub>/2p<sub>z</sub> section (`#scene_9`) uses `'2pyz'`; the final section hides again.

### Two visualizers: what is the same?

| Topic | Details |
|-------|--------|
| Renderer | WebGL, antialiasing, resize handling (including `ResizeObserver` on the container). |
| XR entry | `VRButton.createButton` with **`local-floor`** required and **`hand-tracking`** optional (when the device supports it). |
| Desktop navigation | Damped `OrbitControls` on the same canvas as VR (inactive during XR presentation). |
| Look | Dark background, similar lighting (ambient + directional), nucleus and electron-style spheres. |
| Loop | `renderer.setAnimationLoop(...)` so the same loop works for both desktop and XR. |

### Two visualizers: how they differ?

The **`zoomout`** key uses **`ZoomOutXRVisualizer`**. The **`2s`** and **`2pyz`** keys use **`OrbitalXRVisualizer`** with different options (particle count, colors, and which quantum sampling function runs).

| Topic | **Zoom out (1s “many experiments”)** | **2s and 2p<sub>y</sub>/z orbital panels** |
|-------|----------------------------------------|---------------------------------------------|
| **Class** | `ZoomOutXRVisualizer` | `OrbitalXRVisualizer` |
| **Purpose** | Interactive “zooming out” narrative: many 1s samples, spherical shells, adjustable probe radius, histogram HUD. | Static cloud of points sampled from **2s** or **2p**-type radial/angular distributions for teaching shape/orientation. |
| **Electron positions** | Large set of 1s radial samples (`p(r) ∝ 4r²e⁻²ʳ`) placed on the sphere; extra geometry for shells and probe. | **InstancedMesh** of many small spheres; positions from `_sample_2s` or `_sample_2p` (accept–reject in Bohr-radius space, then scaled into meters). |
| **Interaction** | Desktop **pointer** selection and XR **controllers** (e.g. adjusting probe shell radius while in VR). | View-only orbit (and VR “look around”); no probe/shell/HUD logic. |
| **Camera rig** | Camera parented under a **dolly** object for consistent XR movement. | Standard camera + controls target near the nucleus. |

In short: **both** paths are WebXR-ready Three.js scenes with the same VR button and reference space; the **zoom-out** scene is a richer, interactive 1s lab, while the **2s** / **2pyz** scenes are focused **instanced** probability clouds for higher orbitals.

### Requirements for VR

You need a browser and device that support **WebXR** (e.g. Quest browser, Chrome with a compatible headset). If WebXR is unavailable, the **Enter VR** button may not appear or do nothing; **OrbitControls** still let you explore in 2D.

## Prerequisites

- A modern browser with JavaScript enabled.
- A **local HTTP server** is recommended. This page uses ES modules and an import map for Three.js; opening `index.html` directly as a `file://` URL can fail or behave inconsistently across browsers.

## How to run the project

From this directory (`ch1`), start any static file server. For example:

**Python 3**

```bash
python -m http.server 8080
```

Then open `http://localhost:8080/` (or `http://localhost:8080/index.html`).

**Node (npx)**

```bash
npx --yes serve -l 8080 .
```

Then open the URL printed in the terminal (often `http://localhost:8080`).

**VS Code / Cursor**

Use the “Live Preview” or “Live Server” extension and open `index.html` from the served root so paths like `./data/electrons_1s.json` resolve correctly.

## Project layout

| Path | Role |
|------|------|
| `index.html` | Page structure and script tags |
| `style.css` | Styling |
| `scroll.js` | Scroll-driven scene logic |
| `sketch.js` | Main p5 canvas and JSON-driven positions |
| `hydrogen.js` | Particle / atom helpers for p5 |
| `prob.js`, `graph.js` | Probability and D3 charts |
| `orbitals-xr.js` | Three.js orbital scenes |
| `data/*.json` | Precomputed electron position samples for orbitals |

## Note on navigation

The “← All chapters” control links to `../index.html`. That path assumes this folder sits next to a parent chapter index. If you run only this chapter, that link may 404 until a parent `index.html` exists at the repo root.

## Privacy

The page includes Google Analytics (`gtag.js`). Remove or replace that block in `index.html` if you do not want analytics on your deployment.

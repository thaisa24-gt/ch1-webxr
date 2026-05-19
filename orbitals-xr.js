// Inline WebXR scenes for Hydrogen chapter sections (Zooming out / 2s / 2p y/z)
// This file is intentionally "classic script" (not a module) so ScrollMagic callbacks
// can call window.XRScenes.* directly.

(function () {
  const getTHREE = () => window.THREE;
  const getOrbitControls = () => window.OrbitControls;
  const getVRButton = () => window.VRButton;

  const ENGINE_VERSION = "0.163.0";
  let _engineImportPromise = null;

  function ensureEngineLoaded() {
    // If globals already exist, nothing to do.
    if (getTHREE() && getOrbitControls() && getVRButton()) return Promise.resolve();
    if (_engineImportPromise) return _engineImportPromise;

    // Dynamically import from CDN as a fallback (works even if the module script/importmap failed).
    const threeUrl = `https://cdn.jsdelivr.net/npm/three@${ENGINE_VERSION}/build/three.module.js`;
    const vrButtonUrl = `https://cdn.jsdelivr.net/npm/three@${ENGINE_VERSION}/examples/jsm/webxr/VRButton.js`;
    const orbitControlsUrl = `https://cdn.jsdelivr.net/npm/three@${ENGINE_VERSION}/examples/jsm/controls/OrbitControls.js`;

    _engineImportPromise = Promise.all([
      import("three"),
      import("three/addons/webxr/VRButton.js"),
      import("three/addons/controls/OrbitControls.js"),
    ]).then(([threeMod, vrMod, orbitMod]) => {
      window.THREE = window.THREE || threeMod;
      window.VRButton = window.VRButton || vrMod.VRButton;
      window.OrbitControls = window.OrbitControls || orbitMod.OrbitControls;
    });

    return _engineImportPromise;
  }

  function waitForEngine({ timeoutMs = 10000, intervalMs = 50 } = {}) {
    const start = Date.now();
    return new Promise((resolve, reject) => {
      // Kick off fallback import immediately (no-op if already loaded).
      ensureEngineLoaded().catch(() => {});

      const tick = () => {
        const THREE = getTHREE();
        const OrbitControls = getOrbitControls();
        const VRButton = getVRButton();
        if (THREE && OrbitControls && VRButton) return resolve({ THREE, OrbitControls, VRButton });
        if (Date.now() - start > timeoutMs) return reject(new Error("Timed out waiting for engine"));
        setTimeout(tick, intervalMs);
      };
      tick();
    });
  }

  function clearElement(el) {
    while (el && el.firstChild) el.removeChild(el.firstChild);
  }

  function clamp01(x) {
    return Math.max(0, Math.min(1, x));
  }

  function makeResizeObserver(container, onResize) {
    if (!container) return null;
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => onResize());
      ro.observe(container);
      return ro;
    }
    const onWin = () => onResize();
    window.addEventListener("resize", onWin);
    return { disconnect: () => window.removeEventListener("resize", onWin) };
  }

  // Zooming-out scene: interactive 1s sampling + selection shell + probe shell + HUD.
  class ZoomOutXRVisualizer {
    constructor(container) {
      this.container = container;

      // Quantum parameters (in a0)
      this.N = 1000;
      this.dr = 0.05;
      this.rMax = 5.0;
      this.probeDr = this.dr;

      // Scaling / sizes (meters)
      this.a0ToMeters = 2.0;
      this.electronRadius = 0.03;
      this.nucleusRadius = 0.03;

      // Three.js
      this.scene = null;
      this.camera = null;
      this.renderer = null;
      this.controls = null;
      this.dolly = null;
      this.resizeObserver = null;
      this.vrButtonEl = null;

      // Data
      this.electronR = new Float32Array(this.N);
      this.electronPos = new Array(this.N);

      // Meshes
      this.electronsMesh = null;
      this.probeElectronsMesh = null;
      this.shellElectronsMesh = null;
      this.nucleus = null;
      this.selectedMarker = null;
      this.shellGroup = null;
      this.probeShellGroup = null;
      this.hudPlane = null;

      // Interaction
      this.selectedIndex = -1;
      this.probeR_a0 = 1.0;
      this.isResizing = false;
      this.activeResizeController = null;
      this.holdTimer = null;
      this.pointerIsDown = false;
      this.downX = 0;
      this.downY = 0;
      this.holdArmed = false;
      this.DRAG_CANCEL_PX = 6;

      this._disposed = false;

      // Reusable math objects
      this._m4 = null;
      this._raycaster = null;
      this._mouse = null;
      this._tmpMat = null;
      this._tmpV3 = null;

      // HUD histogram
      this._bins = 70;
      this._hist = new Array(this._bins).fill(0);
      this._histMax = 1;

      // Bound handlers so dispose can remove them.
      this._onPointerDown = (e) => this._handlePointerDown(e);
      this._onPointerMove = (e) => this._handlePointerMove(e);
      this._onPointerUp = (e) => this._handlePointerUp(e);
    }

    initialize() {
      const THREE = getTHREE();
      const OrbitControls = getOrbitControls();
      const VRButton = getVRButton();

      if (!THREE || !OrbitControls || !VRButton) {
        this.container.textContent = "Loading 3D engine…";
        return;
      }

      clearElement(this.container);

      // Scene
      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x0b0b0b);

      // Camera
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera = new THREE.PerspectiveCamera(65, w / h, 0.01, 50);
      this.camera.position.set(0, 2, 0);

      // Renderer
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      this.renderer.setSize(w, h);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.xr.enabled = true;
      this.renderer.xr.setReferenceSpaceType("local-floor");
      this.container.appendChild(this.renderer.domElement);

      // XR button
      this.vrButtonEl = VRButton.createButton(this.renderer, {
        requiredFeatures: ["local-floor"],
        optionalFeatures: ["hand-tracking"],
      });
      this.vrButtonEl.style.marginTop = "10px";
      this.container.appendChild(this.vrButtonEl);

      // Controls
      this.controls = new OrbitControls(this.camera, this.renderer.domElement);
      this.controls.target.set(0, 0.1, 0);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.update();

      // Dolly
      this.dolly = new THREE.Object3D();
      this.dolly.position.set(0, 0, 0);
      this.scene.add(this.dolly);
      this.dolly.add(this.camera);

      // Lights
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
      const dir = new THREE.DirectionalLight(0xffffff, 0.85);
      dir.position.set(0.4, 1.0, 0.2);
      this.scene.add(dir);

      // Helpers
      this._m4 = new THREE.Matrix4();
      this._raycaster = new THREE.Raycaster();
      this._raycaster.params.Line.threshold = 0.02;
      this._mouse = new THREE.Vector2();
      this._tmpMat = new THREE.Matrix4();
      this._tmpV3 = new THREE.Vector3();

      // Build content
      this._setupElectrons();
      this._setupNucleus();
      this._setupShellVisualization();
      this._setupProbeShell();
      this._setupHUD();
      this._setupXRControllers();

      // DOM interaction for desktop
      this.renderer.domElement.addEventListener("pointerdown", this._onPointerDown);
      window.addEventListener("pointermove", this._onPointerMove);
      window.addEventListener("pointerup", this._onPointerUp);

      // Resize
      this.resizeObserver = makeResizeObserver(this.container, () => this._resize());

      // Render loop
      this.renderer.setAnimationLoop((t, frame) => {
        if (this._disposed) return;
        if (this.controls && !this.renderer.xr.isPresenting) this.controls.update();
        this._updateHudTransform();

        // If resizing in XR, update from active controller ray.
        if (this.isResizing && this.activeResizeController) {
          this.activeResizeController.updateMatrixWorld(true);
          this._tmpMat.identity().extractRotation(this.activeResizeController.matrixWorld);
          const origin = new THREE.Vector3().setFromMatrixPosition(this.activeResizeController.matrixWorld);
          const dir2 = new THREE.Vector3(0, 0, -1).applyMatrix4(this._tmpMat).normalize();
          this._setProbeRadiusA0(this._radiusFromRayAtNucleusDepth(origin, dir2));
        }

        this.renderer.render(this.scene, this.camera);
      });
    }

    _resize() {
      if (this._disposed || !this.renderer || !this.camera) return;
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    }

    // --- Sampling: f(r) ∝ 4 r^2 e^{-2r}
    _f1s(r) {
      return 4 * r * r * Math.exp(-2 * r);
    }

    _sampleR_1s() {
      const fMax = 4 / (Math.E * Math.E); // max at r=1
      for (;;) {
        const r = Math.random() * this.rMax;
        const y = Math.random() * fMax;
        if (y < this._f1s(r)) return r;
      }
    }

    _randomDirection() {
      const u = Math.random();
      const v = Math.random();
      const theta = Math.acos(1 - 2 * u);
      const phi = 2 * Math.PI * v;
      const THREE = getTHREE();
      return new THREE.Vector3(
        Math.sin(theta) * Math.cos(phi),
        Math.sin(theta) * Math.sin(phi),
        Math.cos(theta)
      );
    }

    _setupElectrons() {
      const THREE = getTHREE();

      const electronGeo = new THREE.SphereGeometry(this.electronRadius, 16, 12);
      const electronMat = new THREE.MeshStandardMaterial({
        color: 0xeadfad,
        transparent: true,
        opacity: 0.22,
        roughness: 0.65,
        metalness: 0.0,
        depthWrite: false,
      });

      this.electronsMesh = new THREE.InstancedMesh(electronGeo, electronMat, this.N);
      this.electronsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(this.electronsMesh);

      // base instance colors (and selection highlight)
      const instanceColors = new Float32Array(this.N * 3);
      this.electronsMesh.instanceColor = new THREE.InstancedBufferAttribute(instanceColors, 3);

      for (let i = 0; i < this.N; i++) {
        const r = this._sampleR_1s();
        const dir = this._randomDirection().multiplyScalar(r * this.a0ToMeters);
        this.electronR[i] = r;
        this.electronPos[i] = dir.clone();

        this._m4.makeTranslation(dir.x, dir.y, dir.z);
        this.electronsMesh.setMatrixAt(i, this._m4);

        instanceColors[i * 3 + 0] = 0.92;
        instanceColors[i * 3 + 1] = 0.88;
        instanceColors[i * 3 + 2] = 0.70;
      }
      this.electronsMesh.instanceColor.needsUpdate = true;

      // Probe overlay instances: [R, R+probeDr)
      const probeElectronMat = new THREE.MeshStandardMaterial({
        color: 0xfff1bf,
        transparent: true,
        opacity: 0.85,
        roughness: 0.55,
        metalness: 0.0,
        depthWrite: false,
      });
      this.probeElectronsMesh = new THREE.InstancedMesh(electronGeo, probeElectronMat, this.N);
      this.probeElectronsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.probeElectronsMesh.visible = false;
      const probeInstanceColors = new Float32Array(this.N * 3);
      this.probeElectronsMesh.instanceColor = new THREE.InstancedBufferAttribute(probeInstanceColors, 3);
      this.scene.add(this.probeElectronsMesh);

      // Shell overlay instances: [r0, r0+dr)
      const shellElectronMat = new THREE.MeshStandardMaterial({
        color: 0xfff1bf,
        transparent: true,
        opacity: 0.85,
        roughness: 0.55,
        metalness: 0.0,
        depthWrite: false,
      });
      this.shellElectronsMesh = new THREE.InstancedMesh(electronGeo, shellElectronMat, this.N);
      this.shellElectronsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.shellElectronsMesh.visible = false;
      const shellInstanceColors = new Float32Array(this.N * 3);
      this.shellElectronsMesh.instanceColor = new THREE.InstancedBufferAttribute(shellInstanceColors, 3);
      this.scene.add(this.shellElectronsMesh);

      // Histogram bins (once)
      for (let i = 0; i < this._bins; i++) this._hist[i] = 0;
      for (let i = 0; i < this.N; i++) {
        const b = Math.min(this._bins - 1, Math.floor((this.electronR[i] / this.rMax) * this._bins));
        this._hist[b]++;
      }
      this._histMax = Math.max(1, ...this._hist);
    }

    _setupNucleus() {
      const THREE = getTHREE();
      this.nucleus = new THREE.Mesh(
        new THREE.SphereGeometry(this.nucleusRadius, 24, 18),
        new THREE.MeshStandardMaterial({
          color: 0x4cff9a,
          transparent: true,
          opacity: 0.85,
          roughness: 0.4,
          metalness: 0.0,
        })
      );
      this.scene.add(this.nucleus);

      this.selectedMarker = new THREE.Mesh(
        new THREE.SphereGeometry(this.electronRadius * 1.4, 18, 14),
        new THREE.MeshStandardMaterial({
          color: 0xfff0aa,
          transparent: true,
          opacity: 0.9,
          roughness: 0.5,
          metalness: 0.0,
        })
      );
      this.selectedMarker.visible = false;
      this.scene.add(this.selectedMarker);
    }

    _setupProbeShell() {
      const THREE = getTHREE();
      this.probeShellGroup = new THREE.Group();
      this.scene.add(this.probeShellGroup);

      const fillMat = new THREE.MeshBasicMaterial({
        color: 0x989898,
        transparent: true,
        opacity: 0.08,
        depthWrite: false,
      });
      const wireOuter = new THREE.MeshBasicMaterial({
        color: 0x989898,
        wireframe: true,
        transparent: true,
        opacity: 0.08,
        depthWrite: false,
      });
      const wireInner = new THREE.MeshBasicMaterial({
        color: 0x989898,
        wireframe: true,
        transparent: true,
        opacity: 0.08,
        depthWrite: false,
      });

      this._probeShellFill = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), fillMat);
      this._probeShellOuter = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), wireOuter);
      this._probeShellInner = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), wireInner);
      this.probeShellGroup.add(this._probeShellFill, this._probeShellOuter, this._probeShellInner);
      this.probeShellGroup.visible = false;

      this._setProbeRadiusA0(this.probeR_a0);
    }

    _setupShellVisualization() {
      const THREE = getTHREE();
      this.shellGroup = new THREE.Group();
      this.scene.add(this.shellGroup);

      const fillMat = new THREE.MeshBasicMaterial({
        color: 0xfff3c8,
        transparent: true,
        opacity: 0.1,
        depthWrite: false,
      });
      const wireOuter = new THREE.MeshBasicMaterial({
        color: 0xfff3c8,
        wireframe: true,
        transparent: true,
        opacity: 0.1,
      });
      const wireInner = new THREE.MeshBasicMaterial({
        color: 0xfff3c8,
        wireframe: true,
        transparent: true,
        opacity: 0.1,
      });

      this._shellFill = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), fillMat);
      this._shellOuter = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), wireOuter);
      this._shellInner = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), wireInner);
      this.shellGroup.add(this._shellFill, this._shellOuter, this._shellInner);
      this.shellGroup.visible = false;
    }

    _setupHUD() {
      const THREE = getTHREE();
      this._hudCanvas = document.createElement("canvas");
      this._hudCanvas.width = 512;
      this._hudCanvas.height = 320;
      this._hudCtx = this._hudCanvas.getContext("2d");

      this._hudTex = new THREE.CanvasTexture(this._hudCanvas);
      this._hudTex.colorSpace = THREE.SRGBColorSpace;

      const hudMat = new THREE.MeshBasicMaterial({
        map: this._hudTex,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      });
      this.hudPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.34), hudMat);
      this.hudPlane.renderOrder = 10;
      this.scene.add(this.hudPlane);

      this._updateHUD(null);
    }

    _updateHudTransform() {
      if (!this.hudPlane) return;
      const THREE = getTHREE();
      const cam = this.renderer.xr.isPresenting ? this.renderer.xr.getCamera(this.camera) : this.camera;

      cam.updateMatrixWorld(true);
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      cam.getWorldPosition(pos);
      cam.getWorldQuaternion(quat);

      const offset = new THREE.Vector3(-0.35, -0.2, -1.05).applyQuaternion(quat);
      this.hudPlane.position.copy(pos).add(offset);
      this.hudPlane.quaternion.copy(quat);
    }

    _drawHistogram(highlight) {
      const ctx = this._hudCtx;
      const bins = this._bins;
      const hist = this._hist;
      const smooth = new Array(bins).fill(0);
      const K = 2;
      for (let i = 0; i < bins; i++) {
        let sum = 0,
          n = 0;
        for (let j = -K; j <= K; j++) {
          const ii = i + j;
          if (ii >= 0 && ii < bins) {
            sum += hist[ii];
            n++;
          }
        }
        smooth[i] = sum / n;
      }
      const smoothMax = Math.max(1, ...smooth);

      const x0 = 22,
        y0 = 286,
        w = 468,
        h = 160;

      // axes
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0 - h);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x0 + w, y0);
      ctx.stroke();

      // highlight band (probe or shell)
      if (highlight) {
        const t0 = clamp01(highlight.r0 / this.rMax);
        const t1 = clamp01(highlight.r1 / this.rMax);
        const sx0 = x0 + t0 * w;
        const sx1 = x0 + t1 * w;
        ctx.fillStyle = "rgba(255, 247, 174, 0.18)";
        ctx.fillRect(sx0, y0 - h, Math.max(2, sx1 - sx0), h);
        ctx.strokeStyle = "rgba(255, 247, 174, 0.75)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx0, y0 - h);
        ctx.lineTo(sx0, y0);
        ctx.moveTo(sx1, y0 - h);
        ctx.lineTo(sx1, y0);
        ctx.stroke();
      }

      // bars
      const barW = w / bins;
      const barXInset = barW * 0.5;
      ctx.strokeStyle = "rgba(245,230,170,0.85)";
      ctx.lineWidth = Math.max(1, barW * 0.35);
      for (let i = 0; i < bins; i++) {
        const x = x0 + i * barW + barXInset;
        const barH = (smooth[i] / smoothMax) * h;
        ctx.beginPath();
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y0 - barH);
        ctx.stroke();
      }

      // Bohr radius marker (~1 a0)
      const bohrX = x0 + (1.0 / this.rMax) * w;
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bohrX, y0 - h);
      ctx.lineTo(bohrX, y0);
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.82)";
      ctx.font = "12px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText("Bohr radius (~1 a0)", bohrX + 8, y0 - h + 16);
    }

    _updateHUD(sel) {
      const ctx = this._hudCtx;
      ctx.clearRect(0, 0, this._hudCanvas.width, this._hudCanvas.height);
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.fillRect(0, 0, this._hudCanvas.width, this._hudCanvas.height);

      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.font = "22px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText("Probability vs Distance", 20, 42);
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.font = "14px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText("Hydrogen 1s: f(r) ∝ 4 r² e^{-2r}", 20, 68);

      const highlight = sel?.probe
        ? { r0: sel.probe.R, r1: sel.probe.R + sel.probe.dR }
        : sel?.r0 != null
          ? { r0: sel.r0, r1: sel.r0 + (sel.dr ?? this.dr) }
          : null;

      this._drawHistogram(highlight);

      ctx.fillStyle = "rgba(255,255,255,0.92)";
      ctx.font = "14px ui-monospace, Menlo, Consolas, monospace";
      if (sel?.probe) {
        const r0 = sel.probe.R;
        const r1 = sel.probe.R + sel.probe.dR;
        ctx.fillText(
          `Probe shell: r ∈ [${r0.toFixed(3)}, ${r1.toFixed(3)}) a0 | Count: ${sel.probe.countBand}/${sel.probe.N}`,
          20,
          148
        );
      } else {
        ctx.fillText("Click an electron (or hold-drag) to set the probe shell.", 20, 148);
      }

      if (sel?.r0 != null) {
        ctx.fillText(
          `Selected shell: [${sel.r0.toFixed(3)}, ${(sel.r0 + sel.dr).toFixed(3)}) a0 | Count: ${sel.count}/${sel.N}`,
          20,
          176
        );
      }

      this._hudTex.needsUpdate = true;
    }

    _updateProbeOverlay(rInnerA0) {
      if (rInnerA0 == null) {
        this.probeElectronsMesh.visible = false;
        this.probeElectronsMesh.count = 0;
        return;
      }
      const rMin = rInnerA0;
      const rMaxShell = rInnerA0 + this.probeDr;

      const colors = this.probeElectronsMesh.instanceColor.array;
      let k = 0;
      for (let i = 0; i < this.N; i++) {
        const rr = this.electronR[i];
        if (rr >= rMin && rr < rMaxShell) {
          const p = this.electronPos[i];
          this._m4.makeTranslation(p.x, p.y, p.z);
          this.probeElectronsMesh.setMatrixAt(k, this._m4);
          colors[k * 3 + 0] = 1.0;
          colors[k * 3 + 1] = 0.95;
          colors[k * 3 + 2] = 0.75;
          k++;
        }
      }
      this.probeElectronsMesh.count = k;
      this.probeElectronsMesh.instanceMatrix.needsUpdate = true;
      this.probeElectronsMesh.instanceColor.needsUpdate = true;
      this.probeElectronsMesh.visible = k > 0;
    }

    _updateShellOverlay(r0A0) {
      if (r0A0 == null) {
        this.shellElectronsMesh.visible = false;
        this.shellElectronsMesh.count = 0;
        return;
      }
      const rMin = r0A0;
      const rMaxShell = r0A0 + this.dr;

      const colors = this.shellElectronsMesh.instanceColor.array;
      let k = 0;
      for (let i = 0; i < this.N; i++) {
        const rr = this.electronR[i];
        if (rr >= rMin && rr < rMaxShell) {
          const p = this.electronPos[i];
          this._m4.makeTranslation(p.x, p.y, p.z);
          this.shellElectronsMesh.setMatrixAt(k, this._m4);
          colors[k * 3 + 0] = 1.0;
          colors[k * 3 + 1] = 0.95;
          colors[k * 3 + 2] = 0.75;
          k++;
        }
      }
      this.shellElectronsMesh.count = k;
      this.shellElectronsMesh.instanceMatrix.needsUpdate = true;
      this.shellElectronsMesh.instanceColor.needsUpdate = true;
      this.shellElectronsMesh.visible = k > 0;
    }

    _setProbeRadiusA0(rA0) {
      const THREE = getTHREE();
      this.probeR_a0 = THREE.MathUtils.clamp(rA0, 0.02, this.rMax);

      const rInnerMeters = this.probeR_a0 * this.a0ToMeters;
      const rOuterMeters = (this.probeR_a0 + this.probeDr) * this.a0ToMeters;

      this._probeShellFill.scale.setScalar(rOuterMeters);
      this._probeShellOuter.scale.setScalar(rOuterMeters);
      this._probeShellInner.scale.setScalar(Math.max(rInnerMeters, 0.0001));
      this.probeShellGroup.visible = true;

      this._updateProbeOverlay(this.probeR_a0);

      let countBand = 0;
      let inside = 0;
      for (let i = 0; i < this.N; i++) {
        const rr = this.electronR[i];
        if (rr >= this.probeR_a0 && rr < this.probeR_a0 + this.probeDr) countBand++;
        if (rr <= this.probeR_a0) inside++;
      }

      this._updateHUD({
        ...(this.selectedIndex >= 0
          ? { r0: this.electronR[this.selectedIndex], dr: this.dr, count: this._countShell(this.electronR[this.selectedIndex]), N: this.N }
          : {}),
        probe: { R: this.probeR_a0, dR: this.probeDr, countBand, inside, N: this.N },
      });
    }

    _countShell(r0) {
      let count = 0;
      for (let i = 0; i < this.N; i++) {
        const rr = this.electronR[i];
        if (rr >= r0 && rr < r0 + this.dr) count++;
      }
      return count;
    }

    _setSelected(index) {
      const colors = this.electronsMesh.instanceColor.array;

      // reset previous
      if (this.selectedIndex >= 0) {
        colors[this.selectedIndex * 3 + 0] = 0.92;
        colors[this.selectedIndex * 3 + 1] = 0.88;
        colors[this.selectedIndex * 3 + 2] = 0.70;
      }

      this.selectedIndex = index;
      if (this.selectedIndex < 0) {
        this.shellGroup.visible = false;
        this.selectedMarker.visible = false;
        this.electronsMesh.instanceColor.needsUpdate = true;
        this._updateShellOverlay(null);
        this._updateHUD(null);
        return;
      }

      // highlight selection
      colors[this.selectedIndex * 3 + 0] = 1.0;
      colors[this.selectedIndex * 3 + 1] = 0.95;
      colors[this.selectedIndex * 3 + 2] = 0.72;
      this.electronsMesh.instanceColor.needsUpdate = true;

      // marker
      this.selectedMarker.position.copy(this.electronPos[this.selectedIndex]);
      this.selectedMarker.visible = true;

      const r0 = this.electronR[this.selectedIndex];
      this._updateShellOverlay(r0);

      const rInner = r0 * this.a0ToMeters;
      const rOuter = (r0 + this.dr) * this.a0ToMeters;
      this._shellFill.scale.setScalar(rOuter);
      this._shellOuter.scale.setScalar(rOuter);
      this._shellInner.scale.setScalar(Math.max(rInner, 0.0001));
      this.shellGroup.visible = true;

      const count = this._countShell(r0);
      this._updateHUD({
        r0,
        dr: this.dr,
        count,
        N: this.N,
        probe: {
          R: this.probeR_a0,
          dR: this.probeDr,
          countBand: this.probeElectronsMesh.count || 0,
          inside: 0,
          N: this.N,
        },
      });
    }

    _getRayFromMouseEvent(e) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this._mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this._mouse.y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      this._raycaster.setFromCamera(this._mouse, this.camera);
      return { origin: this._raycaster.ray.origin.clone(), dir: this._raycaster.ray.direction.clone() };
    }

    _radiusFromRayAtNucleusDepth(origin, dir) {
      const THREE = getTHREE();
      const o = origin.clone();
      const d = dir.clone().normalize();

      const cam = this.renderer.xr.isPresenting ? this.renderer.xr.getCamera(this.camera) : this.camera;
      cam.updateMatrixWorld(true);
      const quat = new THREE.Quaternion();
      cam.getWorldQuaternion(quat);

      const n = new THREE.Vector3(0, 0, -1).applyQuaternion(quat).normalize();
      const nucleusPos = this.nucleus.getWorldPosition(new THREE.Vector3());

      const denom = n.dot(d);
      if (Math.abs(denom) < 1e-5) return this.probeR_a0;

      const t = n.dot(nucleusPos.clone().sub(o)) / denom;
      if (t <= 0) return this.probeR_a0;

      const hit = o.addScaledVector(d, t);
      const distMeters = hit.distanceTo(nucleusPos);
      return distMeters / this.a0ToMeters;
    }

    _beginResizeFromRay(origin, dir) {
      this.isResizing = true;
      this._setProbeRadiusA0(this._radiusFromRayAtNucleusDepth(origin, dir));
    }

    _endResize() {
      this.isResizing = false;
      this.activeResizeController = null;
      if (this.holdTimer) {
        clearTimeout(this.holdTimer);
        this.holdTimer = null;
      }
    }

    _handlePointerDown(e) {
      this.pointerIsDown = true;
      this.downX = e.clientX;
      this.downY = e.clientY;
      this.holdArmed = false;

      const { origin, dir } = this._getRayFromMouseEvent(e);
      const hits = this._raycaster.intersectObject(this.electronsMesh, false);

      // click electron => set probe radius immediately
      if (hits.length) {
        const instanceId = hits[0].instanceId;
        this._setProbeRadiusA0(this.electronR[instanceId]);
        this._setSelected(instanceId);
        return;
      }

      // empty => arm hold-to-resize (allow orbit drag cancel)
      this.holdArmed = true;
      this.holdTimer = setTimeout(() => {
        this._beginResizeFromRay(origin, dir);
        this.controls.enabled = false;
      }, 220);
    }

    _handlePointerMove(e) {
      if (!this.pointerIsDown) return;

      if (!this.isResizing && this.holdArmed && this.holdTimer) {
        const dx = e.clientX - this.downX;
        const dy = e.clientY - this.downY;
        if (Math.hypot(dx, dy) > this.DRAG_CANCEL_PX) {
          clearTimeout(this.holdTimer);
          this.holdTimer = null;
          this.holdArmed = false;
          return;
        }
      }

      if (this.isResizing) {
        const { origin, dir } = this._getRayFromMouseEvent(e);
        this._setProbeRadiusA0(this._radiusFromRayAtNucleusDepth(origin, dir));
      }
    }

    _handlePointerUp() {
      this.pointerIsDown = false;
      if (this.isResizing) {
        this._endResize();
        this.controls.enabled = true;
        return;
      }
      if (this.holdTimer) {
        clearTimeout(this.holdTimer);
        this.holdTimer = null;
      }
      this.holdArmed = false;
    }

    _setupXRControllers() {
      // Keep it minimal: use up to 2 controllers. (Hand-tracking pinch will also map to selectstart.)
      const makeController = (index) => {
        const THREE = getTHREE();
        const controller = this.renderer.xr.getController(index);
        const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
        const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 }));
        line.scale.z = 2.5;
        controller.add(line);

        controller.addEventListener("selectstart", () => {
          // Ray from controller
          this.dolly.updateMatrixWorld(true);
          controller.updateMatrixWorld(true);

          this._tmpMat.identity().extractRotation(controller.matrixWorld);
          this._raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
          this._raycaster.ray.direction.set(0, 0, -1).applyMatrix4(this._tmpMat).normalize();

          const hits = this._raycaster.intersectObject(this.electronsMesh, false);
          if (hits.length) {
            const id = hits[0].instanceId;
            this._setProbeRadiusA0(this.electronR[id]);
            this._setSelected(id);
            return;
          }

          // hold-to-resize
          this.holdTimer = setTimeout(() => {
            this.activeResizeController = controller;
            this._beginResizeFromRay(this._raycaster.ray.origin, this._raycaster.ray.direction);
          }, 220);
        });

        controller.addEventListener("selectend", () => {
          if (this.isResizing) this._endResize();
          if (this.holdTimer) {
            clearTimeout(this.holdTimer);
            this.holdTimer = null;
          }
        });

        this.dolly.add(controller);
        return controller;
      };

      this._controllers = [makeController(0), makeController(1)];
    }

    dispose() {
      this._disposed = true;

      if (this.resizeObserver) this.resizeObserver.disconnect();
      this.resizeObserver = null;

      try {
        this.renderer?.setAnimationLoop(null);
      } catch {}

      // Remove events
      if (this.renderer?.domElement) this.renderer.domElement.removeEventListener("pointerdown", this._onPointerDown);
      window.removeEventListener("pointermove", this._onPointerMove);
      window.removeEventListener("pointerup", this._onPointerUp);

      // Dispose GPU resources
      const disposeObj = (obj) => {
        if (!obj) return;
        if (obj.geometry) obj.geometry.dispose?.();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose?.());
          else obj.material.dispose?.();
        }
      };
      disposeObj(this.electronsMesh);
      disposeObj(this.probeElectronsMesh);
      disposeObj(this.shellElectronsMesh);
      disposeObj(this.nucleus);
      disposeObj(this.selectedMarker);
      disposeObj(this._shellFill);
      disposeObj(this._shellOuter);
      disposeObj(this._shellInner);
      disposeObj(this._probeShellFill);
      disposeObj(this._probeShellOuter);
      disposeObj(this._probeShellInner);

      this.controls?.dispose?.();
      this.renderer?.dispose?.();

      clearElement(this.container);
    }
  }

  class OrbitalXRVisualizer {
    constructor(container, opts) {
      this.container = container;
      this.opts = opts;

      this.scene = null;
      this.camera = null;
      this.renderer = null;
      this.controls = null;
      this.animId = null;
      this.resizeObserver = null;
      this.vrButtonEl = null;

      this.electronsMesh = null;
      this.nucleusMesh = null;
      this._disposed = false;
    }

    initialize() {
      const THREE = getTHREE();
      const OrbitControls = getOrbitControls();
      const VRButton = getVRButton();

      if (!THREE || !OrbitControls || !VRButton) {
        // If three.js globals aren't ready yet, fail fast with a helpful message.
        this.container.textContent = "Loading 3D engine…";
        return;
      }

      clearElement(this.container);

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x0b0b0b);

      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera = new THREE.PerspectiveCamera(65, w / h, 0.01, 80);
      this.camera.position.set(0, 1.6, 2.6);

      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      this.renderer.setSize(w, h);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.xr.enabled = true;
      this.renderer.xr.setReferenceSpaceType("local-floor");

      this.container.appendChild(this.renderer.domElement);

      // XR button (per-container)
      this.vrButtonEl = VRButton.createButton(this.renderer, {
        requiredFeatures: ["local-floor"],
        optionalFeatures: ["hand-tracking"],
      });
      this.vrButtonEl.style.marginTop = "10px";
      this.container.appendChild(this.vrButtonEl);

      // Controls (desktop)
      this.controls = new OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.target.set(0, 0.25, 0);
      this.controls.update();

      // Lighting
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
      const dir = new THREE.DirectionalLight(0xffffff, 0.9);
      dir.position.set(0.6, 1.4, 0.3);
      this.scene.add(dir);

      this._setupNucleus();
      this._setupElectrons();

      this.resizeObserver = makeResizeObserver(this.container, () => this._resize());
      this._startLoop();
    }

    _resize() {
      if (this._disposed || !this.renderer || !this.camera) return;
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    }

    _startLoop() {
      if (this._disposed || !this.renderer) return;
      const loop = () => {
        if (this._disposed) return;
        if (this.controls && !this.renderer.xr.isPresenting) this.controls.update();
        this.renderer.render(this.scene, this.camera);
      };
      this.renderer.setAnimationLoop(loop);
    }

    _setupNucleus() {
      const THREE = getTHREE();
      const nucleusRadius = this.opts?.nucleusRadius ?? 0.06;
      const mat = new THREE.MeshStandardMaterial({
        color: 0x4cff9a,
        transparent: true,
        opacity: 0.85,
        roughness: 0.4,
        metalness: 0.0,
      });
      this.nucleusMesh = new THREE.Mesh(new THREE.SphereGeometry(nucleusRadius, 24, 18), mat);
      this.nucleusMesh.position.set(0, 0.2, 0);
      this.scene.add(this.nucleusMesh);
    }

    _setupElectrons() {
      const THREE = getTHREE();

      const N = this.opts?.N ?? 1400;
      const scale = this.opts?.a0ToMeters ?? 0.35;
      const electronRadius = this.opts?.electronRadius ?? 0.018;

      const positions = this._generateElectronPositions(N).map((v) =>
        new THREE.Vector3(v.x * scale, v.y * scale + 0.2, v.z * scale)
      );

      const geo = new THREE.SphereGeometry(electronRadius, 14, 10);
      const mat = new THREE.MeshStandardMaterial({
        color: this.opts?.electronColor ?? 0xeadfad,
        transparent: true,
        opacity: this.opts?.electronOpacity ?? 0.22,
        roughness: 0.65,
        metalness: 0.0,
        depthWrite: false,
      });

      const mesh = new THREE.InstancedMesh(geo, mat, positions.length);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.electronsMesh = mesh;
      this.scene.add(mesh);

      const m4 = new THREE.Matrix4();
      for (let i = 0; i < positions.length; i++) {
        m4.makeTranslation(positions[i].x, positions[i].y, positions[i].z);
        mesh.setMatrixAt(i, m4);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    // ----------- Sampling helpers (in Bohr radii units) -----------
    _generateElectronPositions(count) {
      const kind = this.opts?.orbital ?? "1s";
      const rMax = this.opts?.rMax ?? (kind === "zoomout" ? 14 : 10);

      if (kind === "2s") return this._sample_2s(count, rMax);
      if (kind === "2p_yz") return this._sample_2p(count, rMax, "y"); // default axis for this section
      if (kind === "2p_z") return this._sample_2p(count, rMax, "z");
      // default: 1s-like
      return this._sample_1s(count, rMax);
    }

    _randomDirection() {
      // Uniform direction on the sphere.
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const z = 2 * v - 1; // -1..1
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      return { x: r * Math.cos(theta), y: r * Math.sin(theta), z };
    }

    _sampleRadialByRejection(count, rMax, f, fMaxGuess) {
      // Accept-reject sampling in [0, rMax].
      // If fMaxGuess not provided, compute a safe max by scanning.
      let fMax = fMaxGuess;
      if (!fMax || !isFinite(fMax) || fMax <= 0) {
        fMax = 0;
        const steps = 2000;
        for (let i = 0; i <= steps; i++) {
          const r = (i / steps) * rMax;
          fMax = Math.max(fMax, f(r));
        }
        fMax = fMax * 1.05 + 1e-9; // safety
      }

      const out = [];
      while (out.length < count) {
        const r = Math.random() * rMax;
        const y = Math.random() * fMax;
        if (y < f(r)) out.push(r);
      }
      return out;
    }

    _sample_1s(count, rMax) {
      // p(r) ∝ 4 r^2 e^{-2r}
      const f = (r) => 4 * r * r * Math.exp(-2 * r);
      const fMaxGuess = 4 / (Math.E * Math.E); // max at r=1
      const rs = this._sampleRadialByRejection(count, rMax, f, fMaxGuess);
      const out = new Array(count);
      for (let i = 0; i < count; i++) {
        const dir = this._randomDirection();
        const r = rs[i];
        out[i] = { x: dir.x * r, y: dir.y * r, z: dir.z * r };
      }
      return out;
    }

    _sample_2s(count, rMax) {
      // p(r) ∝ r^2 (2 - r)^2 e^{-r}
      const f = (r) => r * r * (2 - r) * (2 - r) * Math.exp(-r);
      const rs = this._sampleRadialByRejection(count, rMax, f);
      const out = new Array(count);
      for (let i = 0; i < count; i++) {
        const dir = this._randomDirection();
        const r = rs[i];
        out[i] = { x: dir.x * r, y: dir.y * r, z: dir.z * r };
      }
      return out;
    }

    _sample_2p(count, rMax, axis /* 'x'|'y'|'z' */) {
      // Approximate 2p orbital: radial ∝ r^4 e^{-r}, angular weight ∝ (axisComponent)^2
      const f = (r) => Math.pow(r, 4) * Math.exp(-r);
      // peak at r=4 => fMax = 4^4 * e^-4
      const fMaxGuess = 256 * Math.exp(-4);
      const rs = this._sampleRadialByRejection(count, rMax, f, fMaxGuess);

      const out = [];
      while (out.length < count) {
        const dir = this._randomDirection();
        const comp = axis === "x" ? dir.x : axis === "y" ? dir.y : dir.z;
        const accept = Math.random() < clamp01(comp * comp); // since max(comp^2)=1
        if (!accept) continue;
        const r = rs[out.length];
        out.push({ x: dir.x * r, y: dir.y * r, z: dir.z * r });
      }
      return out;
    }

    dispose() {
      this._disposed = true;
      if (this.resizeObserver) this.resizeObserver.disconnect();
      this.resizeObserver = null;

      if (this.renderer) {
        try {
          this.renderer.setAnimationLoop(null);
        } catch {}
      }

      const toDispose = [];
      if (this.electronsMesh) toDispose.push(this.electronsMesh);
      if (this.nucleusMesh) toDispose.push(this.nucleusMesh);

      for (const obj of toDispose) {
        if (!obj) continue;
        if (obj.geometry) obj.geometry.dispose?.();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose?.());
          else obj.material.dispose?.();
        }
      }

      if (this.controls) this.controls.dispose?.();
      if (this.renderer) this.renderer.dispose?.();

      clearElement(this.container);

      this.scene = null;
      this.camera = null;
      this.renderer = null;
      this.controls = null;
      this.electronsMesh = null;
      this.nucleusMesh = null;
    }
  }

  const XRScenes = {
    _active: null,
    _activeKey: null,
    _showToken: 0,

    _hideP5() {
      const p5Canvas = document.querySelector("#visualization canvas");
      if (p5Canvas) p5Canvas.style.display = "none";
    },

    _showP5() {
      const p5Canvas = document.querySelector("#visualization canvas");
      if (p5Canvas) p5Canvas.style.display = "block";
    },

    show(key) {
      const containerIds = {
        zoomout: "three-container-zoomout",
        "2s": "three-container-2s",
        "2pyz": "three-container-2pyz",
      };

      const orbitalOpts = {
        zoomout: {
          orbital: "zoomout",
          N: 1700,
          rMax: 16,
          a0ToMeters: 0.33,
          electronOpacity: 0.18,
        },
        "2s": {
          orbital: "2s",
          N: 1800,
          rMax: 18,
          a0ToMeters: 0.33,
          electronOpacity: 0.20,
        },
        "2pyz": {
          orbital: "2p_yz",
          N: 2000,
          rMax: 18,
          a0ToMeters: 0.33,
          electronOpacity: 0.20,
          electronColor: 0xfff1bf,
        },
      };

      if (this._activeKey === key) return;
      this.hide();
      // Save token AFTER hide() so currentToken is never stale when .then() checks it.
      const currentToken = ++this._showToken;

      const containerId = containerIds[key];
      const container = containerId ? document.getElementById(containerId) : null;
      if (!container) return;

      this._hideP5();
      container.textContent = "Loading 3D engine…";

      waitForEngine()
        .then(() => {
          // abort if user navigated away while loading
          if (this._showToken !== currentToken) return;
          const liveContainer = document.getElementById(containerId);
          if (!liveContainer) return;

          const viz = key === "zoomout"
            ? new ZoomOutXRVisualizer(liveContainer)
            : new OrbitalXRVisualizer(liveContainer, orbitalOpts[key] || {});
          viz.initialize();
          this._active = viz;
          this._activeKey = key;
        })
        .catch(() => {
          container.textContent = "3D engine not ready (THREE / OrbitControls / VRButton missing).";
        });
    },

    hide() {
      this._showToken++;
      if (this._active) this._active.dispose();
      this._active = null;
      this._activeKey = null;
      this._showP5();
    },
  };

  window.XRScenes = XRScenes;
})();


/**
 * THREE.JS / WebXR Implementation for Hydrogen 1s Orbital Visualization
 * 
 * This module provides the 3D interactive visualization of the 1s orbital probability cloud.
 * It handles setup, rendering, and cleanup for both desktop and VR modes.
 */

let threeScene = null;
let threeRenderer = null;
let threeCamera = null;
let threeAnimationId = null;

class Hydrogen1sVisualizer {
  constructor(containerElement) {
    this.container = containerElement;
    this.scene = null;
    this.renderer = null;
    this.camera = null;
    this.dolly = null;
    this.controls = null;
    
    this.N = 1000; // Number of electron samples
    this.dr = 0.05;
    this.rMax = 5.0;
    this.probeDr = this.dr;
    this.a0ToMeters = 2.0;
    this.electronRadius = 0.03;
    this.nucleusRadius = 0.03;
    
    this.electronR = new Float32Array(this.N);
    this.electronPos = new Array(this.N);
    
    this.selectedIndex = -1;
    this.probeR_a0 = 1.0;
    this.isResizing = false;
    this.activeResizeController = null;
    this.xrRefSpace = null;
    
    this.raycaster = new THREE.Raycaster();
    this.raycaster.params.Line.threshold = 0.02;
    
    this.HOLD_MS = 220;
    this.holdTimer = null;
    
    this.pointerIsDown = false;
    this.downX = 0;
    this.downY = 0;
    this.holdArmed = false;
    this.DRAG_CANCEL_PX = 6;
    this.downWasElectron = false;
    this.downWasHud = false;
    
    this.navigationEnabled = true;
  }

  initialize() {
    // Scene setup
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      65,
      this.container.clientWidth / this.container.clientHeight,
      0.01,
      50
    );
    this.camera.position.set(0, 2, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.xr.enabled = true;
    this.container.appendChild(this.renderer.domElement);

    // VR Button
    if (this.container === document.body) {
      document.body.appendChild(THREE.VRButton.createButton(this.renderer));
    }

    // Desktop orbit controls
    this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.1, 0);
    this.controls.update();

    // Player rig (dolly)
    this.dolly = new THREE.Object3D();
    this.dolly.position.set(0, 0, 0);
    this.scene.add(this.dolly);
    this.dolly.add(this.camera);

    // Lights
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const dir = new THREE.DirectionalLight(0xffffff, 0.85);
    dir.position.set(0.4, 1.0, 0.2);
    this.scene.add(dir);

    this.setupElectrons();
    this.setupNucleus();
    this.setupProbeShell();
    this.setupShellVisualization();
    this.setupHUD();
    this.setupEventListeners();
    
    this.startRenderLoop();
    
    this.renderer.xr.addEventListener("sessionstart", () => this.onXRSessionStart());
    this.renderer.xr.addEventListener("sessionend", () => this.onXRSessionEnd());
  }

  generateElectrons() {
    const f1s = (r) => 4 * r * r * Math.exp(-2 * r);
    
    const sampleR_1s = () => {
      const fMax = 4 / (Math.E * Math.E);
      for (;;) {
        const r = Math.random() * this.rMax;
        const y = Math.random() * fMax;
        if (y < f1s(r)) return r;
      }
    };

    const randomDirection = () => {
      const u = Math.random();
      const v = Math.random();
      const theta = Math.acos(1 - 2 * u);
      const phi = 2 * Math.PI * v;
      return new THREE.Vector3(
        Math.sin(theta) * Math.cos(phi),
        Math.sin(theta) * Math.sin(phi),
        Math.cos(theta)
      );
    };

    for (let i = 0; i < this.N; i++) {
      const r = sampleR_1s();
      const dir = randomDirection().multiplyScalar(r * this.a0ToMeters);
      
      this.electronR[i] = r;
      this.electronPos[i] = dir.clone();
    }
  }

  setupElectrons() {
    this.generateElectrons();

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

    const instanceColors = new Float32Array(this.N * 3);
    this.electronsMesh.instanceColor = new THREE.InstancedBufferAttribute(instanceColors, 3);

    const m4 = new THREE.Matrix4();
    for (let i = 0; i < this.N; i++) {
      m4.makeTranslation(this.electronPos[i].x, this.electronPos[i].y, this.electronPos[i].z);
      this.electronsMesh.setMatrixAt(i, m4);

      instanceColors[i * 3 + 0] = 0.92;
      instanceColors[i * 3 + 1] = 0.88;
      instanceColors[i * 3 + 2] = 0.70;
    }
    this.electronsMesh.instanceColor.needsUpdate = true;

    // Probe overlay mesh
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

    // Shell overlay mesh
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

    // Selected marker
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

  setupNucleus() {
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
  }

  setupProbeShell() {
    this.probeShellGroup = new THREE.Group();
    this.scene.add(this.probeShellGroup);

    const probeShellFillMat = new THREE.MeshBasicMaterial({
      color: 0x989898,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });

    const probeShellWireMatOuter = new THREE.MeshBasicMaterial({
      color: 0x989898,
      wireframe: true,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });

    const probeShellWireMatInner = new THREE.MeshBasicMaterial({
      color: 0x989898,
      wireframe: true,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });

    this.probeShellFill = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), probeShellFillMat);
    this.probeShellOuter = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), probeShellWireMatOuter);
    this.probeShellInner = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), probeShellWireMatInner);

    this.probeShellGroup.add(this.probeShellFill, this.probeShellOuter, this.probeShellInner);
    this.probeShellGroup.visible = false;
  }

  setupShellVisualization() {
    this.shellGroup = new THREE.Group();
    this.scene.add(this.shellGroup);

    const shellFillMat = new THREE.MeshBasicMaterial({
      color: 0xfff3c8,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
    });
    const shellWireMatOuter = new THREE.MeshBasicMaterial({
      color: 0xfff3c8,
      wireframe: true,
      transparent: true,
      opacity: 0.1,
    });
    const shellWireMatInner = new THREE.MeshBasicMaterial({
      color: 0xfff3c8,
      wireframe: true,
      transparent: true,
      opacity: 0.1,
    });

    this.shellFill = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), shellFillMat);
    this.shellOuter = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), shellWireMatOuter);
    this.shellInner = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), shellWireMatInner);
    this.shellGroup.add(this.shellFill, this.shellOuter, this.shellInner);
    this.shellGroup.visible = false;
  }

  setupHUD() {
    this.hudCanvas = document.createElement("canvas");
    this.hudCanvas.width = 512;
    this.hudCanvas.height = 320;
    this.hudCtx = this.hudCanvas.getContext("2d");

    this.hudTex = new THREE.CanvasTexture(this.hudCanvas);
    this.hudTex.colorSpace = THREE.SRGBColorSpace;

    const hudMat = new THREE.MeshBasicMaterial({
      map: this.hudTex,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    this.hudPlane = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.34), hudMat);
    this.camera.add(this.hudPlane);
    this.hudPlane.position.set(-0.35, -0.20, -1.05);
    this.hudPlane.quaternion.identity();

    // Build histogram
    const bins = 70;
    this.hist = new Array(bins).fill(0);
    for (let i = 0; i < this.N; i++) {
      const b = Math.min(bins - 1, Math.floor((this.electronR[i] / this.rMax) * bins));
      this.hist[b]++;
    }

    this.bins = bins;
    this.updateHUD(null);
  }

  setupEventListeners() {
    window.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    window.addEventListener("pointermove", (e) => this.onPointerMove(e));
    window.addEventListener("pointerup", (e) => this.onPointerUp(e));
    window.addEventListener("resize", () => this.onWindowResize());
  }

  onPointerDown(e) {
    this.pointerIsDown = true;
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.holdArmed = false;

    const { origin, dir } = this.getRayFromMouseEvent(e);

    const hudHits = this.raycaster.intersectObject(this.hudPlane, false);
    this.downWasHud = hudHits.length > 0;

    const hits = this.raycaster.intersectObject(this.electronsMesh, false);
    this.downWasElectron = hits.length > 0;

    if (this.downWasElectron) {
      const instanceId = hits[0].instanceId;
      this.setProbeRadiusA0(this.electronR[instanceId]);
      return;
    }

    this.holdArmed = true;
    this.holdTimer = setTimeout(() => {
      this.beginResizeFromRay(origin, dir);
      this.controls.enabled = false;
    }, this.HOLD_MS);
  }

  onPointerMove(e) {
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
      const { origin, dir } = this.getRayFromMouseEvent(e);
      this.updateResizeFromRay(origin, dir);
    }
  }

  onPointerUp(e) {
    this.pointerIsDown = false;

    if (this.isResizing) {
      this.endResize();
      this.controls.enabled = true;
      return;
    }

    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    this.holdArmed = false;
  }

  onWindowResize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  getRayFromMouseEvent(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    this.raycaster.setFromCamera(mouse, this.camera);
    return { origin: this.raycaster.ray.origin.clone(), dir: this.raycaster.ray.direction.clone() };
  }

  radiusFromRayAtNucleusDepth(origin, dir) {
    const _tmpO = origin.clone();
    const _tmpD = dir.clone().normalize();
    const _tmpN = new THREE.Vector3(0, 0, -1).normalize();
    
    const nucleusPos = this.nucleus.getWorldPosition(new THREE.Vector3());
    const denom = _tmpN.dot(_tmpD);

    if (Math.abs(denom) < 1e-5) return this.probeR_a0;

    const t = _tmpN.dot(nucleusPos.clone().sub(_tmpO)) / denom;
    if (t <= 0) return this.probeR_a0;

    const _tmpHit = _tmpO.clone().addScaledVector(_tmpD, t);
    const distMeters = _tmpHit.distanceTo(nucleusPos);
    return distMeters / this.a0ToMeters;
  }

  beginResizeFromRay(origin, dir) {
    this.isResizing = true;
    this.setProbeRadiusA0(this.radiusFromRayAtNucleusDepth(origin, dir));
  }

  updateResizeFromRay(origin, dir) {
    if (!this.isResizing) return;
    this.setProbeRadiusA0(this.radiusFromRayAtNucleusDepth(origin, dir));
  }

  endResize() {
    this.isResizing = false;
    this.activeResizeController = null;
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
  }

  setProbeRadiusA0(rA0) {
    this.probeR_a0 = THREE.MathUtils.clamp(rA0, 0.02, this.rMax);

    const rInnerMeters = this.probeR_a0 * this.a0ToMeters;
    const rOuterMeters = (this.probeR_a0 + this.probeDr) * this.a0ToMeters;

    this.probeShellFill.scale.setScalar(rOuterMeters);
    this.probeShellOuter.scale.setScalar(rOuterMeters);
    this.probeShellInner.scale.setScalar(Math.max(rInnerMeters, 0.0001));

    this.probeShellGroup.visible = true;
    this.updateProbeOverlay(this.probeR_a0);

    let countBand = 0;
    for (let i = 0; i < this.N; i++) {
      const rr = this.electronR[i];
      if (rr >= this.probeR_a0 && rr < this.probeR_a0 + this.probeDr) countBand++;
    }

    let inside = 0;
    for (let i = 0; i < this.N; i++) if (this.electronR[i] <= this.probeR_a0) inside++;

    this.updateHUD({
      probe: {
        R: this.probeR_a0,
        dR: this.probeDr,
        countBand,
        inside,
        N: this.N
      }
    });
  }

  updateProbeOverlay(rInnerA0) {
    if (rInnerA0 == null) {
      this.probeElectronsMesh.visible = false;
      this.probeElectronsMesh.count = 0;
      return;
    }

    const rMin = rInnerA0;
    const rMaxShell = rInnerA0 + this.probeDr;
    const m4 = new THREE.Matrix4();
    const probeInstanceColors = this.probeElectronsMesh.instanceColor.array;

    let k = 0;
    for (let i = 0; i < this.N; i++) {
      const rr = this.electronR[i];
      if (rr >= rMin && rr < rMaxShell) {
        const p = this.electronPos[i];
        m4.makeTranslation(p.x, p.y, p.z);
        this.probeElectronsMesh.setMatrixAt(k, m4);

        probeInstanceColors[k * 3 + 0] = 1.0;
        probeInstanceColors[k * 3 + 1] = 0.95;
        probeInstanceColors[k * 3 + 2] = 0.75;
        k++;
      }
    }

    this.probeElectronsMesh.count = k;
    this.probeElectronsMesh.instanceMatrix.needsUpdate = true;
    this.probeElectronsMesh.instanceColor.needsUpdate = true;
    this.probeElectronsMesh.visible = (k > 0);
  }

  updateShellOverlay(r0A0) {
    if (r0A0 == null) {
      this.shellElectronsMesh.visible = false;
      this.shellElectronsMesh.count = 0;
      return;
    }

    const rMin = r0A0;
    const rMaxShell = r0A0 + this.dr;
    const m4 = new THREE.Matrix4();
    const shellInstanceColors = this.shellElectronsMesh.instanceColor.array;

    let k = 0;
    for (let i = 0; i < this.N; i++) {
      const rr = this.electronR[i];
      if (rr >= rMin && rr < rMaxShell) {
        const p = this.electronPos[i];
        m4.makeTranslation(p.x, p.y, p.z);
        this.shellElectronsMesh.setMatrixAt(k, m4);

        shellInstanceColors[k * 3 + 0] = 1.0;
        shellInstanceColors[k * 3 + 1] = 0.95;
        shellInstanceColors[k * 3 + 2] = 0.75;
        k++;
      }
    }

    this.shellElectronsMesh.count = k;
    this.shellElectronsMesh.instanceMatrix.needsUpdate = true;
    this.shellElectronsMesh.instanceColor.needsUpdate = true;
    this.shellElectronsMesh.visible = (k > 0);
  }

  setSelected(index) {
    const instanceColors = this.electronsMesh.instanceColor.array;

    if (this.selectedIndex >= 0) {
      instanceColors[this.selectedIndex * 3 + 0] = 0.92;
      instanceColors[this.selectedIndex * 3 + 1] = 0.88;
      instanceColors[this.selectedIndex * 3 + 2] = 0.70;
    }

    this.selectedIndex = index;

    if (this.selectedIndex < 0) {
      this.shellGroup.visible = false;
      this.selectedMarker.visible = false;
      this.electronsMesh.instanceColor.needsUpdate = true;
      this.updateHUD(null);
      this.updateShellOverlay(null);
      return;
    }

    instanceColors[this.selectedIndex * 3 + 0] = 1.0;
    instanceColors[this.selectedIndex * 3 + 1] = 0.95;
    instanceColors[this.selectedIndex * 3 + 2] = 0.72;
    this.electronsMesh.instanceColor.needsUpdate = true;

    this.selectedMarker.position.copy(this.electronPos[this.selectedIndex]);
    this.selectedMarker.visible = true;

    const r0 = this.electronR[this.selectedIndex];
    this.updateShellOverlay(r0);

    const rInner = r0 * this.a0ToMeters;
    const rOuter = (r0 + this.dr) * this.a0ToMeters;

    this.shellFill.scale.setScalar(rOuter);
    this.shellOuter.scale.setScalar(rOuter);
    this.shellInner.scale.setScalar(Math.max(rInner, 0.0001));

    this.shellGroup.visible = true;

    let count = 0;
    for (let i = 0; i < this.N; i++) {
      const rr = this.electronR[i];
      if (rr >= r0 && rr < r0 + this.dr) count++;
    }

    this.updateHUD({
      r0,
      dr: this.dr,
      count,
      N: this.N,
    });
  }

  updateHUD(sel) {
    this.drawHUDBase(sel);
    if (sel?.probe) this.drawProbeHighlightOnHistogram(sel.probe.R, sel.probe.dR);

    this.hudCtx.fillStyle = "rgba(255,255,255,0.92)";
    this.hudCtx.font = "14px ui-monospace, Menlo, Consolas, monospace";

    if (sel?.probe) {
      const r0 = sel.probe.R;
      const r1 = sel.probe.R + sel.probe.dR;
      this.hudCtx.fillText(
        `Probe shell: r ∈ [${r0.toFixed(3)}, ${r1.toFixed(3)}) a0  |  Count: ${sel.probe.countBand}/${sel.probe.N}`,
        20,
        148
      );
    } else {
      this.hudCtx.fillText("Hold-click to resize probe shell.", 20, 148);
    }

    this.hudTex.needsUpdate = true;
  }

  drawHUDBase(sel) {
    this.hudCtx.clearRect(0, 0, this.hudCanvas.width, this.hudCanvas.height);

    // backdrop
    this.hudCtx.fillStyle = "rgba(0,0,0,0.55)";
    this.hudCtx.fillRect(0, 0, this.hudCanvas.width, this.hudCanvas.height);

    // title
    this.hudCtx.fillStyle = "rgba(255,255,255,0.92)";
    this.hudCtx.font = "22px ui-monospace, Menlo, Consolas, monospace";
    this.hudCtx.fillText("Probability vs Distance", 20, 42);

    this.hudCtx.fillStyle = "rgba(255,255,255,0.75)";
    this.hudCtx.font = "14px ui-monospace, Menlo, Consolas, monospace";
    this.hudCtx.fillText("Hydrogen 1s: f(r) ∝ 4 r² e^{-2r}", 20, 68);

    // histogram chart area
    const x0 = 22, y0 = 286, w = 468, h = 160;

    // axes
    this.hudCtx.strokeStyle = "rgba(255,255,255,0.28)";
    this.hudCtx.lineWidth = 1;
    this.hudCtx.beginPath();
    this.hudCtx.moveTo(x0, y0 - h);
    this.hudCtx.lineTo(x0, y0);
    this.hudCtx.lineTo(x0 + w, y0);
    this.hudCtx.stroke();

    // Smooth histogram
    const smooth = new Array(this.bins).fill(0);
    const K = 2;
    for (let i = 0; i < this.bins; i++) {
      let sum = 0, n = 0;
      for (let j = -K; j <= K; j++) {
        const ii = i + j;
        if (ii >= 0 && ii < this.bins) { sum += this.hist[ii]; n++; }
      }
      smooth[i] = sum / n;
    }
    const smoothMax = Math.max(...smooth);

    // Draw bars
    const barW = w / this.bins;
    const barXInset = barW * 0.5;

    this.hudCtx.strokeStyle = "rgba(245,230,170,0.85)";
    this.hudCtx.lineWidth = Math.max(1, barW * 0.35);

    for (let i = 0; i < this.bins; i++) {
      const x = x0 + i * barW + barXInset;
      const barH = (smooth[i] / smoothMax) * h;
      const yTop = y0 - barH;

      this.hudCtx.beginPath();
      this.hudCtx.moveTo(x, y0);
      this.hudCtx.lineTo(x, yTop);
      this.hudCtx.stroke();
    }

    // Bohr radius marker
    const bohrX = x0 + (1.0 / this.rMax) * w;
    this.hudCtx.strokeStyle = "rgba(255,255,255,0.55)";
    this.hudCtx.lineWidth = 1;
    this.hudCtx.beginPath();
    this.hudCtx.moveTo(bohrX, y0 - h);
    this.hudCtx.lineTo(bohrX, y0);
    this.hudCtx.stroke();

    this.hudCtx.fillStyle = "rgba(255,255,255,0.82)";
    this.hudCtx.font = "12px ui-monospace, Menlo, Consolas, monospace";
    this.hudCtx.fillText("Bohr radius (~1 a0)", bohrX + 8, y0 - h + 16);
  }

  drawProbeHighlightOnHistogram(probeR, probeDr) {
    if (probeR == null) return;

    const x0 = 22, y0 = 286, w = 468, h = 160;
    const barW = w / this.bins;

    const b0 = Math.max(0, Math.min(this.bins - 1, Math.floor((probeR / this.rMax) * this.bins)));
    const b1 = Math.max(0, Math.min(this.bins - 1, Math.floor(((probeR + probeDr) / this.rMax) * this.bins)));

    this.hudCtx.strokeStyle = "rgba(255,255,255,0.25)";
    this.hudCtx.lineWidth = 1;
    this.hudCtx.strokeRect(x0 + b0 * barW, y0 - h, (b1 - b0 + 1) * barW, h);
  }

  startRenderLoop() {
    let lastT = null;

    const animate = (t, frame) => {
      const dt = lastT === null ? 0 : (t - lastT) / 1000;
      lastT = t;

      this.dolly.updateMatrixWorld(true);
      this.scene.updateMatrixWorld(true);

      this.renderer.render(this.scene, this.camera);
      this.threeAnimationId = this.renderer.setAnimationLoop(animate);
    };

    this.threeAnimationId = this.renderer.setAnimationLoop(animate);
  }

  stopRenderLoop() {
    if (this.threeAnimationId !== null) {
      this.renderer.setAnimationLoop(null);
      this.threeAnimationId = null;
    }
  }

  onXRSessionStart() {
    const s = this.renderer.xr.getSession();
    s.requestReferenceSpace("local-floor").catch(() => s.requestReferenceSpace("local")).then(space => {
      this.xrRefSpace = space;
    });
  }

  onXRSessionEnd() {
    this.xrRefSpace = null;
  }

  dispose() {
    this.stopRenderLoop();
    this.renderer.dispose();
    if (this.container.contains(this.renderer.domElement)) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

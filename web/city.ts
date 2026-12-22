import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { CityFile, Status } from "../src/types.ts";
import { layoutCity, type Plot } from "./layout.ts";

const HORIZON = new THREE.Color("#e8876f");
const FACADES = ["#5a4d8c", "#74508a", "#465793", "#875479", "#3f6690", "#6a5f9c"].map((c) => new THREE.Color(c));
const GOLD = new THREE.Color("#ffc65c");
const CARDBOARD = "#b98a58";
export const AGENT_COLORS = ["#7ff0ff", "#ffe066", "#ff9ecb", "#a5ff9e", "#c9b0ff", "#ffb27a"];

const time = { value: 0 };
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const LIGHTING = /* glsl */ `
  uniform vec3 uHorizon;
  vec3 dusk(vec3 base, vec3 n) {
    float sun = max(dot(n, normalize(vec3(-0.55, 0.32, -0.62))), 0.0);
    float fill = max(dot(n, normalize(vec3(0.6, 0.35, 0.7))), 0.0);
    return base * (vec3(0.30, 0.27, 0.46) + fill * vec3(0.42, 0.42, 0.72) + sun * vec3(1.7, 0.82, 0.5));
  }
  vec3 haze(vec3 c, vec3 world) {
    float d = length(world - cameraPosition);
    return mix(c, uHorizon * 0.55, smoothstep(60.0, 190.0, d));
  }`;

const BUILDING_VERTEX = /* glsl */ `
  varying vec3 vLocal; varying vec3 vN; varying vec3 vWorld;
  uniform vec3 uSize;
  void main() {
    vLocal = position * uSize; vN = normalize(mat3(modelMatrix) * normal);
    vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const BUILDING_FRAGMENT = /* glsl */ `
  varying vec3 vLocal; varying vec3 vN; varying vec3 vWorld;
  uniform vec3 uSize, uBase, uGlow, uScanColor; uniform float uTime, uLit, uSeed, uScan, uTint, uHover;
  ${LIGHTING}
  float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1)) + uSeed * 17.0) * 43758.5453); }
  void main() {
    vec3 base = mix(uBase, uGlow * 0.62, uTint * 0.45);
    vec3 color = dusk(base, vN);
    if (abs(vN.y) < 0.5) {
      float along = abs(vN.x) > 0.5 ? vLocal.z + uSize.z * 0.5 : vLocal.x + uSize.x * 0.5;
      float wide = abs(vN.x) > 0.5 ? uSize.z : uSize.x;
      float up = vLocal.y + uSize.y * 0.5;
      vec2 count = max(vec2(1.0), floor(vec2(wide / 0.36, uSize.y / 0.46)));
      vec2 g = vec2(along / wide, up / uSize.y) * count;
      vec2 cell = floor(g), f = fract(g);
      float pane = step(0.22, f.x) * step(f.x, 0.78) * step(0.24, f.y) * step(f.y, 0.76);
      float r = hash(cell + floor(vN.xz + 0.5) * 7.0);
      float on = step(r, uLit) * (0.75 + 0.25 * sin(uTime * (0.4 + r) + r * 40.0));
      vec3 warm = mix(vec3(1.0, 0.72, 0.38), uGlow, max(uTint, 0.15));
      color = mix(color, mix(color * 0.45, warm * (1.25 + uTint * 0.9), on), pane);
      float band = exp(-pow((up - mod(uTime * 5.0, uSize.y + 3.0) + 0.5) * 1.6, 2.0));
      color += uScanColor * uScan * (band * 1.6 + 0.12);
    } else if (vN.y > 0.5) {
      vec2 e = min(vLocal.xz + uSize.xz * 0.5, uSize.xz * 0.5 - vLocal.xz);
      color *= min(e.x, e.y) < 0.09 ? 1.5 : 0.85;
      color += uScanColor * uScan * 0.5;
    }
    color += uHover * vec3(0.16);
    gl_FragColor = vec4(haze(color, vWorld), 1.0);
  }`;

interface Building {
  tag?: HTMLElement;
  file: CityFile; mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  x: number; z: number; w: number; d: number; h: number;
  rise: number; delay: number; lit: number; tint: number; scan: number;
  status: Status | null; set: THREE.Group | null; duck: number;
}
interface Drone {
  group: THREE.Group; beam: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; spot: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  trail: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>; points: THREE.Vector3[]; velocity: THREE.Vector3; goal: THREE.Vector3;
  target: Building | null; queue: string[]; heldSince: number; color: THREE.Color; active: boolean; sweep: number; label: HTMLElement; phase: number;
}
type Tween = { start: number; length: number; step: (t: number) => void };

const box = new THREE.BoxGeometry(1, 1, 1);
const smooth = (t: number) => t * t * (3 - 2 * t);
const bounce = (t: number) => { const n = 7.5625, d = 2.75; if (t < 1 / d) return n * t * t; if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75; if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375; return n * (t -= 2.625 / d) * t + 0.984375; };

export class City {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 1, 0.1, 600);
  private controls: OrbitControls;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private town = new THREE.Group();
  private buildings = new Map<string, Building>();
  private drones: Drone[] = [];
  private tweens: Tween[] = [];
  private ghosts: { text: string; group: THREE.Group; label: HTMLElement; top: THREE.Vector3; h: number }[] = [];
  private tags: { el: HTMLElement; at: THREE.Vector3 }[] = [];
  private span = 30;
  private shots: { path: string; behind: boolean }[] = [];
  private shotUntil = 0;
  private star: Building | null = null;
  private flight: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; start: number; length: number } | null = null;
  private touchedAt = -1e9;
  private pointer = new THREE.Vector2(9, 9);
  private pointerPx = [0, 0];
  private hovered: Building | null = null;
  private inset = { left: 0, right: 0, bottom: 0 };
  private slow = 0;
  private shake = 0;
  private first = true;
  onPick: (path: string) => void = () => {};
  onFall: () => void = () => {};
  onRise: () => void = () => {};

  constructor(private canvas: HTMLCanvasElement, private overlay: HTMLElement, private tooltip: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.06, maxPolarAngle: 1.45, minDistance: 6, maxDistance: 140, autoRotate: !still, autoRotateSpeed: 0.45, enablePan: false });
    this.controls.addEventListener("start", () => { this.touchedAt = time.value; this.flight = null; });

    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.42, 0.5, 0.9);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.scene.add(new THREE.HemisphereLight("#a99ae0", "#5a3550", 1.6), this.town);
    const sun = new THREE.DirectionalLight("#ffb08a", 2.6); sun.position.set(-55, 32, -62);
    const fill = new THREE.DirectionalLight("#9fa6ff", 1.2); fill.position.set(60, 35, 70);
    this.scene.add(sun, fill);
    this.makeSky(); this.makeTraffic();

    let down = [0, 0];
    canvas.addEventListener("pointermove", (e) => { this.pointer.set((e.offsetX / canvas.clientWidth) * 2 - 1, 1 - (e.offsetY / canvas.clientHeight) * 2); this.pointerPx = [e.offsetX, e.offsetY]; });
    canvas.addEventListener("pointerleave", () => this.pointer.set(9, 9));
    canvas.addEventListener("pointerdown", (e) => { down = [e.offsetX, e.offsetY]; });
    canvas.addEventListener("pointerup", (e) => { if (Math.hypot(e.offsetX - down[0], e.offsetY - down[1]) < 5 && this.hovered) this.onPick(this.hovered.file.path); });
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    const clock = new THREE.Clock();
    this.renderer.setAnimationLoop(() => this.frame(Math.min(clock.getDelta(), 0.05)));
  }

  /** Space taken by the page's panels, so the city stays centred in what's left. */
  setInset(left: number, right: number, bottom: number) { this.inset = { left, right, bottom }; this.resize(); }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    const ratio = Math.min(devicePixelRatio, this.slow > 60 ? 1 : 1.75);
    this.renderer.setPixelRatio(ratio); this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(ratio); this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, (this.inset.right - this.inset.left) / 2, this.inset.bottom / 2, w, h);
    this.camera.updateProjectionMatrix();
  }

  /** Head and tail lights running along the grid outside the city. */
  private makeTraffic() {
    const n = 420, lane = new Float32Array(n * 3), look = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const line = Math.round((Math.random() - 0.5) * 44) * 4, way = Math.random() < 0.5 ? -1 : 1;
      lane.set([line + way * 0.16, Math.random() * 240, way * (5 + Math.random() * 9)], i * 3); look.set([Math.random() < 0.5 ? 0 : 1, way], i * 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3)); g.setAttribute("lane", new THREE.BufferAttribute(lane, 3)); g.setAttribute("look", new THREE.BufferAttribute(look, 2));
    this.traffic = new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: time, uSpan: { value: 30 } },
      vertexShader: /* glsl */ `
        attribute vec3 lane; attribute vec2 look; uniform float uTime, uSpan; varying vec3 vC;
        void main(){
          float along = mod(lane.y + uTime * lane.z, 240.0) - 120.0;
          vec3 p = look.x < 0.5 ? vec3(lane.x, 0.0, along) : vec3(along, 0.0, lane.x);
          float inside = step(abs(p.x), uSpan * 0.5 + 0.6) * step(abs(p.z), uSpan * 0.5 + 0.6);
          vec4 v = modelViewMatrix * vec4(p, 1.0);
          vC = (look.y > 0.0 ? vec3(1.6, 1.15, 0.7) : vec3(1.7, 0.25, 0.3)) * (1.0 - inside) * smoothstep(120.0, 70.0, abs(along));
          gl_PointSize = clamp(150.0 / -v.z, 1.5, 9.0); gl_Position = projectionMatrix * v;
        }`,
      fragmentShader: `varying vec3 vC; void main(){ float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vC * smoothstep(0.5, 0.05, d), 1.0); }`,
    }));
    this.traffic.position.y = -0.15; this.traffic.frustumCulled = false; this.scene.add(this.traffic);
  }
  private traffic!: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private shockwave(b: Building, color: string, start: number, reach: number) {
    const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uColor: { value: new THREE.Color(color) }, uAge: { value: 0 } },
      vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec2 vP; uniform vec3 uColor; uniform float uAge; void main(){ float r = length(vP); float a = smoothstep(uAge - 0.16, uAge, r) * (1.0 - smoothstep(uAge, uAge + 0.015, r)); gl_FragColor = vec4(uColor * a * (1.0 - uAge) * 2.2, 1.0); }` });
    const ring = new THREE.Mesh(new THREE.CircleGeometry(1, 72), m); ring.rotation.x = -Math.PI / 2; ring.position.set(b.x, 0.5, b.z); ring.scale.setScalar(reach); this.town.add(ring);
    this.tweens.push({ start, length: 1.5, step: (t) => { m.uniforms.uAge.value = 1 - (1 - t) ** 2.2; if (t === 1) this.town.remove(ring); } });
  }

  private beacon(b: Building) {
    const g = new THREE.CylinderGeometry(1, 1, 1, 32, 1, true); g.translate(0, 0.5, 0);
    const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uPower: { value: 0 }, uTime: time },
      vertexShader: `varying float vY; void main(){ vY = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying float vY; uniform float uPower, uTime; void main(){ gl_FragColor = vec4(vec3(1.0, 0.7, 0.28) * uPower * pow(1.0 - vY, 1.6) * (0.24 + 0.05 * sin(uTime * 3.0 + vY * 30.0)), 1.0); }` });
    const pillar = new THREE.Mesh(g, m); pillar.position.set(b.x, 0, b.z); pillar.scale.set(b.w * 0.85, 75, b.w * 0.85); this.town.add(pillar);
    this.tweens.push({ start: time.value + 1.5, length: 6, step: (t) => { m.uniforms.uPower.value = t < 0.08 ? t / 0.08 * 1.5 : 0.22 + 1.28 * (1 - Math.min(1, (t - 0.08) / 0.7)); } });
  }

  private firework(x: number, y: number, z: number, color: string, start: number) {
    const n = 130, at = new Float32Array(n * 3), v = Array.from({ length: n }, () => new THREE.Vector3().randomDirection().multiplyScalar(5 + Math.random() * 3.5));
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(at, 3));
    const m = new THREE.PointsMaterial({ color: new THREE.Color(color).multiplyScalar(2.4), size: 0.32, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const burst = new THREE.Points(g, m); burst.position.set(x, y, z); burst.frustumCulled = false; this.town.add(burst);
    this.tweens.push({ start, length: 1.9, step: (t) => {
      const e = 1 - (1 - t) ** 3; v.forEach((d, i) => { at[i * 3] = d.x * e; at[i * 3 + 1] = d.y * e - 3.4 * t * t; at[i * 3 + 2] = d.z * e; });
      g.attributes.position.needsUpdate = true; m.opacity = t === 0 ? 0 : (1 - t) ** 1.3; if (t === 1) this.town.remove(burst);
    } });
  }

  private makeSky() {
    this.scene.add(new THREE.Mesh(new THREE.SphereGeometry(300, 32, 20), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, uniforms: { uTime: time, uHorizon: { value: HORIZON } },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        varying vec3 vDir; uniform vec3 uHorizon; uniform float uTime;
        float hash(vec3 p){ return fract(sin(dot(p, vec3(12.9, 78.2, 37.7))) * 43758.5); }
        void main(){
          vec3 d = normalize(vDir); float y = d.y;
          vec3 c = mix(uHorizon * 0.55, vec3(0.20, 0.075, 0.23), smoothstep(0.0, 0.17, y));
          c = mix(c, vec3(0.04, 0.03, 0.12), smoothstep(0.1, 0.45, y));
          vec3 s = normalize(vec3(-0.62, 0.075, -0.7)); float a = max(dot(d, s), 0.0);
          c += vec3(1.0, 0.45, 0.22) * (pow(a, 9.0) * 0.2 + pow(a, 120.0) * 0.35);
          c = mix(c, vec3(1.5, 0.72, 0.34), smoothstep(0.9977, 0.998, a));
          vec3 cell = floor(d * 130.0); float star = step(0.9975, hash(cell)) * smoothstep(0.25, 0.6, y);
          c += star * (0.45 + 0.3 * sin(uTime * 1.5 + hash(cell.zyx) * 30.0));
          gl_FragColor = vec4(c, 1.0);
        }`,
    })));
    const ground = new THREE.Mesh(new THREE.CircleGeometry(290, 64), new THREE.ShaderMaterial({
      uniforms: { uHorizon: { value: HORIZON }, uSpan: { value: 30 } },
      vertexShader: `varying vec3 vWorld; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */ `
        varying vec3 vWorld; ${LIGHTING}
        void main(){
          vec2 g = abs(fract(vWorld.xz / 4.0) - 0.5); float line = smoothstep(0.488, 0.497, max(g.x, g.y));
          vec3 c = mix(vec3(0.022, 0.015, 0.055), vec3(0.17, 0.10, 0.28), line * 0.5);
          float d = length(vWorld - cameraPosition);
          gl_FragColor = vec4(mix(c, uHorizon * 0.55, smoothstep(60.0, 260.0, d)), 1.0);
        }`,
    }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.3;
    this.scene.add(ground);
  }

  build(files: CityFile[]) {
    this.clear();
    const { plots, districts, span } = layoutCity(files);
    this.span = span; this.traffic.material.uniforms.uSpan.value = span;
    for (const d of districts) {
      const slab = new THREE.Mesh(box, new THREE.MeshLambertMaterial({ color: new THREE.Color("#2b2150").lerp(new THREE.Color("#5b4688"), Math.min(d.depth, 4) / 5) }));
      slab.scale.set(d.w, 0.12, d.d); slab.position.set(d.x, -0.2 + d.depth * 0.1, d.z);
      this.town.add(slab);
    }
    const hue = new Map<string, number>();
    plots.forEach((plot) => {
      const folder = plot.file.path.split("/").slice(0, -1).join("/");
      if (!hue.has(folder)) hue.set(folder, hue.size);
      this.addBuilding(plot, FACADES[hue.get(folder)! % FACADES.length], Math.hypot(plot.x, plot.z) / span * 1.1 + (this.first ? 0.5 : 0));
    });
    if (this.first && !still) {
      // Open high over the grid and swoop down to the skyline.
      this.camera.position.set(-span * 2.6, span * 4.2, -span * 1.6); this.controls.target.set(0, 0, 0); this.home(4.2);
    } else this.home(this.first ? 0 : 1.8);
    this.first = false;
  }

  private addBuilding(plot: Plot, base: THREE.Color, delay: number): Building {
      const material = new THREE.ShaderMaterial({
        vertexShader: BUILDING_VERTEX, fragmentShader: BUILDING_FRAGMENT,
        uniforms: {
          uTime: time, uHorizon: { value: HORIZON }, uSize: { value: new THREE.Vector3(plot.w, plot.h, plot.d) },
          uBase: { value: base }, uGlow: { value: GOLD.clone() }, uScanColor: { value: new THREE.Color() },
          uLit: { value: 0.12 }, uSeed: { value: (this.buildings.size * 0.618) % 1 }, uScan: { value: 0 }, uTint: { value: 0 }, uHover: { value: 0 },
        },
      });
      const mesh = new THREE.Mesh(box, material);
      mesh.position.set(plot.x, 0, plot.z); mesh.scale.set(plot.w, 0.001, plot.d);
      const b: Building = { ...plot, mesh, rise: 0, delay, lit: 0.12, tint: 0, scan: 0, status: null, set: null, duck: 1 };
      mesh.userData.building = b;
      this.buildings.set(plot.file.path, b); this.town.add(mesh);
      return b;
  }

  private clear() {
    this.town.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; m?.dispose?.(); });
    this.town.clear(); this.buildings.clear(); this.tweens = []; this.shots = []; this.shotUntil = 0; this.hovered = null; this.star = null;
    this.ghosts.forEach((g) => g.label.remove()); this.ghosts = [];
    this.tags.forEach((t) => t.el.remove()); this.tags = [];
    this.setAgents(0);
  }

  private home(seconds = 1.6) {
    this.star = null;
    const r = this.span * (this.camera.aspect < 1 ? 2.1 : 1.35) + 6;
    this.fly(new THREE.Vector3(r * 0.68, r * 0.3, r * 0.84), new THREE.Vector3(0, 4.2, 0), seconds);
  }

  private fly(eye: THREE.Vector3, look: THREE.Vector3, length: number) {
    if (length === 0 || still) { this.camera.position.copy(eye); this.controls.target.copy(look); this.flight = null; return; }
    this.flight = { from: [this.camera.position.clone(), this.controls.target.clone()], to: [eye, look], start: time.value, length };
  }

  focus(path: string, behind = false, force = true) {
    const b = this.buildings.get(path);
    if (!b) return;
    if (!force && time.value - this.touchedAt < 6) return;
    this.star = b;
    const r = Math.max(9, b.h * 2 + b.w * 1.6 + 3);
    const angle = behind ? 2.35 : 0.6;
    this.fly(new THREE.Vector3(b.x + Math.sin(angle) * r, b.h * 0.75 + r * 0.36, b.z + Math.cos(angle) * r), new THREE.Vector3(b.x, b.h * 0.42, b.z), 1.5);
    this.shotUntil = time.value + (force ? 9 : 4.2);
  }

  setAgents(count: number) {
    while (this.drones.length > count) {
      const d = this.drones.pop()!;
      this.scene.remove(d.group, d.beam, d.spot, d.trail); d.label.remove();
      [d.beam, d.spot, d.trail].forEach((o) => { o.geometry.dispose(); o.material.dispose(); });
    }
    while (this.drones.length < count) this.drones.push(this.makeDrone(this.drones.length));
  }

  private makeDrone(i: number): Drone {
    const color = new THREE.Color(AGENT_COLORS[i % AGENT_COLORS.length]);
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1.9) })));
    const hull = new THREE.MeshLambertMaterial({ color: "#eae4ff" });
    for (let k = 0; k < 4; k++) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.05, 0.07), hull); arm.rotation.y = (k * Math.PI) / 4 * 2 + Math.PI / 4; if (k < 2) group.add(arm);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.035, 6, 20), hull); ring.rotation.x = Math.PI / 2;
      ring.position.set(Math.cos((k * Math.PI) / 2 + Math.PI / 4) * 0.75, 0.05, Math.sin((k * Math.PI) / 2 + Math.PI / 4) * 0.75); group.add(ring);
    }
    const cone = new THREE.ConeGeometry(1, 1, 40, 1, true); cone.translate(0, -0.5, 0);
    const beam = new THREE.Mesh(cone, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: { uColor: { value: color }, uPower: { value: 0 } },
      vertexShader: `varying float vY; void main(){ vY = -position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying float vY; uniform vec3 uColor; uniform float uPower; void main(){ gl_FragColor = vec4(uColor * uPower * (0.34 * pow(clamp(1.0 - vY, 0.0, 1.0), 1.4) + 0.05), 1.0); }`,
    }));
    const spot = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    spot.rotation.x = -Math.PI / 2;
    const geometry = new THREE.BufferGeometry(); geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(28 * 3), 3));
    const fade = new Float32Array(28 * 3); for (let k = 0; k < 28; k++) color.clone().multiplyScalar((1 - k / 28) ** 2 * 0.8).toArray(fade, k * 3);
    geometry.setAttribute("color", new THREE.BufferAttribute(fade, 3));
    const trail = new THREE.Line(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); trail.frustumCulled = false;
    const angle = (i / 6) * Math.PI * 2;
    group.position.set(Math.cos(angle) * this.span * 1.3, 16, Math.sin(angle) * this.span * 1.3);
    const label = document.createElement("div"); label.className = "drone-label"; label.style.setProperty("--agent", AGENT_COLORS[i % AGENT_COLORS.length]); label.hidden = true;
    this.overlay.append(label);
    this.scene.add(group, beam, spot, trail);
    return { group, beam, spot, trail, points: Array.from({ length: 28 }, () => group.position.clone()), velocity: new THREE.Vector3(), goal: group.position.clone(), target: null, queue: [], heldSince: -9, color, active: true, sweep: 0, label, phase: i * 1.7 };
  }

  agentReads(i: number, path: string) { const d = this.drones[i]; if (d) { d.queue.push(path); if (d.queue.length > 4) d.queue.splice(0, d.queue.length - 4); } }

  agentSearches(i: number, hits: string[]) {
    const d = this.drones[i]; if (!d) return;
    d.sweep = time.value + 1.2;
    for (const path of hits) { const b = this.buildings.get(path); if (b) { b.scan = Math.max(b.scan, 0.75); (b.mesh.material.uniforms.uScanColor.value as THREE.Color).copy(d.color); } }
  }

  agentDone(i: number) { const d = this.drones[i]; if (d) { d.active = false; d.queue = []; } }

  mark(path: string, status: Status) {
    const b = this.buildings.get(path);
    if (!b || b.status === "fake") return;
    if (status === "real" && b.status === "partial") return;
    b.status = status;
    if (status === "real") { b.lit = 0.96; b.tint = 1; }
    if (status === "partial") { b.lit = 0.5; b.tint = 0.55; }
    if (status === "fake") { this.shots.push({ path, behind: true }); }
  }

  /** A claim with no code behind it gets an outline of the building that should have been there. */
  ghost(text: string) {
    const n = this.ghosts.length, h = 7 + (n % 3) * 1.6;
    const group = new THREE.Group();
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(3.4, h, 3.4, 1, 1, 1)), new THREE.LineBasicMaterial({ color: "#d9ccff", transparent: true }));
    edges.position.y = h / 2; group.add(edges);
    for (let y = 1.2; y < h; y += 1.2) { const ring = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(3.4, 0.001, 3.4)), new THREE.LineBasicMaterial({ color: "#9a86e8", transparent: true, opacity: 0.4 })); ring.position.y = y; group.add(ring); }
    group.position.set(-this.span / 2 + 2.5 + (n % 6) * 5.2, 0, this.span / 2 + 4.5);
    group.scale.y = 0.001; this.town.add(group);
    this.tweens.push({ start: time.value, length: 1.4, step: (t) => { group.scale.y = Math.max(0.001, smooth(t)); } });
    this.ghosts.push({ text, h, group, label: this.tag("Never built", "missing", text), top: group.position.clone().setY(h + 0.8) });
  }

  private tag(title: string, status: string, hint = "") {
    const el = document.createElement("div"); el.className = `tag ${status}`; el.textContent = title; if (hint) el.title = hint;
    this.overlay.append(el); return el;
  }

  /** Swaps a building for the film set it really was: a painted front, props, and walls that fall over. */
  private expose(b: Building) {
    const set = new THREE.Group(); set.position.set(b.x, 0, b.z);
    const card = new THREE.MeshLambertMaterial({ color: CARDBOARD, side: THREE.DoubleSide });
    const wood = new THREE.MeshLambertMaterial({ color: "#7a4e2c" });
    const front = new THREE.Mesh(box, b.mesh.material); front.scale.set(b.w, b.h, 0.06); front.position.set(0, b.h / 2, b.d / 2); set.add(front);
    const back = new THREE.Mesh(box, card); back.scale.set(b.w, b.h, 0.05); back.position.set(0, b.h / 2, b.d / 2 - 0.06); set.add(back);
    for (const side of [-1, 1]) {
      const reach = Math.min(b.h * 0.5, b.d + 1), length = Math.hypot(b.h * 0.8, reach);
      const prop = new THREE.Mesh(box, wood); prop.scale.set(0.13, length, 0.13);
      prop.position.set(side * b.w * 0.32, b.h * 0.4, b.d / 2 - 0.1 - reach / 2); prop.rotation.x = Math.atan2(reach, b.h * 0.8); set.add(prop);
      const post = new THREE.Mesh(box, wood); post.scale.set(0.11, b.h, 0.11); post.position.set(side * b.w * 0.42, b.h / 2, b.d / 2 - 0.14); set.add(post);
    }
    for (const y of [0.3, 0.62, 0.92]) { const rail = new THREE.Mesh(box, wood); rail.scale.set(b.w * 0.92, 0.1, 0.09); rail.position.set(0, b.h * y, b.d / 2 - 0.14); set.add(rail); }
    const wall = (width: number, x: number, z: number, turn: number, delay: number) => {
      const pivot = new THREE.Group(); pivot.position.set(x, 0, z); pivot.rotation.y = turn;
      const hinge = new THREE.Group(); pivot.add(hinge);
      const skin = b.mesh.material.clone(); skin.uniforms.uTime = time; skin.uniforms.uSize.value = new THREE.Vector3(width, b.h, 0.05);
      const outer = new THREE.Mesh(box, skin); outer.scale.set(width, b.h, 0.05); outer.position.y = b.h / 2; hinge.add(outer);
      const inner = new THREE.Mesh(box, card); inner.scale.set(width, b.h, 0.04); inner.position.set(0, b.h / 2, -0.04); hinge.add(inner);
      set.add(pivot);
      this.tweens.push({ start: time.value + delay, length: 1.15, step: (t) => { hinge.rotation.x = bounce(t) * (Math.PI / 2 - 0.03); } });
    };
    wall(b.d, b.w / 2, 0, Math.PI / 2, 0.75); wall(b.d, -b.w / 2, 0, -Math.PI / 2, 0.95); wall(b.w, 0, -b.d / 2, Math.PI, 0.5);
    this.dust(b);
    this.shockwave(b, "#ff8a5c", time.value + 1.05, 17);
    this.tweens.push({ start: time.value + 0.95, length: 0.01, step: (t) => { if (t === 1) { this.shake = 1; this.onFall(); } } });
    b.mesh.visible = false; b.set = set; this.town.add(set);
    b.tag = this.tag("Cardboard", "fake", b.file.path);
    this.tags.push({ el: b.tag, at: new THREE.Vector3(b.x, b.h + 0.9, b.z + b.d / 2) });
  }

  /** The feature is real now: the film set goes, and the building comes back up in gold. */
  rebuild(path: string) {
    const b = this.buildings.get(path);
    if (!b) return;
    this.shots = this.shots.filter((s) => s.path !== path);
    if (b.set) { this.town.remove(b.set); b.set = null; }
    b.mesh.visible = true;
    if (!b.tag) { b.tag = this.tag("", ""); this.tags.push({ el: b.tag, at: new THREE.Vector3(b.x, b.h + 0.9, b.z) }); }
    this.celebrate(b, b.tag);
  }

  /** The outline of a feature nobody had built becomes a building. */
  solidify(text: string) {
    const at = this.ghosts.findIndex((g) => g.text === text);
    if (at < 0) return;
    const [g] = this.ghosts.splice(at, 1);
    this.town.remove(g.group);
    const b = this.addBuilding({ file: { path: text, lines: 0 }, x: g.group.position.x, z: g.group.position.z, w: 3.2, d: 3.2, h: g.h }, FACADES[4], 0);
    this.tags.push({ el: g.label, at: g.top });
    this.celebrate(b, g.label);
  }

  private celebrate(b: Building, tag: HTMLElement) {
    b.status = "real"; b.rise = 0; b.delay = 0.9; b.lit = 1; b.tint = 1;
    tag.className = "tag real"; tag.textContent = "Made real";
    this.focus(b.file.path); this.sparks(b); this.beacon(b); this.onRise();
    this.shockwave(b, "#ffc65c", time.value + 1.6, 30);
    ["#ffc65c", "#7ff0ff", "#ff9ecb", "#a5ff9e", "#ffc65c"].forEach((c, i) => this.firework(b.x + (Math.random() - 0.5) * 16, b.h + 5 + Math.random() * 6, b.z - 4 - Math.random() * 10, c, time.value + 2 + i * 0.42));
  }

  private sparks(b: Building) {
    const n = 160, at = new Float32Array(n * 3), v = Array.from({ length: n }, () => { const a = Math.random() * 6.283, r = 1 + Math.random() * 3.4; return [Math.cos(a) * r, 5 + Math.random() * 7, Math.sin(a) * r]; });
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(at, 3));
    const m = new THREE.PointsMaterial({ color: new THREE.Color("#ffc65c").multiplyScalar(2.2), size: 0.2, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const cloud = new THREE.Points(g, m); cloud.position.set(b.x, b.h * 0.7, b.z); cloud.frustumCulled = false; this.town.add(cloud);
    this.tweens.push({ start: time.value + 1.7, length: 2.6, step: (t) => {
      const s = t * 2.2; v.forEach(([x, y, z], i) => { at[i * 3] = x * s; at[i * 3 + 1] = y * s - 4.6 * s * s; at[i * 3 + 2] = z * s; });
      g.attributes.position.needsUpdate = true; m.opacity = t === 0 ? 0 : 1 - t;
      if (t === 1) this.town.remove(cloud);
    } });
  }

  private dust(b: Building) {
    const n = 90, at = new Float32Array(n * 3), dir: number[] = [];
    for (let i = 0; i < n; i++) { const a = Math.random() * 6.283; dir.push(Math.cos(a) * (1 + Math.random() * 2.2), Math.random() * 1.6, Math.sin(a) * (1 + Math.random() * 2.2)); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(at, 3));
    const m = new THREE.PointsMaterial({ color: "#e8c9a8", size: 0.28, transparent: true, depthWrite: false });
    const cloud = new THREE.Points(g, m); cloud.position.set(b.x, 0.2, b.z); cloud.frustumCulled = false; this.town.add(cloud);
    this.tweens.push({ start: time.value + 1.0, length: 2.2, step: (t) => {
      const e = 1 - (1 - t) ** 3; for (let i = 0; i < n * 3; i++) at[i] = dir[i] * e * (b.w * 0.6 + b.h * 0.35);
      g.attributes.position.needsUpdate = true; m.opacity = t === 0 ? 0 : (1 - t) * 0.7;
    } });
  }

  private place(el: HTMLElement, at: THREE.Vector3) {
    const p = at.clone().project(this.camera), { clientWidth: w, clientHeight: h } = this.canvas;
    const x = (p.x * 0.5 + 0.5) * w, y = (0.5 - p.y * 0.5) * h;
    el.hidden = p.z > 1 || x < 0 || y < 0 || x > w - this.inset.right || y > h - this.inset.bottom;
    el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
  }

  private frame(dt: number) {
    time.value += dt; const now = time.value;
    if (dt > 0.03 && this.slow <= 60 && ++this.slow === 61) { this.bloom.strength = 0.4; this.resize(); }

    for (const b of this.buildings.values()) {
      if (b.rise < 1) {
        b.rise = Math.min(1, b.rise + Math.max(0, (b.delay -= dt) < 0 ? dt * 1.25 : 0));
      }
      b.duck += ((this.blocksView(b) ? 0.14 : 1) - b.duck) * (1 - Math.exp(-dt * 4));
      const grown = still ? 1 : 1 - (1 - b.rise) ** 3 * Math.cos(b.rise * 5), h = Math.max(0.001, b.h * grown * b.duck);
      b.mesh.scale.y = h; b.mesh.position.y = h / 2;
      if (b.set) b.set.scale.y = b.duck;
      const u = b.mesh.material.uniforms, ease = 1 - Math.exp(-dt * 2.6);
      u.uLit.value += (b.lit - u.uLit.value) * ease; u.uTint.value += (b.tint - u.uTint.value) * ease;
      u.uScan.value += (b.scan - u.uScan.value) * (1 - Math.exp(-dt * 9)); b.scan *= Math.exp(-dt * 1.1);
      u.uHover.value = b === this.hovered ? 1 : 0;
    }

    // Taken out first, because a step may add new tweens (a wall starting to fall).
    const running = this.tweens; this.tweens = [];
    for (const t of running) { const p = (now - t.start) / t.length; t.step(THREE.MathUtils.clamp(p, 0, 1)); if (p < 1) this.tweens.push(t); }
    for (const d of this.drones) this.moveDrone(d, dt, now);
    for (const g of this.ghosts) { g.group.children.forEach((c, i) => { ((c as THREE.LineSegments).material as THREE.LineBasicMaterial).opacity = (i ? 0.25 : 0.7) + 0.25 * Math.sin(now * 2.2 - i * 0.6); }); this.place(g.label, g.top); }
    for (const t of this.tags) this.place(t.el, t.at);

    if (now > this.shotUntil && this.shots.length) {
      const shot = this.shots.shift()!, b = this.buildings.get(shot.path);
      if (b && !b.set && b.status === "fake") { this.focus(shot.path, shot.behind, false); this.shotUntil = now + 4.4; this.tweens.push({ start: now + 1.1, length: 0.01, step: (t) => { if (t === 1 && !b.set && b.status === "fake") this.expose(b); } }); }
    } else if (this.shotUntil && now > this.shotUntil && now - this.touchedAt > 6) { this.shotUntil = 0; this.home(); }

    if (this.flight) {
      const t = Math.min(1, (now - this.flight.start) / this.flight.length), e = smooth(t);
      this.camera.position.lerpVectors(this.flight.from[0], this.flight.to[0], e); this.controls.target.lerpVectors(this.flight.from[1], this.flight.to[1], e);
      this.camera.position.y += Math.sin(t * Math.PI) * 2.5;
      if (t === 1) this.flight = null;
    }
    this.controls.update();
    this.hover();
    const jolt = still ? 0 : this.shake ** 2 * 0.55; this.shake = Math.max(0, this.shake - dt * 1.7);
    const kick = new THREE.Vector3((Math.random() - 0.5) * jolt, (Math.random() - 0.5) * jolt, (Math.random() - 0.5) * jolt);
    this.camera.position.add(kick);
    this.composer.render(dt);
    this.camera.position.sub(kick);
  }

  /** Buildings between the camera and the one being shown duck out of the way. */
  private blocksView(b: Building) {
    const s = this.star; if (!s || b === s) return false;
    const eye = this.flight?.to[0] ?? this.camera.position, dx = eye.x - s.x, dz = eye.z - s.z, length = Math.hypot(dx, dz) || 1;
    const along = ((b.x - s.x) * dx + (b.z - s.z) * dz) / length, aside = Math.abs((b.x - s.x) * dz - (b.z - s.z) * dx) / length;
    return along > 0.5 && aside < (s.w + b.w) * 0.8 + along * 0.22;
  }

  private hover() {
    this.hovered = null;
    if (this.pointer.x <= 1) {
      const ray = new THREE.Raycaster(); ray.setFromCamera(this.pointer, this.camera);
      const hit = ray.intersectObjects([...this.buildings.values()].map((b) => b.mesh), false)[0];
      this.hovered = hit?.object.userData.building ?? null;
    }
    this.tooltip.hidden = !this.hovered; this.canvas.style.cursor = this.hovered ? "pointer" : "grab";
    if (this.hovered) { this.tooltip.textContent = `${this.hovered.file.path}, ${this.hovered.file.lines} lines`; this.tooltip.style.transform = `translate(${this.pointerPx[0] + 14}px, ${this.pointerPx[1] + 14}px)`; }
  }

  private moveDrone(d: Drone, dt: number, now: number) {
    if (d.queue.length && now - d.heldSince > 0.9) { d.target = this.buildings.get(d.queue.shift()!) ?? d.target; d.heldSince = now; }
    const b = d.target;
    if (!d.active) d.goal.set(Math.cos(now * 0.25 + d.phase) * this.span * 0.85, 21, Math.sin(now * 0.25 + d.phase) * this.span * 0.85);
    else if (now < d.sweep || !b) d.goal.set(Math.cos(now * 0.9 + d.phase) * this.span * 0.42, 15, Math.sin(now * 0.9 + d.phase) * this.span * 0.42);
    else d.goal.set(b.x + Math.cos(d.phase + now * 0.5) * 0.9, b.h + 5.2 + Math.sin(now * 2 + d.phase) * 0.25, b.z + Math.sin(d.phase + now * 0.5) * 0.9);
    const p = d.group.position;
    d.velocity.addScaledVector(d.goal.clone().sub(p), dt * 14).multiplyScalar(Math.exp(-dt * 5.2)); p.addScaledVector(d.velocity, dt);
    d.group.rotation.set(d.velocity.z * 0.02, now * 0.6 + d.phase, -d.velocity.x * 0.02);

    const under = b && d.active && Math.hypot(p.x - b.x, p.z - b.z) < 2.2;
    const floor = under ? b.h + 0.05 : 0.45;
    const look = b && d.active && now >= d.sweep ? new THREE.Vector3(b.x, floor, b.z) : new THREE.Vector3(p.x, 0.45, p.z);
    const reach = p.distanceTo(look), radius = under ? Math.max(b.w, b.d) * 0.62 : 2;
    d.beam.position.copy(p); d.beam.scale.set(radius, reach, radius); d.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.clone().sub(look).normalize());
    const power = d.active ? 1 : 0.12; const u = d.beam.material.uniforms.uPower; u.value += (power - u.value) * Math.min(1, dt * 4);
    d.spot.position.copy(look); d.spot.scale.setScalar(radius); d.spot.material.opacity = u.value * 0.3;
    if (under) { b.scan = 1; (b.mesh.material.uniforms.uScanColor.value as THREE.Color).lerp(d.color, 0.2); }

    d.points.unshift(p.clone()); d.points.pop();
    const line = d.trail.geometry.attributes.position as THREE.BufferAttribute; d.points.forEach((q, i) => line.setXYZ(i, q.x, q.y, q.z)); line.needsUpdate = true;
    if (d.active && b && d.label.dataset.on) { d.label.textContent = under ? b.file.path.split("/").pop()! : ""; this.place(d.label, p.clone().setY(p.y + 0.8)); if (!under) d.label.hidden = true; }
    else d.label.hidden = true;
  }

  /** While nothing is being checked, drones wander over the city without claiming to read anything. */
  idle() {
    this.setAgents(3);
    const all = [...this.buildings.values()];
    const wander = () => { if (!this.idling) return; this.drones.forEach((d) => { d.target = all[Math.floor(Math.random() * all.length)] ?? null; }); setTimeout(wander, 3600); };
    this.idling = true; wander();
  }
  private idling = false;

  startWork(agents: number) { this.idling = false; this.setAgents(0); this.setAgents(agents); this.drones.forEach((d) => { d.label.dataset.on = "1"; }); }
}

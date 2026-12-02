import * as THREE from 'three';
import type { QualityTier } from './meshOrientation';
import {
  COMPLETION_TRANSITION_MS,
  INITIAL_POINT_CLOUD_PREVIEW_STATE,
  isPointCloudStageVisible,
  reducePointCloudPreviewState,
  shouldHideSolidMeshForPreview,
  type PointCloudPreviewMachineState,
  type PointCloudPreviewPhase,
} from './pointCloudStateMachine';
import {
  loadForMeshLogoParticles,
  parseFmpcPointCloud,
  samplePointCloudFromObject3D,
  type SampledPointCloud,
} from './pointCloudSamplers';

const PARTICLE_BUDGET_BY_TIER: Record<QualityTier, number> = {
  low: 6000,
  medium: 14000,
  high: 24000,
};

const VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uMorph;
  uniform float uFade;
  uniform float uMode;
  uniform float uHeartbeatClock;
  uniform vec3 uRayOrigin;
  uniform vec3 uRayDir;
  uniform float uMouseStrength;
  uniform float uBrushRadius;
  uniform float uRepelStrength;
  uniform float uPointSize;
  uniform float uPixelRatio;
  uniform float uReducedMotion;
  uniform vec3 uCenter;

  attribute vec3 aTargetPosition;
  attribute vec3 aColorStart;
  attribute vec3 aColorTarget;
  attribute float aSeed;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vHoverGlow;
  varying float vPulseGlow;
  varying float vSeed;

  float easeInOutCubic(float t) {
    return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5;
  }

  void main() {
    float tMorph = easeInOutCubic(clamp(uMorph, 0.0, 1.0));
    vec3 pos = mix(position, aTargetPosition, tMorph);
    vec3 col = mix(aColorStart, aColorTarget, tMorph);

    float motionScale = 1.0 - uReducedMotion;

    // Swirl arc during shape morph (Logo -> 3D Subject Cloud)
    float morphMid = sin(tMorph * 3.14159265);
    if (morphMid > 0.001 && motionScale > 0.5) {
      float angle = morphMid * (aSeed - 0.5) * 1.4;
      vec3 rel = pos - uCenter;
      float s = sin(angle);
      float c = cos(angle);
      pos.x = uCenter.x + rel.x * c - rel.z * s;
      pos.z = uCenter.z + rel.x * s + rel.z * c;
      pos.y += morphMid * sin(aSeed * 25.13 + uTime * 3.0) * 0.06;
    }

    // Subtle organic idle drift so particles shimmer alive without blurring silhouette
    float driftAmp = mix(0.009, 0.006, clamp(uMode, 0.0, 1.0)) * motionScale;
    vec3 drift = vec3(
      sin(uTime * 1.35 + aSeed * 62.831 + pos.y * 2.5),
      cos(uTime * 1.15 + aSeed * 43.982 + pos.x * 2.5),
      sin(uTime * 1.55 + aSeed * 31.415 + pos.z * 2.5)
    ) * driftAmp;
    pos += drift;

    // Periodic heartbeat pulse:
    // - Logo intro: soft 3.6s double-beat breathing
    // - 3D point cloud: ~10.0s radial outward wave without interrupting orbit
    float pulseGlow = 0.0;
    if (motionScale > 0.5) {
      vec3 fromCenter = pos - uCenter;
      float distFromCenter = length(fromCenter);
      vec3 radialDir = distFromCenter > 1e-4 ? fromCenter / distFromCenter : vec3(0.0, 1.0, 0.0);

      if (uMode < 0.5) {
        float beatCycle = mod(uHeartbeatClock, 3.6);
        float beat1 = exp(-pow((beatCycle - 0.22) / 0.13, 2.0));
        float beat2 = 0.55 * exp(-pow((beatCycle - 0.50) / 0.17, 2.0));
        float wave = (beat1 + beat2) * smoothstep(1.35, 0.05, abs(distFromCenter - beatCycle * 1.4));
        pos += radialDir * (wave * 0.035);
        pulseGlow = wave * 0.65;
      } else {
        float cycle10 = mod(uHeartbeatClock, 10.0);
        // Fire cleanly around every 10s (and an initial gentle wave at t=1.2s after morph settles)
        float waveFront = cycle10 * 1.65;
        float ring = exp(-pow((distFromCenter - waveFront) / 0.28, 2.0)) * smoothstep(1.8, 1.2, cycle10);
        float bloom = 0.5 * exp(-pow((cycle10 - 0.35) / 0.22, 2.0));
        float wave = clamp(ring + bloom * 0.45, 0.0, 1.0);
        pos += radialDir * (wave * 0.065);
        pulseGlow = wave * 0.9;
      }
    }

    // 3D cursor ray interaction (works cleanly from any orbit angle)
    float hoverGlow = 0.0;
    if (uMouseStrength > 0.005) {
      vec3 toPt = pos - uRayOrigin;
      float proj = max(dot(toPt, uRayDir), 0.0);
      vec3 closestOnRay = uRayOrigin + uRayDir * proj;
      vec3 radialVec = pos - closestOnRay;
      float rayDist = length(radialVec);
      float influence = smoothstep(uBrushRadius, 0.0, rayDist) * uMouseStrength;

      if (influence > 0.001) {
        vec3 pushDir = rayDist > 1e-4 ? radialVec / rayDist : vec3(0.0, 1.0, 0.0);
        vec3 swirlDir = normalize(cross(uRayDir, pushDir) + vec3(1e-5, 0.0, 0.0));
        float ripple = 0.78 + 0.22 * sin(rayDist * 24.0 - uTime * 7.5);
        pos += pushDir * (influence * uRepelStrength * ripple)
             + swirlDir * (influence * uRepelStrength * 0.28 * motionScale);
        hoverGlow = influence;
      }
    }

    // Completion dissolve expansion
    if (uMode > 1.5) {
      vec3 fromCenter = pos - uCenter;
      float d = length(fromCenter);
      vec3 radialDir = d > 1e-4 ? fromCenter / d : vec3(0.0, 1.0, 0.0);
      pos += radialDir * ((1.0 - uFade) * 0.14);
    }

    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    float sizeVaried = mix(0.62, 1.85, aSeed * aSeed);
    float boost = 1.0 + hoverGlow * 0.65 + pulseGlow * 0.45;
    float perspectiveSize = (uPointSize * sizeVaried * boost * uPixelRatio) / max(0.35, -mvPosition.z);
    gl_PointSize = clamp(perspectiveSize, 1.25 * uPixelRatio, 18.0 * uPixelRatio);

    vColor = col;
    vHoverGlow = hoverGlow;
    vPulseGlow = pulseGlow;
    vSeed = aSeed;
    vAlpha = mix(0.45, 0.96, fract(aSeed * 13.37)) * uFade;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uReducedMotion;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vHoverGlow;
  varying float vPulseGlow;
  varying float vSeed;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float dist = length(uv);
    if (dist > 0.5) discard;

    // Luminous hot core + soft radial halo
    float core = smoothstep(0.5, 0.0, dist);
    float radialGlow = exp(-dist * dist * 16.0);
    float shape = mix(core, radialGlow, 0.62);

    float shimmer = uReducedMotion > 0.5
      ? 1.0
      : 0.80 + 0.20 * sin(uTime * 2.8 + vSeed * 94.247);

    // Highlight color shifts gently toward ForMesh gold (#f9cf00) on cursor hover & pulse
    vec3 brandHighlight = vec3(1.0, 0.87, 0.35);
    vec3 finalColor = mix(vColor, brandHighlight, clamp(vHoverGlow * 0.55 + vPulseGlow * 0.32, 0.0, 0.75));
    float intensity = shimmer * (1.0 + vHoverGlow * 0.85 + vPulseGlow * 0.65);

    float alpha = clamp(shape * vAlpha * intensity, 0.0, 1.0);
    if (alpha < 0.01) discard;

    gl_FragColor = vec4(finalColor * intensity, alpha);
  }
`;

export class PointCloudStage {
  private readonly scene: THREE.Scene;
  private readonly maxParticles: number;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly points: THREE.Points;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly targetRayOrigin = new THREE.Vector3(0, 1, 5);
  private readonly targetRayDir = new THREE.Vector3(0, 0, -1);
  private readonly currentRayOrigin = new THREE.Vector3(0, 1, 5);
  private readonly currentRayDir = new THREE.Vector3(0, 0, -1);
  private targetMouseStrength = 0;
  private currentMouseStrength = 0;

  private state: PointCloudPreviewMachineState = INITIAL_POINT_CLOUD_PREVIEW_STATE;
  private logoCloud: SampledPointCloud | null = null;
  private logoLoadingPromise: Promise<SampledPointCloud> | null = null;
  private morphProgress = 1;
  private stageTime = 0;
  private heartbeatClock = 0;
  private fadeProgress = 1;
  private activeJobId: string | null = null;
  private fetchingSeq = 0;
  private isDisposed = false;

  constructor(scene: THREE.Scene, qualityTier: QualityTier) {
    this.scene = scene;
    this.maxParticles = PARTICLE_BUDGET_BY_TIER[qualityTier] ?? PARTICLE_BUDGET_BY_TIER.medium;

    this.geometry = new THREE.BufferGeometry();
    const zeros = new Float32Array(this.maxParticles * 3);
    const ones = new Float32Array(this.maxParticles * 3).fill(0.92);
    const seeds = new Float32Array(this.maxParticles);
    for (let i = 0; i < this.maxParticles; i++) {
      seeds[i] = ((i * 2654435761) >>> 0) / 4294967296;
    }

    this.geometry.setAttribute('position', new THREE.BufferAttribute(zeros, 3));
    this.geometry.setAttribute('aTargetPosition', new THREE.BufferAttribute(new Float32Array(zeros), 3));
    this.geometry.setAttribute('aColorStart', new THREE.BufferAttribute(ones, 3));
    this.geometry.setAttribute('aColorTarget', new THREE.BufferAttribute(new Float32Array(ones), 3));
    this.geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    // Large bounding sphere prevents premature frustum culling during GPU morph/pulse
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 4.0);

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uMorph: { value: 1 },
        uFade: { value: 0 },
        uMode: { value: 0 },
        uHeartbeatClock: { value: 0 },
        uRayOrigin: { value: new THREE.Vector3(0, 1, 5) },
        uRayDir: { value: new THREE.Vector3(0, 0, -1) },
        uMouseStrength: { value: 0 },
        uBrushRadius: { value: 0.28 },
        uRepelStrength: { value: 0.17 },
        uPointSize: { value: 17.5 },
        uPixelRatio: { value: dpr },
        uReducedMotion: { value: 0 },
        uCenter: { value: new THREE.Vector3(0, 1.0, 0) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = 'formesh-point-cloud-stage';
    this.points.visible = false;
    this.points.frustumCulled = false;
    this.points.renderOrder = 20;
    this.scene.add(this.points);
  }

  get phase(): PointCloudPreviewPhase {
    return this.state.phase;
  }

  get previewSeq(): number {
    return this.state.previewSeq;
  }

  isActive(): boolean {
    return isPointCloudStageVisible(this.state.phase);
  }

  shouldHideSolidMesh(): boolean {
    return shouldHideSolidMeshForPreview(this.state.phase);
  }

  setReducedMotion(reduced: boolean): void {
    this.material.uniforms.uReducedMotion.value = reduced ? 1.0 : 0.0;
  }

  private async ensureLogoCloud(): Promise<SampledPointCloud> {
    if (this.logoCloud) return this.logoCloud;
    if (!this.logoLoadingPromise) {
      this.logoLoadingPromise = loadForMeshLogoParticles(this.maxParticles).then((cloud) => {
        this.logoCloud = cloud;
        return cloud;
      });
    }
    return this.logoLoadingPromise;
  }

  /** Upload a sampled point cloud as the new morph target, preserving current visual positions as start. */
  private transitionToCloud(cloud: SampledPointCloud, instant = false): void {
    if (this.isDisposed) return;

    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const targetAttr = this.geometry.getAttribute('aTargetPosition') as THREE.BufferAttribute;
    const colStartAttr = this.geometry.getAttribute('aColorStart') as THREE.BufferAttribute;
    const colTargetAttr = this.geometry.getAttribute('aColorTarget') as THREE.BufferAttribute;

    const posArr = posAttr.array as Float32Array;
    const targetArr = targetAttr.array as Float32Array;
    const colStartArr = colStartAttr.array as Float32Array;
    const colTargetArr = colTargetAttr.array as Float32Array;

    if (instant) {
      posArr.set(cloud.positions);
      targetArr.set(cloud.positions);
      colStartArr.set(cloud.colors);
      colTargetArr.set(cloud.colors);
      this.morphProgress = 1;
    } else {
      // Snapshot current interpolated state as the new morph start so updates never pop
      const t = this.morphProgress < 0.5
        ? 4 * this.morphProgress * this.morphProgress * this.morphProgress
        : 1 - Math.pow(-2 * this.morphProgress + 2, 3) * 0.5;
      for (let i = 0; i < posArr.length; i++) {
        posArr[i] = posArr[i] + (targetArr[i] - posArr[i]) * t;
        colStartArr[i] = colStartArr[i] + (colTargetArr[i] - colStartArr[i]) * t;
      }
      targetArr.set(cloud.positions);
      colTargetArr.set(cloud.colors);
      this.morphProgress = 0;
    }

    posAttr.needsUpdate = true;
    targetAttr.needsUpdate = true;
    colStartAttr.needsUpdate = true;
    colTargetAttr.needsUpdate = true;
    this.material.uniforms.uMorph.value = this.morphProgress;
  }

  startGeneration(jobId: string | null): void {
    const prevPhase = this.state.phase;
    if (this.activeJobId !== jobId && prevPhase !== 'inactive') {
      this.state = INITIAL_POINT_CLOUD_PREVIEW_STATE;
    }
    this.activeJobId = jobId;

    const next = reducePointCloudPreviewState(this.state, {
      type: 'JOB_STARTED',
      nowMs: performance.now(),
    });
    if (next === this.state && prevPhase !== 'inactive') return;

    this.state = next;
    this.fetchingSeq = 0;
    this.stageTime = 0;
    this.heartbeatClock = 0;
    this.fadeProgress = 0;
    this.points.visible = true;
    this.material.uniforms.uMode.value = 0.0;
    this.material.uniforms.uFade.value = 0.0;

    void this.ensureLogoCloud().then((cloud) => {
      if (this.isDisposed || this.state.phase !== 'logo_intro') return;
      this.transitionToCloud(cloud, true);
    });
  }

  /** Fetch and morph to real intermediate 3D coordinates emitted by the backend. */
  async applyBackendPreview(jobId: string, previewUrl: string, previewSeq: number): Promise<void> {
    if (this.isDisposed || !previewUrl || previewSeq <= Math.max(this.state.previewSeq, this.fetchingSeq)) {
      return;
    }
    if (this.state.phase !== 'logo_intro' && this.state.phase !== 'intermediate_cloud') {
      return;
    }

    this.fetchingSeq = previewSeq;
    try {
      const response = await fetch(previewUrl, { cache: 'no-store' });
      if (!response.ok || this.isDisposed) return;
      const buffer = await response.arrayBuffer();
      if (this.isDisposed) return;
      if (this.activeJobId && this.activeJobId !== jobId) return;

      const cloud = parseFmpcPointCloud(buffer, this.maxParticles);
      const next = reducePointCloudPreviewState(this.state, {
        type: 'PREVIEW_ARRIVED',
        previewSeq,
      });
      if (next === this.state) return;

      const enteringCloud = this.state.phase === 'logo_intro';
      this.state = next;
      if (enteringCloud) this.heartbeatClock = 0.4;
      this.material.uniforms.uMode.value = 1.0;
      this.transitionToCloud(cloud, false);
    } catch {
      // Keep current logo or previous valid intermediate cloud on transient preview fetch failures
    }
  }

  /** Transition specialist tool pages from logo intro to the real active input mesh cloud. */
  tryTransitionToSourceMesh(object: THREE.Object3D | null): void {
    if (this.isDisposed || !object || this.state.phase !== 'logo_intro') return;
    const next = reducePointCloudPreviewState(this.state, {
      type: 'SOURCE_CLOUD_READY',
      nowMs: performance.now(),
    });
    if (next === this.state) return;

    const cloud = samplePointCloudFromObject3D(object, this.maxParticles);
    if (!cloud) return;

    this.state = next;
    this.heartbeatClock = 0.4;
    this.material.uniforms.uMode.value = 1.0;
    this.transitionToCloud(cloud, false);
  }

  beginCompletionTransition(reducedMotion: boolean): void {
    const next = reducePointCloudPreviewState(this.state, {
      type: 'MESH_LOADED',
      nowMs: performance.now(),
      reducedMotion,
    });
    this.state = next;

    if (next.phase === 'inactive') {
      this.points.visible = false;
      this.material.uniforms.uFade.value = 0;
      return;
    }

    this.material.uniforms.uMode.value = 2.0;
    this.fadeProgress = 1.0;
    this.targetMouseStrength = 0;
  }

  stop(): void {
    this.state = reducePointCloudPreviewState(this.state, { type: 'JOB_ENDED' });
    this.activeJobId = null;
    this.fetchingSeq = 0;
    this.targetMouseStrength = 0;
    this.currentMouseStrength = 0;
    this.points.visible = false;
    this.material.uniforms.uFade.value = 0;
  }

  setPointerNdc(ndcX: number, ndcY: number, camera: THREE.Camera): void {
    if (!this.isActive() || this.state.phase === 'transitioning_to_mesh') return;
    this.pointerNdc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.pointerNdc, camera);
    this.targetRayOrigin.copy(this.raycaster.ray.origin);
    this.targetRayDir.copy(this.raycaster.ray.direction).normalize();
    this.targetMouseStrength = 1.0;
  }

  clearPointer(): void {
    this.targetMouseStrength = 0;
  }

  update(deltaSeconds: number): boolean {
    if (this.isDisposed || !this.isActive()) {
      return false;
    }

    const dt = Math.min(Math.max(deltaSeconds, 0.001), 0.05);
    this.stageTime += dt;
    this.material.uniforms.uTime.value = this.stageTime;
    this.heartbeatClock += dt;
    this.material.uniforms.uHeartbeatClock.value = this.heartbeatClock;

    // Smooth morph progress (~1.1s for Logo -> Subject Cloud)
    if (this.morphProgress < 1) {
      this.morphProgress = Math.min(1, this.morphProgress + dt * 0.92);
      this.material.uniforms.uMorph.value = this.morphProgress;
    }

    // Smooth pointer ray & strength damping for organic spring recovery
    const mouseAlpha = Math.min(1, dt * 10);
    this.currentMouseStrength += (this.targetMouseStrength - this.currentMouseStrength) * mouseAlpha;
    const rayAlpha = Math.min(1, dt * 18);
    this.currentRayOrigin.lerp(this.targetRayOrigin, rayAlpha);
    this.currentRayDir.lerp(this.targetRayDir, rayAlpha).normalize();

    this.material.uniforms.uRayOrigin.value.copy(this.currentRayOrigin);
    this.material.uniforms.uRayDir.value.copy(this.currentRayDir);
    this.material.uniforms.uMouseStrength.value = this.currentMouseStrength;

    if (this.state.phase === 'transitioning_to_mesh') {
      const started = this.state.transitionStartedAtMs ?? performance.now();
      const elapsed = performance.now() - started;
      this.fadeProgress = Math.max(0, 1 - elapsed / COMPLETION_TRANSITION_MS);
      this.material.uniforms.uFade.value = this.fadeProgress;
      if (this.fadeProgress <= 0) {
        this.state = reducePointCloudPreviewState(this.state, { type: 'TRANSITION_FINISHED' });
        this.points.visible = false;
        this.activeJobId = null;
        return false;
      }
      return true;
    }

    // Smooth fade-in on initial entry
    if (this.fadeProgress < 1) {
      this.fadeProgress = Math.min(1, this.fadeProgress + dt * 3.0);
      this.material.uniforms.uFade.value = this.fadeProgress;
    }

    return true;
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.scene.remove(this.points);
    this.geometry.dispose();
    this.material.dispose();
  }
}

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
  type SampledPointCloud,
} from './pointCloudSamplers';

const PARTICLE_BUDGET_BY_TIER: Record<QualityTier, number> = {
  low: 2800,
  medium: 3600,
  high: 4000,
};

const VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uFade;
  uniform float uDissolving;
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

  attribute vec3 aColor;
  attribute float aSeed;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vHoverGlow;
  varying float vPulseGlow;
  varying float vSeed;

  void main() {
    vec3 pos = position;
    float motionScale = 1.0 - uReducedMotion;

    // Minimal organic micro-shimmer so silhouette stays razor-sharp
    float driftAmp = 0.0028 * motionScale;
    vec3 drift = vec3(
      sin(uTime * 1.1 + aSeed * 62.831 + pos.y * 2.5),
      cos(uTime * 0.95 + aSeed * 43.982 + pos.x * 2.5),
      sin(uTime * 1.25 + aSeed * 31.415 + pos.z * 2.5)
    ) * driftAmp;
    pos += drift;

    // Rare, subtle 10s heartbeat pulse without interrupting orbit
    float pulseGlow = 0.0;
    if (motionScale > 0.5) {
      vec3 fromCenter = pos - uCenter;
      float distFromCenter = length(fromCenter);
      vec3 radialDir = distFromCenter > 1e-4 ? fromCenter / distFromCenter : vec3(0.0, 1.0, 0.0);

      float beatCycle = mod(uHeartbeatClock, 10.0);
      float beat1 = exp(-pow((beatCycle - 0.35) / 0.18, 2.0));
      float beat2 = 0.45 * exp(-pow((beatCycle - 0.72) / 0.22, 2.0));
      float wave = (beat1 + beat2) * smoothstep(1.3, 0.08, abs(distFromCenter - beatCycle * 1.1));
      pos += radialDir * (wave * 0.015);
      pulseGlow = wave * 0.35;
    }

    // Clean, rich Gaussian stardust wake on cursor hover (no hard circular cutout)
    float hoverGlow = 0.0;
    if (uMouseStrength > 0.005) {
      vec3 toPt = pos - uRayOrigin;
      float proj = max(dot(toPt, uRayDir), 0.0);
      vec3 closestOnRay = uRayOrigin + uRayDir * proj;
      vec3 radialVec = pos - closestOnRay;
      float rayDist = length(radialVec);
      float sigma = max(0.04, uBrushRadius * 0.55);
      float influence = exp(-(rayDist * rayDist) / (2.0 * sigma * sigma)) * uMouseStrength;

      if (influence > 0.002) {
        vec3 pushDir = rayDist > 1e-4 ? radialVec / rayDist : vec3(0.0, 1.0, 0.0);
        vec3 swirlDir = normalize(cross(uRayDir, pushDir) + vec3(1e-5, 0.0, 0.0));
        vec3 scatter = vec3(
          sin(aSeed * 47.12 + uTime * 4.2),
          cos(aSeed * 31.41 + uTime * 3.6),
          sin(aSeed * 59.69 - uTime * 3.9)
        ) * 0.042;
        pos += (pushDir * (uRepelStrength * 0.42) + swirlDir * (uRepelStrength * 0.30) + scatter * motionScale) * influence;
        hoverGlow = influence;
      }
    }

    // Completion dissolve expansion
    if (uDissolving > 0.5) {
      vec3 fromCenter = pos - uCenter;
      float d = length(fromCenter);
      vec3 radialDir = d > 1e-4 ? fromCenter / d : vec3(0.0, 1.0, 0.0);
      pos += radialDir * ((1.0 - uFade) * 0.12);
    }

    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    float sizeVaried = mix(0.68, 1.45, aSeed * aSeed);
    float boost = 1.0 + hoverGlow * 0.35 + pulseGlow * 0.25;
    float perspectiveSize = (uPointSize * sizeVaried * boost * uPixelRatio) / max(0.35, -mvPosition.z);
    gl_PointSize = clamp(perspectiveSize, 1.0 * uPixelRatio, 5.2 * uPixelRatio);

    vColor = aColor;
    vHoverGlow = hoverGlow;
    vPulseGlow = pulseGlow;
    vSeed = aSeed;
    vAlpha = mix(0.58, 0.96, fract(aSeed * 13.37)) * uFade;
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

    // Crisp pinpoint core with soft anti-aliased edge
    float core = smoothstep(0.5, 0.08, dist);
    float radialGlow = exp(-dist * dist * 12.0);
    float shape = mix(core, radialGlow, 0.35);

    float shimmer = uReducedMotion > 0.5
      ? 1.0
      : 0.84 + 0.16 * sin(uTime * 2.2 + vSeed * 94.247);

    // Subtle warm gold highlight on cursor stardust wake & rare pulse
    vec3 brandHighlight = vec3(1.0, 0.88, 0.42);
    vec3 finalColor = mix(vColor, brandHighlight, clamp(vHoverGlow * 0.48 + vPulseGlow * 0.25, 0.0, 0.65));
    float intensity = shimmer * (1.0 + vHoverGlow * 0.45 + vPulseGlow * 0.35);

    float alpha = clamp(shape * vAlpha * intensity, 0.0, 0.92);
    if (alpha < 0.01) discard;

    gl_FragColor = vec4(clamp(finalColor * intensity, 0.0, 1.0), alpha);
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
  private logoUploaded = false;
  private stageTime = 0;
  private heartbeatClock = 0;
  private fadeProgress = 1;
  private activeJobId: string | null = null;
  private isDisposed = false;

  constructor(scene: THREE.Scene, qualityTier: QualityTier) {
    this.scene = scene;
    this.maxParticles = PARTICLE_BUDGET_BY_TIER[qualityTier] ?? PARTICLE_BUDGET_BY_TIER.medium;

    this.geometry = new THREE.BufferGeometry();
    const zeros = new Float32Array(this.maxParticles * 3);
    const colors = new Float32Array(this.maxParticles * 3).fill(0.92);
    const seeds = new Float32Array(this.maxParticles);
    for (let i = 0; i < this.maxParticles; i++) {
      seeds[i] = ((i * 2654435761) >>> 0) / 4294967296;
    }

    this.geometry.setAttribute('position', new THREE.BufferAttribute(zeros, 3));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    this.geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    // Large bounding sphere prevents premature frustum culling during GPU pulse
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 4.0);

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uFade: { value: 0 },
        uDissolving: { value: 0 },
        uHeartbeatClock: { value: 0 },
        uRayOrigin: { value: new THREE.Vector3(0, 1, 5) },
        uRayDir: { value: new THREE.Vector3(0, 0, -1) },
        uMouseStrength: { value: 0 },
        uBrushRadius: { value: 0.24 },
        uRepelStrength: { value: 0.085 },
        uPointSize: { value: 5.4 },
        uPixelRatio: { value: dpr },
        uReducedMotion: { value: 0 },
        uCenter: { value: new THREE.Vector3(0, 1.0, 0) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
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

  isActive(): boolean {
    return isPointCloudStageVisible(this.state.phase);
  }

  shouldHideSolidMesh(): boolean {
    return shouldHideSolidMeshForPreview(this.state.phase);
  }

  isOrbitAllowed(): boolean {
    return this.state.phase !== 'logo_intro';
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

  private uploadLogoCloud(cloud: SampledPointCloud): void {
    if (this.isDisposed || this.logoUploaded) return;

    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.geometry.getAttribute('aColor') as THREE.BufferAttribute;
    (posAttr.array as Float32Array).set(cloud.positions);
    (colAttr.array as Float32Array).set(cloud.colors);
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    this.logoUploaded = true;
  }

  startGeneration(jobId: string | null): void {
    const prevPhase = this.state.phase;
    if (this.activeJobId !== jobId && prevPhase !== 'inactive') {
      this.state = INITIAL_POINT_CLOUD_PREVIEW_STATE;
    }
    this.activeJobId = jobId;

    const next = reducePointCloudPreviewState(this.state, { type: 'JOB_STARTED' });
    if (next === this.state && prevPhase !== 'inactive') return;

    this.state = next;
    this.stageTime = 0;
    this.heartbeatClock = 2.0;
    this.fadeProgress = 0;
    this.points.visible = true;
    this.material.uniforms.uDissolving.value = 0.0;
    this.material.uniforms.uFade.value = 0.0;

    if (!this.logoUploaded) {
      void this.ensureLogoCloud().then((cloud) => {
        if (this.isDisposed || this.state.phase !== 'logo_intro') return;
        this.uploadLogoCloud(cloud);
      });
    }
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

    this.material.uniforms.uDissolving.value = 1.0;
    this.fadeProgress = 1.0;
    this.targetMouseStrength = 0;
  }

  stop(): void {
    this.state = reducePointCloudPreviewState(this.state, { type: 'JOB_ENDED' });
    this.activeJobId = null;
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

    // Smooth pointer ray & strength damping only while pointer wake is active
    if (this.currentMouseStrength > 0.001 || this.targetMouseStrength > 0.001) {
      const mouseAlpha = Math.min(1, dt * 10);
      this.currentMouseStrength += (this.targetMouseStrength - this.currentMouseStrength) * mouseAlpha;
      if (this.currentMouseStrength <= 0.001 && this.targetMouseStrength === 0) {
        this.currentMouseStrength = 0;
      } else {
        const rayAlpha = Math.min(1, dt * 18);
        this.currentRayOrigin.lerp(this.targetRayOrigin, rayAlpha);
        this.currentRayDir.lerp(this.targetRayDir, rayAlpha).normalize();
        this.material.uniforms.uRayOrigin.value.copy(this.currentRayOrigin);
        this.material.uniforms.uRayDir.value.copy(this.currentRayDir);
      }
      this.material.uniforms.uMouseStrength.value = this.currentMouseStrength;
    }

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

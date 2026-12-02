import * as THREE from 'three';

export interface SampledPointCloud {
  positions: Float32Array;
  colors: Float32Array;
  count: number;
}

const FMPC_MAGIC = 0x43504d46; // 'FMPC' little-endian
const FMPC_HEADER_BYTES = 16;
const FMPC_MAX_POINTS = 250_000;
const WORLD_CENTER_Y = 1.0;

/** Deterministic PRNG (Mulberry32) so particle layouts do not flicker across frames or reloads. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normalize raw XYZ coordinates into MeshViewer's ground-centered 2.0-unit bounding box. */
export function normalizePointsToViewerFrame(rawPositions: Float32Array): Float32Array {
  const count = Math.floor(rawPositions.length / 3);
  if (count === 0) return rawPositions;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = rawPositions[i * 3];
    const y = rawPositions[i * 3 + 1];
    const z = rawPositions[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  if (!Number.isFinite(minX)) return rawPositions;

  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;
  const maxDim = Math.max(sizeX, sizeY, sizeZ);
  const scale = maxDim > 1e-6 ? 2.0 / maxDim : 1.0;
  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;
  const yOffset = (sizeY * scale) * 0.5;

  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = rawPositions[i * 3];
    const y = rawPositions[i * 3 + 1];
    const z = rawPositions[i * 3 + 2];
    out[i * 3] = Number.isFinite(x) ? (x - centerX) * scale : 0;
    out[i * 3 + 1] = Number.isFinite(y) ? (y - centerY) * scale + yOffset : WORLD_CENTER_Y;
    out[i * 3 + 2] = Number.isFinite(z) ? (z - centerZ) * scale : 0;
  }
  return out;
}

/** Resample or deterministically repeat points so GPU attribute count stays fixed across morphs. */
export function resamplePointCloud(
  positions: Float32Array,
  colors: Float32Array | null,
  targetCount: number,
  seed = 1337,
): SampledPointCloud {
  const srcCount = Math.floor(positions.length / 3);
  const outPositions = new Float32Array(targetCount * 3);
  const outColors = new Float32Array(targetCount * 3);

  if (srcCount === 0) {
    outColors.fill(0.95);
    return { positions: outPositions, colors: outColors, count: targetCount };
  }

  const rng = createRng(seed);
  if (srcCount >= targetCount) {
    // Stratified step + small jitter keeps full silhouette coverage without clustering
    const step = srcCount / targetCount;
    for (let i = 0; i < targetCount; i++) {
      const idx = Math.min(srcCount - 1, Math.floor((i + rng() * 0.85) * step));
      outPositions[i * 3] = positions[idx * 3];
      outPositions[i * 3 + 1] = positions[idx * 3 + 1];
      outPositions[i * 3 + 2] = positions[idx * 3 + 2];
      if (colors && colors.length >= (idx + 1) * 3) {
        outColors[i * 3] = colors[idx * 3];
        outColors[i * 3 + 1] = colors[idx * 3 + 1];
        outColors[i * 3 + 2] = colors[idx * 3 + 2];
      } else {
        outColors[i * 3] = 0.94;
        outColors[i * 3 + 1] = 0.95;
        outColors[i * 3 + 2] = 0.98;
      }
    }
  } else {
    for (let i = 0; i < targetCount; i++) {
      const idx = i < srcCount ? i : Math.floor(rng() * srcCount);
      const jitter = i < srcCount ? 0 : 0.0025;
      outPositions[i * 3] = positions[idx * 3] + (rng() - 0.5) * jitter;
      outPositions[i * 3 + 1] = positions[idx * 3 + 1] + (rng() - 0.5) * jitter;
      outPositions[i * 3 + 2] = positions[idx * 3 + 2] + (rng() - 0.5) * jitter;
      if (colors && colors.length >= (idx + 1) * 3) {
        outColors[i * 3] = colors[idx * 3];
        outColors[i * 3 + 1] = colors[idx * 3 + 1];
        outColors[i * 3 + 2] = colors[idx * 3 + 2];
      } else {
        outColors[i * 3] = 0.94;
        outColors[i * 3 + 1] = 0.95;
        outColors[i * 3 + 2] = 0.98;
      }
    }
  }

  return { positions: outPositions, colors: outColors, count: targetCount };
}

/**
 * Sample ForMesh3D logo RGBA pixels into contour-weighted 3D particles.
 * Smooths 3x3 alpha to suppress jagged icon background-knockout artifacts and
 * weights perimeter pixels higher than interior fill for the luminous edge look.
 */
export function sampleLogoParticlesFromRGBA(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  targetCount: number,
): SampledPointCloud {
  if (width < 3 || height < 3 || rgba.length < width * height * 4) {
    return createFallbackCubeLogoParticles(targetCount);
  }

  const alphaSmooth = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      let sum = 0;
      let opaqueNeighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const a = rgba[((y + dy) * width + (x + dx)) * 4 + 3] / 255;
          sum += a;
          if (a > 0.35) opaqueNeighbors++;
        }
      }
      // Require >= 4 solid neighbors to filter isolated serrated knockout specks
      alphaSmooth[y * width + x] = opaqueNeighbors >= 4 ? sum / 9 : 0;
    }
  }

  const edgeCoords: number[] = [];
  const fillCoords: number[] = [];
  const edgeColors: number[] = [];
  const fillColors: number[] = [];

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const a = alphaSmooth[idx];
      if (a < 0.32) continue;

      const gx = alphaSmooth[idx + 1] - alphaSmooth[idx - 1];
      const gy = alphaSmooth[idx + width] - alphaSmooth[idx - width];
      const grad = Math.hypot(gx, gy);

      const pIdx = idx * 4;
      const r = rgba[pIdx] / 255;
      const g = rgba[pIdx + 1] / 255;
      const b = rgba[pIdx + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

      // Luminous studio tint: crisp silver-white base with subtle gold/violet brand glow
      const tintR = 0.86 + 0.14 * r;
      const tintG = 0.86 + 0.10 * g;
      const tintB = 0.90 + 0.10 * b;

      const nx = (x / width - 0.5) * 1.75;
      const ny = -(y / height - 0.5) * 1.75 + WORLD_CENTER_Y;
      const nz = (lum - 0.45) * 0.12;

      if (grad > 0.18) {
        edgeCoords.push(nx, ny, nz);
        edgeColors.push(Math.min(1, tintR + 0.08), Math.min(1, tintG + 0.07), Math.min(1, tintB + 0.05));
      } else {
        fillCoords.push(nx, ny, nz);
        fillColors.push(tintR * 0.85, tintG * 0.85, tintB * 0.88);
      }
    }
  }

  if (edgeCoords.length === 0 && fillCoords.length === 0) {
    return createFallbackCubeLogoParticles(targetCount);
  }

  const edgeTarget = Math.min(Math.round(targetCount * 0.58), targetCount);
  const fillTarget = targetCount - edgeTarget;

  const edgeSample = resamplePointCloud(
    new Float32Array(edgeCoords.length > 0 ? edgeCoords : fillCoords),
    new Float32Array(edgeColors.length > 0 ? edgeColors : fillColors),
    edgeTarget,
    4201,
  );
  const fillSample = resamplePointCloud(
    new Float32Array(fillCoords.length > 0 ? fillCoords : edgeCoords),
    new Float32Array(fillColors.length > 0 ? fillColors : edgeColors),
    fillTarget,
    9001,
  );

  const positions = new Float32Array(targetCount * 3);
  const colors = new Float32Array(targetCount * 3);
  const rng = createRng(7717);

  positions.set(edgeSample.positions, 0);
  colors.set(edgeSample.colors, 0);
  positions.set(fillSample.positions, edgeTarget * 3);
  colors.set(fillSample.colors, edgeTarget * 3);

  // Extrude logo into a genuine 3D volumetric slab (front/back faces + dense contour side walls)
  const halfDepth = 0.24;
  const tiltY = -0.22;
  const tiltX = 0.12;
  const cy = Math.cos(tiltY), sy = Math.sin(tiltY);
  const cx = Math.cos(tiltX), sx = Math.sin(tiltX);

  for (let i = 0; i < targetCount; i++) {
    const isEdge = i < edgeTarget;
    let x = positions[i * 3];
    let y = positions[i * 3 + 1] - WORLD_CENTER_Y;
    let z = positions[i * 3 + 2];

    if (isEdge) {
      // Contour particles span the full 3D side walls from front to back
      z = (rng() * 2 - 1) * halfDepth;
    } else {
      // Interior particles populate front face, back face, and subtle core volume
      const layer = rng();
      if (layer < 0.45) z = halfDepth * (0.85 + rng() * 0.15);
      else if (layer < 0.72) z = -halfDepth * (0.85 + rng() * 0.15);
      else z = (rng() * 2 - 1) * halfDepth * 0.8;
    }

    // Subtle 3D perspective tilt so extruded depth is immediately visible
    const rx = x * cy - z * sy;
    const rz1 = x * sy + z * cy;
    const ry = y * cx - rz1 * sx;
    const rz = y * sx + rz1 * cx;

    positions[i * 3] = rx;
    positions[i * 3 + 1] = ry + WORLD_CENTER_Y;
    positions[i * 3 + 2] = rz;

    // Depth-cue brightness: front particles brighter, back particles subtly dimmer for 3D legibility
    const depthFactor = 0.62 + 0.38 * ((rz + halfDepth) / (2 * halfDepth));
    colors[i * 3] *= depthFactor;
    colors[i * 3 + 1] *= depthFactor;
    colors[i * 3 + 2] *= depthFactor;
  }

  return { positions, colors, count: targetCount };
}

/** Clean geometric isometric cube fallback if the logo PNG fails to decode. */
export function createFallbackCubeLogoParticles(targetCount: number): SampledPointCloud {
  const rng = createRng(5150);
  const positions = new Float32Array(targetCount * 3);
  const colors = new Float32Array(targetCount * 3);
  const half = 0.58;

  for (let i = 0; i < targetCount; i++) {
    const edgeMode = rng() < 0.65;
    let x = 0, y = 0, z = 0;
    if (edgeMode) {
      const axis = Math.floor(rng() * 3);
      const s1 = rng() < 0.5 ? -half : half;
      const s2 = rng() < 0.5 ? -half : half;
      const t = (rng() * 2 - 1) * half;
      x = axis === 0 ? t : s1;
      y = axis === 1 ? t : axis === 0 ? s1 : s2;
      z = axis === 2 ? t : s2;
    } else {
      const face = Math.floor(rng() * 6);
      const u = (rng() * 2 - 1) * half;
      const v = (rng() * 2 - 1) * half;
      const s = face % 2 === 0 ? half : -half;
      if (face < 2) { x = s; y = u; z = v; }
      else if (face < 4) { x = u; y = s; z = v; }
      else { x = u; y = v; z = s; }
    }
    // Isometric tilt
    const rx = x * 0.866 - z * 0.5;
    const rz = x * 0.5 + z * 0.866;
    const ry = y * 0.88 - rz * 0.35;
    positions[i * 3] = rx;
    positions[i * 3 + 1] = ry + WORLD_CENTER_Y;
    positions[i * 3 + 2] = rz * 0.88;
    colors[i * 3] = 0.96;
    colors[i * 3 + 1] = 0.94;
    colors[i * 3 + 2] = 0.88;
  }

  return { positions, colors, count: targetCount };
}

/** Load ForMesh3D logo PNG into an offscreen canvas and sample contour-weighted particles. */
export async function loadForMeshLogoParticles(
  targetCount: number,
  logoUrl = '/icons/icon-256.png',
): Promise<SampledPointCloud> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return createFallbackCubeLogoParticles(targetCount);
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Failed to load logo image: ${logoUrl}`));
      el.src = logoUrl;
    });

    const maxDim = 160;
    const scale = Math.min(maxDim / Math.max(1, img.width), maxDim / Math.max(1, img.height));
    const width = Math.max(8, Math.floor(img.width * scale));
    const height = Math.max(8, Math.floor(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return createFallbackCubeLogoParticles(targetCount);

    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    return sampleLogoParticlesFromRGBA(imageData.data, width, height, targetCount);
  } catch {
    return createFallbackCubeLogoParticles(targetCount);
  }
}

/**
 * Parse bounded FMPC binary point-cloud preview buffer emitted by backend.
 * Layout (little-endian):
 *   magic='FMPC' (u32), version=1 (u16), flags (u16; bit0=hasRgb), pointCount (u32), reserved (u32)
 *   xyz: float32[pointCount * 3]
 *   rgb (optional): uint8[pointCount * 3]
 */
export function parseFmpcPointCloud(buffer: ArrayBuffer, targetCount: number): SampledPointCloud {
  if (buffer.byteLength < FMPC_HEADER_BYTES) {
    throw new Error('FMPC buffer shorter than 16-byte header');
  }
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== FMPC_MAGIC) {
    throw new Error(`Invalid FMPC magic: 0x${magic.toString(16)}`);
  }
  const version = view.getUint16(4, true);
  if (version !== 1) {
    throw new Error(`Unsupported FMPC version: ${version}`);
  }
  const flags = view.getUint16(6, true);
  const pointCount = view.getUint32(8, true);
  if (pointCount === 0 || pointCount > FMPC_MAX_POINTS) {
    throw new Error(`Invalid FMPC pointCount: ${pointCount}`);
  }

  const hasRgb = (flags & 1) !== 0;
  const xyzBytes = pointCount * 3 * 4;
  const rgbBytes = hasRgb ? pointCount * 3 : 0;
  const expectedBytes = FMPC_HEADER_BYTES + xyzBytes + rgbBytes;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(`Truncated FMPC payload: expected ${expectedBytes} bytes, got ${buffer.byteLength}`);
  }

  const rawXyz = new Float32Array(buffer, FMPC_HEADER_BYTES, pointCount * 3);
  const normalizedXyz = normalizePointsToViewerFrame(rawXyz);

  let colors: Float32Array | null = null;
  if (hasRgb) {
    const rawRgb = new Uint8Array(buffer, FMPC_HEADER_BYTES + xyzBytes, pointCount * 3);
    colors = new Float32Array(pointCount * 3);
    for (let i = 0; i < rawRgb.length; i++) {
      // Blend subject color toward luminous silver-white so dark areas stay legible
      colors[i] = 0.55 + (rawRgb[i] / 255) * 0.45;
    }
  }

  return resamplePointCloud(normalizedXyz, colors, targetCount, pointCount + 97);
}

/**
 * Sample surface points from an existing Three.js Object3D (used on specialist tool pages
 * where the source mesh is already loaded, normalized into MeshViewer's 2.0-unit frame).
 */
export function samplePointCloudFromObject3D(
  object: THREE.Object3D,
  targetCount: number,
): SampledPointCloud | null {
  const triangles: Array<{
    ax: number; ay: number; az: number;
    bx: number; by: number; bz: number;
    cx: number; cy: number; cz: number;
    area: number;
  }> = [];

  object.updateMatrixWorld(true);
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const cross = new THREE.Vector3();

  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.geometry) return;
    const posAttr = child.geometry.attributes?.position;
    if (!posAttr || posAttr.count < 3) return;
    const index = child.geometry.index;
    const triTotal = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
    // Stride large meshes so sampling completes in a few milliseconds
    const stride = Math.max(1, Math.floor(triTotal / 40_000));

    for (let t = 0; t < triTotal; t += stride) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      va.fromBufferAttribute(posAttr, i0).applyMatrix4(child.matrixWorld);
      vb.fromBufferAttribute(posAttr, i1).applyMatrix4(child.matrixWorld);
      vc.fromBufferAttribute(posAttr, i2).applyMatrix4(child.matrixWorld);

      ab.subVectors(vb, va);
      ac.subVectors(vc, va);
      cross.crossVectors(ab, ac);
      const area = cross.length() * 0.5;
      if (area <= 1e-10 || !Number.isFinite(area)) continue;

      triangles.push({
        ax: va.x, ay: va.y, az: va.z,
        bx: vb.x, by: vb.y, bz: vb.z,
        cx: vc.x, cy: vc.y, cz: vc.z,
        area,
      });
    }
  });

  if (triangles.length === 0) return null;

  const cdf = new Float64Array(triangles.length);
  let totalArea = 0;
  for (let i = 0; i < triangles.length; i++) {
    totalArea += triangles[i].area;
    cdf[i] = totalArea;
  }
  if (totalArea <= 1e-10) return null;

  const rawPositions = new Float32Array(targetCount * 3);
  const colors = new Float32Array(targetCount * 3);
  const rng = createRng(2026);

  for (let i = 0; i < targetCount; i++) {
    const r = rng() * totalArea;
    let lo = 0;
    let hi = triangles.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cdf[mid] < r) lo = mid + 1;
      else hi = mid;
    }
    const tri = triangles[lo];
    let r1 = Math.sqrt(rng());
    let r2 = rng();
    const w0 = 1 - r1;
    const w1 = r1 * (1 - r2);
    const w2 = r1 * r2;

    rawPositions[i * 3] = tri.ax * w0 + tri.bx * w1 + tri.cx * w2 + (rng() - 0.5) * 0.002;
    rawPositions[i * 3 + 1] = tri.ay * w0 + tri.by * w1 + tri.cy * w2 + (rng() - 0.5) * 0.002;
    rawPositions[i * 3 + 2] = tri.az * w0 + tri.bz * w1 + tri.cz * w2 + (rng() - 0.5) * 0.002;

    const lum = 0.84 + rng() * 0.16;
    colors[i * 3] = lum;
    colors[i * 3 + 1] = lum;
    colors[i * 3 + 2] = Math.min(1, lum + 0.04);
  }

  return {
    positions: normalizePointsToViewerFrame(rawPositions),
    colors,
    count: targetCount,
  };
}

export interface SampledPointCloud {
  positions: Float32Array;
  colors: Float32Array;
  count: number;
}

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

/** Resample or deterministically repeat points to match the fixed GPU particle budget. */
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

      // Bright crisp white-silver studio tint so logo points read clearly on dark backdrop
      const tintR = 0.92 + 0.08 * r;
      const tintG = 0.92 + 0.08 * g;
      const tintB = 0.95 + 0.05 * b;

      const nx = (x / width - 0.5) * 1.75;
      const ny = -(y / height - 0.5) * 1.75 + WORLD_CENTER_Y;
      const nz = (lum - 0.45) * 0.12;

      if (grad > 0.18) {
        edgeCoords.push(nx, ny, nz);
        edgeColors.push(Math.min(1, tintR + 0.06), Math.min(1, tintG + 0.06), Math.min(1, tintB + 0.04));
      } else {
        fillCoords.push(nx, ny, nz);
        fillColors.push(tintR * 0.94, tintG * 0.94, tintB * 0.96);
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

  // Extrude logo straight in the center with genuine 3D depth (front/back faces + contour walls)
  const halfDepth = 0.18;

  for (let i = 0; i < targetCount; i++) {
    const isEdge = i < edgeTarget;
    const x = positions[i * 3];
    const y = positions[i * 3 + 1] - WORLD_CENTER_Y;
    let z = positions[i * 3 + 2];

    if (isEdge) {
      // Contour particles span the full 3D side walls from front to back
      z = (rng() * 2 - 1) * halfDepth;
    } else {
      // Interior particles populate front face, back face, and subtle core volume
      const layer = rng();
      if (layer < 0.48) z = halfDepth * (0.85 + rng() * 0.15);
      else if (layer < 0.74) z = -halfDepth * (0.85 + rng() * 0.15);
      else z = (rng() * 2 - 1) * halfDepth * 0.8;
    }

    positions[i * 3] = x;
    positions[i * 3 + 1] = y + WORLD_CENTER_Y;
    positions[i * 3 + 2] = z;

    // Depth-cue brightness: front particles brighter, back particles subtly softer
    const depthFactor = 0.78 + 0.22 * ((z + halfDepth) / (2 * halfDepth));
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
    let x = 0;
    let y = 0;
    let z = 0;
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

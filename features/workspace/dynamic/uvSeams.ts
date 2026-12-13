import * as THREE from 'three';

const seamCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/**
 * Build line segments for real UV seams: edges where adjacent faces disagree on
 * UVs, plus boundary edges (whose vertices are split in the UV layout).
 * Non-null results are cached per geometry because the toggle can be flipped repeatedly.
 */
export function clearUVSeamGeometryCache(geometry: THREE.BufferGeometry): void {
  seamCache.delete(geometry);
}

export function buildUVSeamGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const cached = seamCache.get(geometry);
  if (cached) return cached;

  const pos = geometry.attributes.position as THREE.BufferAttribute | undefined;
  const uv = (geometry.attributes.uv ||
    geometry.attributes.uv_0 ||
    geometry.attributes.texcoord_0 ||
    geometry.attributes.uv2) as THREE.BufferAttribute | undefined;
  if (!pos || !uv) return null;

  const index = geometry.index as THREE.BufferAttribute | null;
  const triCount = Math.floor((index ? index.count : pos.count) / 3);
  // Synchronous CPU work; skip meshes dense enough to freeze the main thread.
  if (triCount > 150_000) return null;

  type EdgeRecord = { count: number; uvLo: [number, number]; uvHi: [number, number]; seam: boolean };
  const edges = new Map<string, EdgeRecord>();
  const uvEps = 1e-4;

  const posKey = (i: number) =>
    `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
  const readUV = (i: number): [number, number] => [uv.getX(i), uv.getY(i)];
  const differs = (a: [number, number], b: [number, number]) =>
    Math.abs(a[0] - b[0]) > uvEps || Math.abs(a[1] - b[1]) > uvEps;

  const addEdge = (a: number, b: number) => {
    const ka = posKey(a);
    const kb = posKey(b);
    const lo = ka <= kb ? a : b;
    const hi = ka <= kb ? b : a;
    const key = ka <= kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    const uvLo = readUV(lo);
    const uvHi = readUV(hi);
    const existing = edges.get(key);
    if (!existing) {
      edges.set(key, { count: 1, uvLo, uvHi, seam: false });
      return;
    }
    existing.count += 1;
    if (differs(existing.uvLo, uvLo) || differs(existing.uvHi, uvHi)) existing.seam = true;
  };

  const vertexAt = (offset: number) => (index ? index.getX(offset) : offset);
  for (let t = 0; t < triCount; t++) {
    const a = vertexAt(t * 3);
    const b = vertexAt(t * 3 + 1);
    const c = vertexAt(t * 3 + 2);
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }

  const positions: number[] = [];
  edges.forEach((edge, key) => {
    if (!edge.seam && edge.count > 1) return;
    const [ka, kb] = key.split('|');
    // Recover endpoints from the key's vertex order.
    const [ax, ay, az] = ka.split(',').map(Number);
    const [bx, by, bz] = kb.split(',').map(Number);
    positions.push(ax, ay, az, bx, by, bz);
  });

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  seamCache.set(geometry, geo);
  return geo;
}

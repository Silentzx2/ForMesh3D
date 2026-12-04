import * as THREE from 'three';
import type { ModelMeshStats } from '@/stores/useViewerStore';

const MAX_EDGE_STAT_FACES = 250_000;
const MAX_NON_INDEXED_EDGE_STAT_FACES = 80_000;

const scratchPosF32 = new Float32Array(3);
const scratchPosU32 = new Uint32Array(scratchPosF32.buffer);

function createNonIndexedVertexIndexLookup(maxVertices: number) {
  let cap = 64;
  const target = Math.max(64, maxVertices * 2);
  while (cap < target) cap <<= 1;
  const mask = cap - 1;
  const buckets = new Int32Array(cap).fill(-1);
  const uniqueBits = new Uint32Array(Math.max(1, maxVertices) * 3);
  let uniqueCount = 0;

  return (x: number, y: number, z: number): number => {
    scratchPosF32[0] = x === 0 ? 0 : x;
    scratchPosF32[1] = y === 0 ? 0 : y;
    scratchPosF32[2] = z === 0 ? 0 : z;
    const u0 = scratchPosU32[0];
    const u1 = scratchPosU32[1];
    const u2 = scratchPosU32[2];

    const h =
      Math.imul(u0 ^ 0x9e3779b1, 0x85ebca77) ^
      Math.imul(u1 ^ 0xc2b2ae3d, 0x27d4eb2f) ^
      Math.imul(u2, 0x165667b1);
    let slot = (h >>> 0) & mask;

    while (buckets[slot] !== -1) {
      const idx = buckets[slot];
      const base = idx * 3;
      if (uniqueBits[base] === u0 && uniqueBits[base + 1] === u1 && uniqueBits[base + 2] === u2) {
        return idx;
      }
      slot = (slot + 1) & mask;
    }

    const idx = uniqueCount++;
    const base = idx * 3;
    uniqueBits[base] = u0;
    uniqueBits[base + 1] = u1;
    uniqueBits[base + 2] = u2;
    buckets[slot] = idx;
    return idx;
  };
}

function countUniqueGeometryEdges(geometry: THREE.BufferGeometry): number | null {
  const position = geometry.getAttribute('position');
  if (!position) return null;

  const index = geometry.getIndex();
  const elementCount = index?.count ?? position.count;
  const drawStart = Math.min(geometry.drawRange.start, elementCount);
  const drawCount = Number.isFinite(geometry.drawRange.count)
    ? Math.min(geometry.drawRange.count, elementCount - drawStart)
    : elementCount - drawStart;
  const faceCount = Math.floor(drawCount / 3);
  if (faceCount > (index ? MAX_EDGE_STAT_FACES : MAX_NON_INDEXED_EDGE_STAT_FACES)) return null;

  const stride = position.count + 1;
  if (!Number.isSafeInteger(position.count * stride)) return null;

  const resolveNonIndexed = index ? null : createNonIndexedVertexIndexLookup(drawCount);
  const edges = new Set<number>();

  const vertexId = (elementOffset: number): number => {
    if (index) return index.getX(elementOffset);
    return resolveNonIndexed!(
      position.getX(elementOffset),
      position.getY(elementOffset),
      position.getZ(elementOffset),
    );
  };

  const addEdge = (first: number, second: number) => {
    const low = Math.min(first, second);
    const high = Math.max(first, second);
    edges.add(low * stride + high);
  };

  const end = drawStart + drawCount;
  for (let offset = drawStart; offset + 2 < end; offset += 3) {
    const a = vertexId(offset);
    const b = vertexId(offset + 1);
    const c = vertexId(offset + 2);
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }

  return edges.size;
}

/**
 * Counts triangles in one geometry from its index array, or position
 * component count / 3 when the geometry is non-indexed.
 */
export function countGeometryTriangles(geometry: THREE.BufferGeometry): number {
  const position = geometry.getAttribute('position');
  if (!position) return 0;
  return Math.floor((geometry.getIndex()?.count ?? position.count) / 3);
}

/**
 * Read mesh statistics from the loaded Three.js scene before MeshViewer
 * recenters/scales it for presentation.
 */
export function collectMeshStats(
  object: THREE.Object3D,
  bounds: THREE.Box3 = new THREE.Box3().setFromObject(object),
): ModelMeshStats | null {
  const geometryInstances = new Map<THREE.BufferGeometry, number>();
  const materials = new Set<THREE.Material>();

  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;

    const instanceCount = child instanceof THREE.InstancedMesh ? child.count : 1;
    geometryInstances.set(
      child.geometry,
      (geometryInstances.get(child.geometry) ?? 0) + instanceCount,
    );

    const meshMaterials = Array.isArray(child.material) ? child.material : [child.material];
    meshMaterials.forEach((material) => {
      if (material) materials.add(material);
    });
  });

  if (geometryInstances.size === 0) return null;

  let vertices = 0;
  let triangles = 0;
  let totalFaces = 0;

  for (const [geometry, instances] of geometryInstances) {
    const position = geometry.getAttribute('position');
    if (!position || instances <= 0) continue;

    const faces = countGeometryTriangles(geometry);
    vertices += position.count * instances;
    triangles += faces * instances;
    totalFaces += faces * instances;
  }

  if (vertices === 0 && triangles === 0) return null;

  let edges: number | undefined;
  // ponytail: cap edge enumeration at 250K faces to bound UI-thread work and memory;
  // move this metric to a worker/native mesh-stat path if larger exact counts are required.
  if (totalFaces <= MAX_EDGE_STAT_FACES) {
    let edgeTotal = 0;
    let allEdgesAvailable = true;

    for (const [geometry, instances] of geometryInstances) {
      const geometryEdges = countUniqueGeometryEdges(geometry);
      if (geometryEdges === null) {
        allEdgesAvailable = false;
        break;
      }
      edgeTotal += geometryEdges * instances;
    }

    if (allEdgesAvailable) edges = edgeTotal;
  }

  const dimensions = bounds.isEmpty()
    ? new THREE.Vector3()
    : bounds.getSize(new THREE.Vector3());

  return {
    vertices,
    triangles,
    dimensions: { x: dimensions.x, y: dimensions.y, z: dimensions.z },
    ...(edges !== undefined ? { edges } : {}),
    materials: materials.size,
  };
}

import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { PLYExporter } from 'three/examples/jsm/exporters/PLYExporter.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { RigBone } from '@/stores/useRigStore';
import { buildExportBoneNameMap, type RigNamingPreset } from '../rig/skinWeights';

export type ClientSupportedExportFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'ply';

function isViewportOnlyNode(node: THREE.Object3D): boolean {
  return (
    node.name === '__rigging_skeleton_helper' ||
    node.name === '__preview_skeleton_helper' ||
    Boolean(node.userData?.__isSeamLine) ||
    Boolean(node.userData?.__isWireframeOverlay)
  );
}

export function cloneObjectForExport(object: THREE.Object3D): THREE.Object3D {
  // SkeletonUtils keeps SkinnedMesh bindings intact; Object3D.clone alone can
  // leave cloned meshes pointing at the original skeleton.
  const clone = cloneSkeleton(object);
  const sourceNodes: THREE.Object3D[] = [];
  const cloneNodes: THREE.Object3D[] = [];
  object.traverse((node) => sourceNodes.push(node));
  clone.traverse((node) => cloneNodes.push(node));

  const toRemove: THREE.Object3D[] = [];
  cloneNodes.forEach((node, index) => {
    const source = sourceNodes[index];
    if (!source) return;

    if (isViewportOnlyNode(source)) {
      toRemove.push(node);
      return;
    }

    if (source instanceof THREE.Mesh && node instanceof THREE.Mesh) {
      const originalMaterial = source.userData?.__hoverOriginalMaterial || source.userData?.__originalMaterial;
      if (
        originalMaterial instanceof THREE.Material ||
        (Array.isArray(originalMaterial) && originalMaterial.every((material) => material instanceof THREE.Material))
      ) {
        node.material = originalMaterial;
      }
      // Object3D cloning JSON-serializes userData, so read Vector3 references
      // from the source object rather than from the clone's plain-object copy.
      if (source.userData?.__origPos instanceof THREE.Vector3) {
        node.position.copy(source.userData.__origPos);
      }
    }

    // These are viewer/runtime bookkeeping fields, not asset metadata.
    [
      '__hoverOriginalMaterial',
      '__originalMaterial',
      '__origPos',
      '__explodeDir',
      '__explodeRadius',
      '__explodeInitialized',
      '__restRot',
      '__isWireframeOverlay',
      '__isSeamLine',
      '__rigId',
    ].forEach((key) => delete node.userData[key]);
  });

  toRemove.forEach((node) => node.parent?.remove(node));
  clone.updateMatrixWorld(true);
  return clone;
}

/**
 * Exports a Three.js Object3D into a binary or text Blob directly in the browser.
 */
export async function exportThreeObject(
  object: THREE.Object3D,
  format: ClientSupportedExportFormat
): Promise<Blob> {
  const normFormat = format.toLowerCase() as ClientSupportedExportFormat;
  const exportTarget = cloneObjectForExport(object);

  switch (normFormat) {
    case 'glb': {
      const exporter = new GLTFExporter();
      const gltf = await exporter.parseAsync(exportTarget, { binary: true });
      if (gltf instanceof ArrayBuffer) {
        return new Blob([gltf], { type: 'model/gltf-binary' });
      }
      throw new Error('GLTFExporter failed to generate binary GLB data');
    }

    case 'gltf': {
      const exporter = new GLTFExporter();
      const gltf = await exporter.parseAsync(exportTarget, { binary: false });
      const jsonStr = typeof gltf === 'string' ? gltf : JSON.stringify(gltf, null, 2);
      return new Blob([jsonStr], { type: 'application/json' });
    }

    case 'obj': {
      const exporter = new OBJExporter();
      const output = exporter.parse(exportTarget);
      return new Blob([output], { type: 'text/plain' });
    }

    case 'stl': {
      const exporter = new STLExporter();
      const output = exporter.parse(exportTarget, { binary: true });
      if (typeof output === 'string') {
        return new Blob([output], { type: 'text/plain' });
      }
      return new Blob([output], { type: 'application/octet-stream' });
    }

    case 'ply': {
      const exporter = new PLYExporter();
      return new Promise<Blob>((resolve, reject) => {
        try {
          let resolved = false;
          const doneHandler = (output: string | ArrayBuffer) => {
            if (resolved) return;
            resolved = true;
            if (output instanceof ArrayBuffer) {
              resolve(new Blob([output], { type: 'application/octet-stream' }));
            } else {
              resolve(new Blob([output], { type: 'text/plain' }));
            }
          };

          const direct = exporter.parse(exportTarget, doneHandler, { binary: true });
          if (direct && !resolved) {
            doneHandler(direct);
          }
        } catch (err) {
          reject(err);
        }
      });
    }

    default:
      throw new Error(`Unsupported client export format: ${format}`);
  }
}

/**
 * Triggers an instant browser download of a generated Blob.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Starts a backend download without buffering it in a Blob first: the hidden
 * iframe navigates to the URL and the browser streams the attachment to disk.
 */
export function startUrlDownload(url: string): void {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.src = url;
  document.body.appendChild(frame);
  // Keep the frame alive while the browser receives headers; downloads survive removal.
  setTimeout(() => frame.remove(), 10 * 60 * 1000);
}

/**
 * Combined helper: Exports a Three.js object and triggers browser download.
 */
export async function triggerClientExport(
  object: THREE.Object3D,
  format: ClientSupportedExportFormat,
  filename: string
): Promise<void> {
  const blob = await exportThreeObject(object, format);
  downloadBlob(blob, filename);
}

/**
 * Export a browser-rigged Three.js Object3D (skeleton + SkinnedMesh) to binary GLB,
 * applying the selected bone-naming preset on the cloned export graph only.
 */
export async function exportRiggedGlb(
  object: THREE.Object3D,
  bones: readonly Pick<RigBone, 'id' | 'name' | 'role'>[],
  preset: RigNamingPreset = 'custom',
): Promise<Blob> {
  const nameMapByName = buildExportBoneNameMap(bones, preset);
  const nameById = new Map<string, string>();
  for (const b of bones) {
    nameById.set(b.id, nameMapByName[b.name] ?? b.name);
  }

  const exportTarget = cloneObjectForExport(object);

  // traverse source and clone in parallel (both depth-first, same structure)
  // so each cloned bone can be renamed from its source's rigId
  const sourceBones: THREE.Bone[] = [];
  const cloneBones: THREE.Bone[] = [];
  object.traverse((node) => {
    if (node instanceof THREE.Bone) sourceBones.push(node);
  });
  exportTarget.traverse((node) => {
    if (node instanceof THREE.Bone) cloneBones.push(node);
  });
  for (let i = 0; i < Math.min(sourceBones.length, cloneBones.length); i += 1) {
    const sourceBone = sourceBones[i];
    const cloneBone = cloneBones[i];
    const rigId =
      typeof sourceBone.userData?.__rigId === 'string'
        ? sourceBone.userData.__rigId
        : undefined;
    if (rigId && nameById.has(rigId)) {
      cloneBone.name = nameById.get(rigId)!;
    } else if (nameMapByName[sourceBone.name]) {
      cloneBone.name = nameMapByName[sourceBone.name];
    }
  }

  exportTarget.updateMatrixWorld(true);

  const exporter = new GLTFExporter();
  const gltf = await exporter.parseAsync(exportTarget, { binary: true });
  if (gltf instanceof ArrayBuffer) {
    return new Blob([gltf], { type: 'model/gltf-binary' });
  }
  throw new Error('GLTFExporter failed to generate rigged GLB data.');
}

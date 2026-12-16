/**
 * GLB / glTF LOD inspection and attribute-preserving simplification engine.
 * Runs in a bounded Node worker subprocess using installed @gltf-transform/*
 * and meshoptimizer packages (MeshoptSimplifier.simplifyWithAttributes).
 */

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const { NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS } = require('@gltf-transform/extensions');
const {
  weldPrimitive,
  compactPrimitive,
  dequantizeAttributeArray,
  getPrimitiveVertexCount,
} = require('@gltf-transform/functions');
const { MeshoptSimplifier } = require('meshoptimizer');

const TRIANGLES = 4;
const TRIANGLE_STRIP = 5;
const TRIANGLE_FAN = 6;

const BLOCKED_EXTENSIONS = new Set([
  'KHR_mesh_primitive_restart',
]);

function createIO() {
  return new NodeIO().registerExtensions(ALL_EXTENSIONS);
}

function summarizeDocument(doc) {
  const root = doc.getRoot();
  const meshes = root.listMeshes();
  const materials = root.listMaterials();
  const textures = root.listTextures();
  const nodes = root.listNodes();
  const scenes = root.listScenes();
  const skins = root.listSkins();
  const animations = root.listAnimations();

  let primitiveCount = 0;
  let triangleCount = 0;
  let vertexCount = 0;
  let morphTargetCount = 0;
  let unsupportedDrawModes = 0;
  let hasSkinAttributes = false;
  const attributes = new Set();
  const materialAssignments = [];

  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      primitiveCount += 1;
      const mode = prim.getMode();
      if (mode !== TRIANGLES && mode !== TRIANGLE_STRIP && mode !== TRIANGLE_FAN) {
        unsupportedDrawModes += 1;
      }
      morphTargetCount += prim.listTargets().length;
      const renderVerts = getPrimitiveVertexCount(prim, 'render');
      const uploadVerts = getPrimitiveVertexCount(prim, 'upload');
      vertexCount += uploadVerts;
      if (mode === TRIANGLES) {
        triangleCount += Math.floor(renderVerts / 3);
      } else if ((mode === TRIANGLE_STRIP || mode === TRIANGLE_FAN) && renderVerts >= 3) {
        triangleCount += renderVerts - 2;
      }
      for (const sem of prim.listSemantics()) {
        attributes.add(sem);
        if (sem.startsWith('JOINTS_') || sem.startsWith('WEIGHTS_')) {
          hasSkinAttributes = true;
        }
      }
      const mat = prim.getMaterial();
      materialAssignments.push(mat ? mat.getName() || 'unnamed' : null);
    }
  }

  const nodeTransforms = nodes.map((n) => ({
    name: n.getName() || '',
    translation: n.getTranslation(),
    rotation: n.getRotation(),
    scale: n.getScale(),
    hasMesh: Boolean(n.getMesh()),
    childCount: n.listChildren().length,
  }));

  const textureRefs = textures.map((t) => ({
    name: t.getName() || '',
    mimeType: t.getMimeType(),
    uri: t.getURI() || '',
    byteLength: t.getImage() ? t.getImage().byteLength : 0,
  }));

  return {
    scene_count: scenes.length,
    node_count: nodes.length,
    mesh_count: meshes.length,
    primitive_count: primitiveCount,
    material_count: materials.length,
    texture_count: textures.length,
    skin_count: skins.length,
    animation_count: animations.length,
    morph_target_count: morphTargetCount,
    has_skin_attributes: hasSkinAttributes,
    unsupported_draw_modes: unsupportedDrawModes,
    triangle_count: triangleCount,
    vertex_count: vertexCount,
    attributes: [...attributes].sort(),
    material_assignments: materialAssignments,
    node_transforms: nodeTransforms,
    texture_refs: textureRefs,
  };
}

function validateExternalGltfSidecars(inputPath) {
  if (path.extname(inputPath).toLowerCase() !== '.gltf') return null;
  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf-8'));
  const baseDir = path.dirname(path.resolve(inputPath));
  const checkUri = (uri, kind) => {
    if (!uri || typeof uri !== 'string') return null;
    if (uri.startsWith('data:')) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(uri)) {
      return `Unsupported external ${kind} URI in glTF: ${uri}`;
    }
    const decoded = decodeURIComponent(uri);
    const resolved = path.resolve(baseDir, decoded);
    if (!resolved.startsWith(baseDir + path.sep) && resolved !== baseDir) {
      return `glTF ${kind} URI escapes source directory: ${uri}`;
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return `Missing glTF external ${kind} sidecar: ${uri}`;
    }
    return null;
  };
  for (const buf of raw.buffers || []) {
    const err = checkUri(buf?.uri, 'buffer');
    if (err) return err;
  }
  for (const img of raw.images || []) {
    const err = checkUri(img?.uri, 'image');
    if (err) return err;
  }
  return null;
}

function toFloat32(accessor) {
  if (!accessor) return null;
  const arr = accessor.getArray();
  if (!arr) return null;
  if (arr instanceof Float32Array) return arr;
  return dequantizeAttributeArray(arr, accessor.getComponentType(), accessor.getNormalized());
}

function validatePrimitiveArrays(posArr, idxArr) {
  if (!posArr || posArr.length < 9) {
    throw new Error('Primitive has empty or invalid POSITION buffer');
  }
  for (let i = 0; i < posArr.length; i++) {
    if (!Number.isFinite(posArr[i])) {
      throw new Error('Primitive contains NaN or Inf vertex coordinates');
    }
  }
  const vertCount = Math.floor(posArr.length / 3);
  for (let i = 0; i < idxArr.length; i++) {
    if (idxArr[i] < 0 || idxArr[i] >= vertCount) {
      throw new Error(`Primitive contains out-of-range vertex index ${idxArr[i]}`);
    }
  }
}

function simplifyDoc(doc, { ratio, maxError, preserveBoundary, protectSharpFeatures, preserveUvSeams }) {
  const root = doc.getRoot();
  for (const ext of root.listExtensionsUsed()) {
    if (BLOCKED_EXTENSIONS.has(ext.extensionName)) {
      throw new Error(`Unsupported glTF extension: ${ext.extensionName}`);
    }
  }

  let maxMeasuredError = 0;
  let simplifiedPrimitives = 0;

  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const mode = prim.getMode();
      if (mode !== TRIANGLES) {
        throw new Error(`Unsupported primitive draw mode (${mode}); only triangle meshes are supported`);
      }

      if (!prim.getIndices()) {
        weldPrimitive(prim, { overwrite: false });
      }
      const posAcc = prim.getAttribute('POSITION');
      const idxAcc = prim.getIndices();
      if (!posAcc || !idxAcc) {
        throw new Error('Primitive missing POSITION or index buffer');
      }

      const posArr = toFloat32(posAcc);
      let idxArr = idxAcc.getArray();
      if (!(idxArr instanceof Uint32Array)) {
        idxArr = new Uint32Array(idxArr);
      }
      validatePrimitiveArrays(posArr, idxArr);

      const srcTriCount = Math.floor(idxArr.length / 3);
      if (srcTriCount <= 4) {
        continue;
      }

      const vCount = posAcc.getCount();
      const normArr = toFloat32(prim.getAttribute('NORMAL'));
      const uvArr = toFloat32(prim.getAttribute('TEXCOORD_0'));

      const hasNorm = Boolean(normArr && normArr.length >= vCount * 3);
      const hasUv = Boolean(uvArr && uvArr.length >= vCount * 2);
      const attrStride = (hasNorm ? 3 : 0) + (hasUv ? 2 : 0);

      const targetTriCount = Math.max(4, Math.floor(srcTriCount * ratio));
      const targetIndexCount = Math.min(idxArr.length - 3, Math.max(12, targetTriCount * 3));

      const flags = [];
      if (preserveBoundary) flags.push('LockBorder');
      if (protectSharpFeatures) flags.push('PreserveFolds');

      let dstIndices;
      let err;

      if (attrStride > 0) {
        const attrBuf = new Float32Array(vCount * attrStride);
        const weights = [];
        let offset = 0;
        if (hasNorm) {
          const nw = protectSharpFeatures ? 0.75 : 0.4;
          weights.push(nw, nw, nw);
          for (let i = 0; i < vCount; i++) {
            attrBuf[i * attrStride + 0] = normArr[i * 3 + 0];
            attrBuf[i * attrStride + 1] = normArr[i * 3 + 1];
            attrBuf[i * attrStride + 2] = normArr[i * 3 + 2];
          }
          offset += 3;
        }
        if (hasUv) {
          const uw = preserveUvSeams ? 1.5 : 0.75;
          weights.push(uw, uw);
          for (let i = 0; i < vCount; i++) {
            attrBuf[i * attrStride + offset + 0] = uvArr[i * 2 + 0];
            attrBuf[i * attrStride + offset + 1] = uvArr[i * 2 + 1];
          }
        }
        [dstIndices, err] = MeshoptSimplifier.simplifyWithAttributes(
          idxArr,
          posArr,
          3,
          attrBuf,
          attrStride,
          weights,
          null,
          targetIndexCount,
          maxError,
          flags,
        );
      } else {
        [dstIndices, err] = MeshoptSimplifier.simplify(
          idxArr,
          posArr,
          3,
          targetIndexCount,
          maxError,
          flags,
        );
      }

      if (!dstIndices || dstIndices.length < 3) {
        throw new Error('Mesh simplification produced an empty primitive');
      }
      if (Number.isFinite(err) && err > maxMeasuredError) {
        maxMeasuredError = err;
      }

      const clonedIdx = idxAcc.clone();
      clonedIdx.setArray(dstIndices);
      prim.setIndices(clonedIdx);
      if (idxAcc.listParents().length === 0) {
        idxAcc.dispose();
      }
      compactPrimitive(prim);

      const dstVerts = getPrimitiveVertexCount(prim, 'upload');
      if (dstVerts <= 65534) {
        prim.getIndices().setArray(new Uint16Array(prim.getIndices().getArray()));
      }
      simplifiedPrimitives += 1;
    }
  }

  return { maxMeasuredError, simplifiedPrimitives };
}

async function cmdInspect(inputPath) {
  const sidecarErr = validateExternalGltfSidecars(inputPath);
  if (sidecarErr) {
    return { ok: false, error_code: 'UNSUPPORTED_EXTERNAL_SIDECAR', error: sidecarErr };
  }
  const io = createIO();
  const doc = await io.read(inputPath);
  const summary = summarizeDocument(doc);
  return { ok: true, summary };
}

async function cmdSimplify(payload) {
  const {
    input_path: inputPath,
    output_path: outputPath,
    ratio,
    max_error: maxError,
    preserve_boundary: preserveBoundary,
    protect_sharp_features: protectSharpFeatures,
    preserve_uv_seams: preserveUvSeams,
  } = payload;

  const sidecarErr = validateExternalGltfSidecars(inputPath);
  if (sidecarErr) {
    return { ok: false, error_code: 'UNSUPPORTED_EXTERNAL_SIDECAR', error: sidecarErr };
  }

  await MeshoptSimplifier.ready;
  const io = createIO();
  const doc = await io.read(inputPath);
  const inSummary = summarizeDocument(doc);

  if (inSummary.skin_count > 0 || inSummary.has_skin_attributes) {
    return { ok: false, error_code: 'UNSUPPORTED_SKINNED_MESH', error: 'Skinned characters with joints/weights are not supported by static LOD generation.' };
  }
  if (inSummary.animation_count > 0) {
    return { ok: false, error_code: 'UNSUPPORTED_ANIMATED_SCENE', error: 'Animated scenes are not supported by static LOD generation.' };
  }
  if (inSummary.morph_target_count > 0) {
    return { ok: false, error_code: 'UNSUPPORTED_MORPH_TARGETS', error: 'Meshes with morph targets / blendshapes are not supported by static LOD generation.' };
  }
  if (inSummary.unsupported_draw_modes > 0) {
    return { ok: false, error_code: 'UNSUPPORTED_DRAW_MODE', error: 'Non-triangle primitive draw modes (lines/points) are not supported.' };
  }
  if (inSummary.triangle_count <= 0) {
    return { ok: false, error_code: 'EMPTY_GEOMETRY', error: 'Source mesh contains zero triangles.' };
  }

  const { maxMeasuredError, simplifiedPrimitives } = simplifyDoc(doc, {
    ratio: Number(ratio),
    maxError: Number(maxError),
    preserveBoundary: Boolean(preserveBoundary),
    protectSharpFeatures: Boolean(protectSharpFeatures),
    preserveUvSeams: Boolean(preserveUvSeams),
  });

  await io.write(outputPath, doc);

  // Re-read the serialized output to report strictly post-serialization truth.
  const verifyDoc = await io.read(outputPath);
  const outSummary = summarizeDocument(verifyDoc);

  return {
    ok: true,
    input_summary: inSummary,
    output_summary: outSummary,
    max_quadric_error: maxMeasuredError,
    simplified_primitives: simplifiedPrimitives,
    output_bytes: fs.statSync(outputPath).size,
  };
}

async function main() {
  const mode = process.argv[2];
  const rawArg = process.argv[3];
  if (!mode || !rawArg) {
    console.error(JSON.stringify({ ok: false, error_code: 'INVALID_ARGS', error: 'Expected mode and JSON payload' }));
    process.exit(2);
  }
  try {
    if (mode === 'inspect') {
      const res = await cmdInspect(rawArg);
      console.log(JSON.stringify(res));
    } else if (mode === 'simplify') {
      const payload = JSON.parse(rawArg);
      const res = await cmdSimplify(payload);
      console.log(JSON.stringify(res));
    } else {
      console.log(JSON.stringify({ ok: false, error_code: 'UNKNOWN_MODE', error: `Unknown mode: ${mode}` }));
      process.exit(2);
    }
  } catch (err) {
    console.log(JSON.stringify({
      ok: false,
      error_code: 'GLTF_LOD_ERROR',
      error: err instanceof Error ? err.message : String(err),
    }));
    process.exit(1);
  }
}

main();

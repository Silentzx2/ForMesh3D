/**
 * Bind Cycles-baked maps (Normal, packed ORM, optional Base Color) onto a
 * base GLB and compute/verify per-vertex VEC4 tangents cleanly.
 *
 * Uses installed @gltf-transform/core, extensions, and functions (ZERO new npm packages).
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

const TRIANGLES = 4;

function createIO() {
  return new NodeIO().registerExtensions(ALL_EXTENSIONS);
}

/**
 * Lengyel MikkTSpace-compatible orthonormal VEC4 vertex tangent generator.
 * Follows glTF 2.0 Section 3.7.2: bitangent = cross(normal, tangent.xyz) * tangent.w.
 */
function generateLengyelTangents(position, normal, texcoord, indices) {
  const vertexCount = Math.floor(position.length / 3);
  const tan1 = new Float32Array(vertexCount * 3);
  const tan2 = new Float32Array(vertexCount * 3);
  const out = new Float32Array(vertexCount * 4);

  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(vertexCount / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices ? indices[t * 3] : t * 3;
    const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
    const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;

    const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
    const u0 = i0 * 2, u1 = i1 * 2, u2 = i2 * 2;

    const x1 = position[p1] - position[p0];
    const x2 = position[p2] - position[p0];
    const y1 = position[p1 + 1] - position[p0 + 1];
    const y2 = position[p2 + 1] - position[p0 + 1];
    const z1 = position[p1 + 2] - position[p0 + 2];
    const z2 = position[p2 + 2] - position[p0 + 2];

    const s1 = texcoord[u1] - texcoord[u0];
    const s2 = texcoord[u2] - texcoord[u0];
    const t1 = texcoord[u1 + 1] - texcoord[u0 + 1];
    const t2 = texcoord[u2 + 1] - texcoord[u0 + 1];

    const denom = s1 * t2 - s2 * t1;
    if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) continue;
    const r = 1.0 / denom;

    const sx = (t2 * x1 - t1 * x2) * r;
    const sy = (t2 * y1 - t1 * y2) * r;
    const sz = (t2 * z1 - t1 * z2) * r;

    const tx = (s1 * x2 - s2 * x1) * r;
    const ty = (s1 * y2 - s2 * y1) * r;
    const tz = (s1 * z2 - s2 * z1) * r;

    for (const idx of [i0, i1, i2]) {
      const o = idx * 3;
      tan1[o] += sx; tan1[o + 1] += sy; tan1[o + 2] += sz;
      tan2[o] += tx; tan2[o + 1] += ty; tan2[o + 2] += tz;
    }
  }

  for (let i = 0; i < vertexCount; i++) {
    const o = i * 3;
    const nx = normal ? normal[o] : 0;
    const ny = normal ? normal[o + 1] : 1;
    const nz = normal ? normal[o + 2] : 0;

    const tx = tan1[o], ty = tan1[o + 1], tz = tan1[o + 2];
    const nDotT = nx * tx + ny * ty + nz * tz;
    let rx = tx - nx * nDotT;
    let ry = ty - ny * nDotT;
    let rz = tz - nz * nDotT;
    const rLen = Math.hypot(rx, ry, rz);

    const o4 = i * 4;
    if (!Number.isFinite(rLen) || rLen < 1e-10) {
      const ax = Math.abs(nx) < 0.9 ? 1 : 0;
      const ay = Math.abs(nx) < 0.9 ? 0 : 1;
      const cx = ny * 0 - nz * ay;
      const cy = nz * ax - nx * 0;
      const cz = nx * ay - ny * ax;
      const cLen = Math.hypot(cx, cy, cz) || 1;
      out[o4] = cx / cLen;
      out[o4 + 1] = cy / cLen;
      out[o4 + 2] = cz / cLen;
      out[o4 + 3] = 1.0;
      continue;
    }

    rx /= rLen; ry /= rLen; rz /= rLen;
    const bx = tan2[o], by = tan2[o + 1], bz = tan2[o + 2];
    const cnx = ny * rz - nz * ry;
    const cny = nz * rx - nx * rz;
    const cnz = nx * ry - ny * rx;
    const handedness = (cnx * bx + cny * by + cnz * bz) < 0.0 ? -1.0 : 1.0;

    out[o4] = rx;
    out[o4 + 1] = ry;
    out[o4 + 2] = rz;
    out[o4 + 3] = handedness;
  }
  return out;
}

function readFloatAttribute(acc) {
  const arr = acc.getArray();
  if (arr instanceof Float32Array && !acc.getNormalized()) return arr;
  const out = new Float32Array(arr.length);
  if (!acc.getNormalized()) {
    out.set(arr);
    return out;
  }
  const ct = acc.getComponentType();
  const scale = ct === 5121 ? 1 / 255 : ct === 5123 ? 1 / 65535 : ct === 5120 ? 1 / 127 : ct === 5122 ? 1 / 32767 : 1;
  for (let i = 0; i < arr.length; i++) out[i] = Math.max(-1, arr[i] * scale);
  return out;
}

function attachTangentsIfMissing(doc, prim) {
  if (prim.getMode() !== TRIANGLES) return true;
  if (prim.getAttribute('TANGENT')) return true;
  const posAcc = prim.getAttribute('POSITION');
  const uvAcc = prim.getAttribute('TEXCOORD_0');
  if (!posAcc || !uvAcc) return false;
  const normAcc = prim.getAttribute('NORMAL');

  const pos = readFloatAttribute(posAcc);
  const uv = readFloatAttribute(uvAcc);
  const norm = normAcc ? readFloatAttribute(normAcc) : null;
  const idxAcc = prim.getIndices();
  const indices = idxAcc ? idxAcc.getArray() : null;

  const tanArr = generateLengyelTangents(pos, norm, uv, indices);
  const buffer = posAcc.getBuffer();
  const tanAcc = doc.createAccessor('baked_tangent').setBuffer(buffer).setType('VEC4').setArray(tanArr);
  prim.setAttribute('TANGENT', tanAcc);
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  const cfgIdx = args.indexOf('--config');
  if (cfgIdx < 0 || !args[cfgIdx + 1]) {
    throw new Error('Usage: node bake_gltf_bind.mjs --config <json>');
  }
  const cfg = JSON.parse(fs.readFileSync(args[cfgIdx + 1], 'utf-8'));
  const io = createIO();
  const doc = await io.read(cfg.base_glb);

  for (const ext of doc.getRoot().listExtensionsUsed()) {
    if (ext.extensionName === 'KHR_materials_unlit') {
      ext.dispose();
    }
  }

  const createPngTex = (name, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const bytes = fs.readFileSync(filePath);
    return doc.createTexture(name).setImage(new Uint8Array(bytes)).setMimeType('image/png');
  };

  const normalTex = createPngTex('baked_normal', cfg.normal_gl_png || cfg.normal_png);
  const ormTex = createPngTex('baked_orm', cfg.orm_png);
  const aoTex = !ormTex ? createPngTex('baked_ao', cfg.ao_png) : null;
  const baseTex = createPngTex('baked_base_color', cfg.base_color_png);
  const hasMetallic = Boolean(cfg.has_metallic);

  const existingMats = doc.getRoot().listMaterials();
  const baseColorFallback = [...(existingMats[0]?.getBaseColorFactor?.() ?? [0.78, 0.78, 0.80, 1.0])];
  const existingBaseTex = !baseTex ? existingMats[0]?.getBaseColorTexture?.() ?? null : null;

  const pbrMat = doc.createMaterial('BakedPBR');
  if (baseTex) {
    pbrMat.setBaseColorTexture(baseTex).setBaseColorFactor([1.0, 1.0, 1.0, 1.0]);
  } else if (existingBaseTex) {
    pbrMat.setBaseColorTexture(existingBaseTex).setBaseColorFactor(baseColorFallback);
  } else {
    pbrMat.setBaseColorFactor(baseColorFallback);
  }

  if (normalTex) {
    pbrMat.setNormalTexture(normalTex).setNormalScale(1.0);
  }
  if (ormTex) {
    pbrMat.setOcclusionTexture(ormTex).setOcclusionStrength(1.0);
    pbrMat.setMetallicRoughnessTexture(ormTex);
    pbrMat.setRoughnessFactor(1.0);
    pbrMat.setMetallicFactor(hasMetallic ? 1.0 : 0.0);
  } else if (aoTex) {
    pbrMat.setOcclusionTexture(aoTex).setOcclusionStrength(1.0);
    pbrMat.setRoughnessFactor(0.72);
    pbrMat.setMetallicFactor(0.0);
  } else {
    pbrMat.setRoughnessFactor(0.72);
    pbrMat.setMetallicFactor(0.0);
  }

  let primitiveCount = 0;
  let allHaveTangents = true;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      primitiveCount += 1;
      prim.setMaterial(pbrMat);
      if (!attachTangentsIfMissing(doc, prim)) {
        allHaveTangents = false;
      }
    }
  }

  for (const oldMat of existingMats) {
    if (oldMat !== pbrMat) oldMat.dispose();
  }
  for (const tex of doc.getRoot().listTextures()) {
    // Only keep textures attached to the active baked material
    if (tex !== normalTex && tex !== ormTex && tex !== aoTex && tex !== baseTex && tex !== existingBaseTex) {
      tex.dispose();
    }
  }

  await io.write(cfg.out_glb, doc);
  const verifyDoc = await io.read(cfg.out_glb);
  const stats = fs.statSync(cfg.out_glb);

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      primitives: primitiveCount,
      has_tangents: allHaveTangents,
      textures: verifyDoc.getRoot().listTextures().length,
      bytes: stats.size,
    })}\n`,
  );
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});

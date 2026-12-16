/**
 * Ephemeral GLB/glTF game engine packaging helper.
 * Applies shared spatial normalization (pivot_mode + uniform height scale) and
 * constructs Godot 4 (-convcolonly), Unity glTFast (LOD hierarchy), or Generic glTF bundles.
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
const { mergeDocuments, unpartition } = require('@gltf-transform/functions');

function createIO() {
  return new NodeIO().registerExtensions(ALL_EXTENSIONS);
}

function getOrCreateMainScene(doc) {
  const root = doc.getRoot();
  let scene = root.getDefaultScene() || root.listScenes()[0];
  if (!scene) {
    scene = doc.createScene('Scene');
  }
  root.setDefaultScene(scene);
  return scene;
}

function applyTransformGroupToDoc(doc, groupName, delta, scale) {
  const dx = Number(delta?.[0] ?? 0);
  const dy = Number(delta?.[1] ?? 0);
  const dz = Number(delta?.[2] ?? 0);
  const s = Number(scale ?? 1);
  const hasDelta = Math.abs(dx) > 1e-8 || Math.abs(dy) > 1e-8 || Math.abs(dz) > 1e-8;
  const hasScale = Math.abs(s - 1.0) > 1e-8;

  const scene = getOrCreateMainScene(doc);
  const children = [...scene.listChildren()];
  if (!hasDelta && !hasScale) {
    if (groupName && children.length === 1) {
      children[0].setName(groupName);
    }
    return children;
  }

  const wrapper = doc.createNode(groupName || 'ExportRoot');
  wrapper.setTranslation([dx * s, dy * s, dz * s]);
  wrapper.setScale([s, s, s]);
  for (const child of children) {
    scene.removeChild(child);
    wrapper.addChild(child);
  }
  scene.addChild(wrapper);
  return [wrapper];
}

function appendSubDocumentAsNamedGroup(mainDoc, subDoc, targetGroupName, { stripMaterials = false, convColOnly = false, delta = [0, 0, 0], scale = 1.0 } = {}) {
  if (stripMaterials) {
    for (const mesh of subDoc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        prim.setMaterial(null);
      }
    }
    for (const mat of subDoc.getRoot().listMaterials()) {
      mat.dispose();
    }
    for (const tex of subDoc.getRoot().listTextures()) {
      tex.dispose();
    }
  }

  const mainScene = getOrCreateMainScene(mainDoc);
  const beforeScenes = new Set(mainDoc.getRoot().listScenes());
  mergeDocuments(mainDoc, subDoc);
  const afterScenes = mainDoc.getRoot().listScenes();
  const addedScenes = afterScenes.filter((s) => !beforeScenes.has(s));

  const dx = Number(delta?.[0] ?? 0);
  const dy = Number(delta?.[1] ?? 0);
  const dz = Number(delta?.[2] ?? 0);
  const s = Number(scale ?? 1);

  const importedNodes = [];
  for (const extraScene of addedScenes) {
    for (const child of [...extraScene.listChildren()]) {
      extraScene.removeChild(child);
      importedNodes.push(child);
    }
    extraScene.dispose();
  }

  if (convColOnly) {
    // Godot 4 requires -convcolonly directly on mesh-bearing nodes (or each leaf mesh node)
    let colIdx = 1;
    const tagNodes = (node) => {
      if (node.getMesh()) {
        const suffix = String(colIdx).padStart(2, '0');
        node.setName(`${targetGroupName}_${suffix}-convcolonly`);
        colIdx += 1;
      }
      for (const ch of node.listChildren()) {
        tagNodes(ch);
      }
    };
    const colWrapper = mainDoc.createNode(`${targetGroupName}_Colliders`);
    if (Math.abs(dx) > 1e-8 || Math.abs(dy) > 1e-8 || Math.abs(dz) > 1e-8 || Math.abs(s - 1.0) > 1e-8) {
      colWrapper.setTranslation([dx * s, dy * s, dz * s]);
      colWrapper.setScale([s, s, s]);
    }
    for (const n of importedNodes) {
      tagNodes(n);
      colWrapper.addChild(n);
    }
    mainScene.addChild(colWrapper);
    return colWrapper;
  }

  const groupNode = mainDoc.createNode(targetGroupName);
  if (Math.abs(dx) > 1e-8 || Math.abs(dy) > 1e-8 || Math.abs(dz) > 1e-8 || Math.abs(s - 1.0) > 1e-8) {
    groupNode.setTranslation([dx * s, dy * s, dz * s]);
    groupNode.setScale([s, s, s]);
  }
  for (const n of importedNodes) {
    groupNode.addChild(n);
  }
  mainScene.addChild(groupNode);
  return groupNode;
}

function replaceResizedPngTextures(doc, textureOverrides) {
  if (!textureOverrides || typeof textureOverrides !== 'object') return;
  for (const tex of doc.getRoot().listTextures()) {
    const texName = (tex.getName() || '').toLowerCase();
    for (const [key, pngPath] of Object.entries(textureOverrides)) {
      if (pngPath && fs.existsSync(pngPath) && texName.includes(key.toLowerCase())) {
        tex.setImage(new Uint8Array(fs.readFileSync(pngPath))).setMimeType('image/png');
      }
    }
  }
}

async function normalizeSingleGlb(io, srcPath, outPath, delta, scale, rootName, textureOverrides) {
  const doc = await io.read(srcPath);
  replaceResizedPngTextures(doc, textureOverrides);
  applyTransformGroupToDoc(doc, rootName, delta, scale);
  await doc.transform(unpartition());
  await io.write(outPath, doc);
}

async function main() {
  const args = process.argv.slice(2);
  const cfgIdx = args.indexOf('--config');
  if (cfgIdx < 0 || !args[cfgIdx + 1]) {
    throw new Error('Usage: node engine_gltf_package.mjs --config <json>');
  }
  const cfg = JSON.parse(fs.readFileSync(args[cfgIdx + 1], 'utf-8'));
  const io = createIO();

  const delta = cfg.delta || [0, 0, 0];
  const scale = cfg.scale ?? 1.0;
  const assetName = cfg.asset_name;
  const profile = cfg.engine_profile;
  const texOverrides = cfg.texture_overrides || null;

  const outputs = [];

  if (cfg.mode === 'transform_only') {
    await normalizeSingleGlb(io, cfg.src_glb, cfg.out_glb, delta, scale, cfg.root_name || assetName, texOverrides);
    outputs.push(cfg.out_glb);
  } else if (profile === 'godot_4') {
    // Primary visual GLB: NEVER suffix _LOD0 on Godot hero mesh!
    const doc = await io.read(cfg.visual_glb);
    replaceResizedPngTextures(doc, texOverrides);
    applyTransformGroupToDoc(doc, assetName, delta, scale);

    // Append collision shapes cleanly as <Asset>_Col_NN-convcolonly
    if (cfg.collision_glb && fs.existsSync(cfg.collision_glb)) {
      const colDoc = await io.read(cfg.collision_glb);
      appendSubDocumentAsNamedGroup(doc, colDoc, `${assetName}_Col`, {
        stripMaterials: true,
        convColOnly: true,
        delta,
        scale,
      });
    }
    await doc.transform(unpartition());
    await io.write(cfg.out_visual_glb, doc);
    outputs.push(cfg.out_visual_glb);

    // Optional extra LODs cleanly separated under extra_lods/
    for (const lod of cfg.extra_lods || []) {
      await normalizeSingleGlb(io, lod.path, lod.out_path, delta, scale, `${assetName}_${lod.label}`, texOverrides);
      outputs.push(lod.out_path);
    }
  } else if (profile === 'unity' && cfg.container_format === 'glb') {
    const doc = await io.read(cfg.visual_glb);
    replaceResizedPngTextures(doc, texOverrides);
    const mainScene = getOrCreateMainScene(doc);
    const rootNode = doc.createNode(assetName);
    const lod0Group = doc.createNode(`${assetName}_LOD0`);
    const dx = Number(delta?.[0] ?? 0);
    const dy = Number(delta?.[1] ?? 0);
    const dz = Number(delta?.[2] ?? 0);
    const s = Number(scale ?? 1);
    if (Math.abs(dx) > 1e-8 || Math.abs(dy) > 1e-8 || Math.abs(dz) > 1e-8 || Math.abs(s - 1.0) > 1e-8) {
      rootNode.setTranslation([dx * s, dy * s, dz * s]);
      rootNode.setScale([s, s, s]);
    }
    for (const child of [...mainScene.listChildren()]) {
      mainScene.removeChild(child);
      lod0Group.addChild(child);
    }
    rootNode.addChild(lod0Group);
    mainScene.addChild(rootNode);

    for (const lod of cfg.extra_lods || []) {
      const lodDoc = await io.read(lod.path);
      replaceResizedPngTextures(lodDoc, texOverrides);
      const before = new Set(doc.getRoot().listScenes());
      mergeDocuments(doc, lodDoc);
      const lodGroup = doc.createNode(`${assetName}_${lod.label}`);
      for (const sc of doc.getRoot().listScenes()) {
        if (!before.has(sc)) {
          for (const ch of [...sc.listChildren()]) {
            sc.removeChild(ch);
            lodGroup.addChild(ch);
          }
          sc.dispose();
        }
      }
      rootNode.addChild(lodGroup);
    }

    await doc.transform(unpartition());
    await io.write(cfg.out_visual_glb, doc);
    outputs.push(cfg.out_visual_glb);

    if (cfg.collision_glb && cfg.out_collision_glb && fs.existsSync(cfg.collision_glb)) {
      await normalizeSingleGlb(io, cfg.collision_glb, cfg.out_collision_glb, delta, scale, `${assetName}_Collision`, null);
      outputs.push(cfg.out_collision_glb);
    }
  } else {
    // generic_gltf & unreal_5 glb interchange
    await normalizeSingleGlb(io, cfg.visual_glb, cfg.out_visual_glb, delta, scale, assetName, texOverrides);
    outputs.push(cfg.out_visual_glb);
    for (const lod of cfg.extra_lods || []) {
      await normalizeSingleGlb(io, lod.path, lod.out_path, delta, scale, `${assetName}_${lod.label}`, texOverrides);
      outputs.push(lod.out_path);
    }
    if (cfg.collision_glb && cfg.out_collision_glb && fs.existsSync(cfg.collision_glb)) {
      await normalizeSingleGlb(io, cfg.collision_glb, cfg.out_collision_glb, delta, scale, `${assetName}_Collision`, null);
      outputs.push(cfg.out_collision_glb);
    }
  }

  process.stdout.write(`${JSON.stringify({ ok: true, outputs })}\n`);
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});

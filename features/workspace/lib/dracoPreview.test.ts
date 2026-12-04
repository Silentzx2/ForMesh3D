import { describe, expect, it, beforeEach } from 'bun:test';
import { Document, WebIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import {
  __resetDracoPreviewCacheForTests,
  ENABLE_BROWSER_DRACO_PREVIEW,
  encodeGlbToDracoPreview,
  ensureDracoPreview,
  getCachedDracoPreview,
  getDracoPreviewOwnerId,
  getDracoPreviewRevision,
  invalidateDracoPreview,
  isGlbDracoCompressed,
} from './dracoPreview';

async function createSampleGlb(vertexGrid = 12): Promise<ArrayBuffer> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const positions: number[] = [];
  const indices: number[] = [];

  for (let y = 0; y <= vertexGrid; y++) {
    for (let x = 0; x <= vertexGrid; x++) {
      positions.push(x * 0.1, y * 0.1, Math.sin(x + y) * 0.05);
    }
  }
  const row = vertexGrid + 1;
  for (let y = 0; y < vertexGrid; y++) {
    for (let x = 0; x < vertexGrid; x++) {
      const a = y * row + x;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const posAccessor = doc
    .createAccessor()
    .setType('VEC3')
    .setArray(new Float32Array(positions))
    .setBuffer(buffer);
  const idxAccessor = doc
    .createAccessor()
    .setType('SCALAR')
    .setArray(new Uint16Array(indices))
    .setBuffer(buffer);

  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', posAccessor)
    .setIndices(idxAccessor);
  const mesh = doc.createMesh('Grid').addPrimitive(prim);
  const node = doc.createNode('GridNode').setMesh(mesh);
  doc.createScene('Scene').addChild(node);

  const bytes = await new WebIO().writeBinary(doc);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

describe('dracoPreview', () => {
  beforeEach(() => {
    __resetDracoPreviewCacheForTests();
  });

  it('encodes a raw GLB to a smaller Draco GLB and decodes it back', async () => {
    const rawGlb = await createSampleGlb(16);
    expect(isGlbDracoCompressed(rawGlb)).toBe(false);

    const compressed = await encodeGlbToDracoPreview(rawGlb, () => draco3d.createEncoderModule());
    expect(compressed).not.toBeNull();
    expect(compressed!.byteLength).toBeLessThan(rawGlb.byteLength);
    expect(isGlbDracoCompressed(compressed!)).toBe(true);

    // Already-compressed GLB must be skipped (never re-compressed).
    const recompressed = await encodeGlbToDracoPreview(compressed!, () => draco3d.createEncoderModule());
    expect(recompressed).toBeNull();

    // Verify decode round-trip via WebIO + draco3d.decoder
    const io = new WebIO()
      .registerExtensions([KHRDracoMeshCompression])
      .registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
    const decodedDoc = await io.readBinary(new Uint8Array(compressed!));
    const prim = decodedDoc.getRoot().listMeshes()[0]?.listPrimitives()[0];
    expect(prim?.getAttribute('POSITION')?.getCount()).toBe(17 * 17);
  });

  it('deduplicates concurrent encodes and invalidates cache by assetId', async () => {
    const rawGlb = await createSampleGlb(14);
    let encoderCalls = 0;
    const countingFactory = async () => {
      encoderCalls += 1;
      return draco3d.createEncoderModule();
    };

    const [first, second] = await Promise.all([
      ensureDracoPreview({
        assetId: 'asset-1',
        revision: 'file-1',
        glbBuffer: rawGlb,
        encoderFactory: countingFactory,
      }),
      ensureDracoPreview({
        assetId: 'asset-1',
        revision: 'file-1',
        glbBuffer: rawGlb,
        encoderFactory: countingFactory,
      }),
    ]);

    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(encoderCalls).toBe(1);

    const cached = await getCachedDracoPreview('asset-1', 'file-1');
    expect(cached).toBe(first);

    await invalidateDracoPreview('asset-1');
    expect(await getCachedDracoPreview('asset-1', 'file-1')).toBeNull();
  });

  it('respects AbortSignal and derives owner/revision without leaking blob URLs', async () => {
    const rawGlb = await createSampleGlb(10);
    const controller = new AbortController();
    controller.abort();

    const aborted = await ensureDracoPreview({
      assetId: 'asset-2',
      revision: 'file-2',
      glbBuffer: rawGlb,
      signal: controller.signal,
      encoderFactory: () => draco3d.createEncoderModule(),
    });
    expect(aborted).toBeNull();

    expect(getDracoPreviewOwnerId({ id: 'local_1', asset_id: 'asset-99' })).toBe('asset-99');
    expect(
      getDracoPreviewRevision({
        fileId: 'file-99',
        source: { fileId: 'file-99', viewUrl: 'blob:http://localhost:3000/123' },
      }),
    ).toBe('file-99');
  });

  it('skips browser CDN encoder loading while browser Draco preview is disabled', async () => {
    expect(ENABLE_BROWSER_DRACO_PREVIEW).toBe(false);

    const rawGlb = await createSampleGlb(10);
    let appendedScript = false;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).window = {};
    (globalThis as Record<string, unknown>).document = {
      createElement: () => ({}),
      head: {
        appendChild: () => {
          appendedScript = true;
        },
      },
    };

    try {
      expect(await encodeGlbToDracoPreview(rawGlb)).toBeNull();
      expect(
        await ensureDracoPreview({
          assetId: 'asset-disabled',
          revision: 'rev-1',
          glbBuffer: rawGlb,
        }),
      ).toBeNull();
      expect(appendedScript).toBe(false);
    } finally {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
      if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });
});

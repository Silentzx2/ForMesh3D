import { WebIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { draco } from '@gltf-transform/functions';

// Disabled in browser: main-thread Draco edgebreaker compression stalls the UI and fetches
// an unpinned CDN script, while canonical GLBs load directly without client re-encoding.
export const ENABLE_BROWSER_DRACO_PREVIEW = false;

const PREVIEW_CACHE_NAME = 'formesh-3d-draco-preview-v1';
const PREVIEW_KEY_PREFIX = '/__draco-preview__/';
const DRACO_ENCODER_URL = 'https://cdn.jsdelivr.net/gh/google/draco@1.5.6/javascript/draco_encoder.js';
const MAX_L1_BYTES = 80 * 1024 * 1024;
const MAX_L1_ITEMS = 12;

export type DracoEncoderFactory = () => Promise<unknown>;

export interface DracoPreviewAssetLike {
  id?: string;
  asset_id?: string;
  fileId?: string;
  dateCreated?: string;
  source?: {
    fileId?: string;
    viewUrl?: string;
    filename?: string;
  };
}

export interface EnsureDracoPreviewOptions {
  assetId: string;
  revision: string;
  glbBuffer: ArrayBuffer;
  signal?: AbortSignal;
  encoderFactory?: DracoEncoderFactory;
}

const l1PreviewCache = new Map<string, ArrayBuffer>();
let l1CacheBytes = 0;
const inFlightPreviews = new Map<string, Promise<ArrayBuffer | null>>();
let encodeQueue: Promise<void> = Promise.resolve();
let browserEncoderPromise: Promise<unknown | null> | null = null;

function buildPreviewCacheKey(assetId: string, revision: string): string {
  return `${PREVIEW_KEY_PREFIX}${encodeURIComponent(assetId)}?rev=${encodeURIComponent(revision)}`;
}

function buildAssetPrefix(assetId: string): string {
  return `${PREVIEW_KEY_PREFIX}${encodeURIComponent(assetId)}?`;
}

export function getDracoPreviewOwnerId(asset?: DracoPreviewAssetLike | null): string | null {
  if (!asset) return null;
  const id = asset.asset_id || asset.id;
  return id && id.trim() ? id.trim() : null;
}

export function getDracoPreviewRevision(asset?: DracoPreviewAssetLike | null): string | null {
  if (!asset) return null;
  const fileId = asset.source?.fileId || asset.fileId || '';
  const rawViewUrl = asset.source?.viewUrl || '';
  const serverViewUrl = /^(blob|data):/i.test(rawViewUrl) ? '' : rawViewUrl;
  const parts = [fileId, serverViewUrl, asset.dateCreated || ''].filter(Boolean);
  return parts.length > 0 ? parts.join('|') : null;
}

/** Check GLB magic and chunk-0 JSON to avoid re-compressing an already-Draco GLB. */
export function isGlbDracoCompressed(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 20) return false;
  const view = new DataView(buffer);
  // 'glTF' little-endian magic (0x46546C67)
  if (view.getUint32(0, true) !== 0x46546c67) return false;
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  // JSON chunk type (0x4E4F534A)
  if (chunkType !== 0x4e4f534a || 20 + chunkLength > buffer.byteLength) return false;
  try {
    const jsonText = new TextDecoder().decode(new Uint8Array(buffer, 20, chunkLength));
    const parsed = JSON.parse(jsonText) as {
      extensionsUsed?: string[];
      extensionsRequired?: string[];
    };
    return Boolean(
      parsed.extensionsUsed?.includes('KHR_draco_mesh_compression') ||
      parsed.extensionsRequired?.includes('KHR_draco_mesh_compression'),
    );
  } catch {
    return false;
  }
}

function setL1Preview(key: string, buffer: ArrayBuffer): void {
  if (buffer.byteLength <= 0 || buffer.byteLength > MAX_L1_BYTES) return;
  const existing = l1PreviewCache.get(key);
  if (existing) {
    l1CacheBytes -= existing.byteLength;
    l1PreviewCache.delete(key);
  }
  while (
    (l1PreviewCache.size >= MAX_L1_ITEMS || l1CacheBytes + buffer.byteLength > MAX_L1_BYTES) &&
    l1PreviewCache.size > 0
  ) {
    const oldestKey = l1PreviewCache.keys().next().value;
    if (!oldestKey) break;
    const oldBuf = l1PreviewCache.get(oldestKey);
    if (oldBuf) l1CacheBytes -= oldBuf.byteLength;
    l1PreviewCache.delete(oldestKey);
  }
  l1PreviewCache.set(key, buffer);
  l1CacheBytes += buffer.byteLength;
}

async function writePreviewToCacheStorage(key: string, buffer: ArrayBuffer): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const cache = await caches.open(PREVIEW_CACHE_NAME);
    const response = new Response(buffer, {
      headers: {
        'Content-Type': 'model/gltf-binary',
        'Content-Length': String(buffer.byteLength),
      },
    });
    await cache.put(key, response);
  } catch {
    // CacheStorage quota or privacy-mode failures are non-fatal.
  }
}

export async function getCachedDracoPreview(
  assetId: string,
  revision: string,
  signal?: AbortSignal,
): Promise<ArrayBuffer | null> {
  if (!assetId || !revision || signal?.aborted) return null;
  const key = buildPreviewCacheKey(assetId, revision);

  const mem = l1PreviewCache.get(key);
  if (mem) {
    l1PreviewCache.delete(key);
    l1PreviewCache.set(key, mem);
    return mem;
  }

  if (typeof window === 'undefined' || !('caches' in window)) return null;
  try {
    const cache = await caches.open(PREVIEW_CACHE_NAME);
    const matched = await cache.match(key);
    if (signal?.aborted || !matched) return null;
    const buffer = await matched.arrayBuffer();
    if (signal?.aborted || buffer.byteLength === 0) return null;
    setL1Preview(key, buffer);
    return buffer;
  } catch {
    return null;
  }
}

export async function invalidateDracoPreview(assetId?: string | null): Promise<void> {
  if (!assetId) return;
  const prefix = buildAssetPrefix(assetId);
  for (const key of Array.from(l1PreviewCache.keys())) {
    if (key.startsWith(prefix)) {
      const buf = l1PreviewCache.get(key);
      if (buf) l1CacheBytes -= buf.byteLength;
      l1PreviewCache.delete(key);
    }
  }
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await caches.open(PREVIEW_CACHE_NAME);
      const keys = await cache.keys();
      await Promise.all(
        keys
          .filter((req) => {
            try {
              const pathnameWithSearch = new URL(req.url).pathname + new URL(req.url).search;
              return pathnameWithSearch.startsWith(prefix);
            } catch {
              return req.url.includes(prefix);
            }
          })
          .map((req) => cache.delete(req)),
      );
    } catch {
      // Ignore CacheStorage cleanup errors.
    }
  }
}

async function loadBrowserDracoEncoder(): Promise<unknown | null> {
  if (!ENABLE_BROWSER_DRACO_PREVIEW || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  if (browserEncoderPromise) return browserEncoderPromise;

  browserEncoderPromise = new Promise<unknown | null>((resolve) => {
    const win = window as unknown as {
      DracoEncoderModule?: (opts?: Record<string, unknown>) => Promise<unknown> | unknown;
    };
    const instantiate = () => {
      if (typeof win.DracoEncoderModule !== 'function') {
        resolve(null);
        return;
      }
      Promise.resolve(win.DracoEncoderModule({}))
        .then((mod) => resolve(mod ?? null))
        .catch(() => resolve(null));
    };

    if (typeof win.DracoEncoderModule === 'function') {
      instantiate();
      return;
    }

    const script = document.createElement('script');
    script.src = DRACO_ENCODER_URL;
    script.async = true;
    const timeoutId = setTimeout(() => {
      script.onload = null;
      script.onerror = null;
      resolve(null);
    }, 15000);
    script.onload = () => {
      clearTimeout(timeoutId);
      instantiate();
    };
    script.onerror = () => {
      clearTimeout(timeoutId);
      resolve(null);
    };
    document.head.appendChild(script);
  }).then((mod) => {
    if (!mod) browserEncoderPromise = null;
    return mod;
  });

  return browserEncoderPromise;
}

export async function encodeGlbToDracoPreview(
  glbBuffer: ArrayBuffer,
  encoderFactory?: DracoEncoderFactory,
): Promise<ArrayBuffer | null> {
  if (glbBuffer.byteLength < 20) return null;
  const view = new DataView(glbBuffer);
  if (view.getUint32(0, true) !== 0x46546c67) return null;
  if (isGlbDracoCompressed(glbBuffer)) return null;

  const encoderModule = encoderFactory
    ? await encoderFactory()
    : await loadBrowserDracoEncoder();
  if (!encoderModule) return null;

  const io = new WebIO()
    .registerExtensions([KHRDracoMeshCompression])
    .registerDependencies({ 'draco3d.encoder': encoderModule });

  const document = await io.readBinary(new Uint8Array(glbBuffer));
  await document.transform(draco({ method: 'edgebreaker' }));
  const compressed = await io.writeBinary(document);
  if (compressed.byteLength === 0 || compressed.byteLength >= glbBuffer.byteLength) {
    return null;
  }
  return compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength);
}

/**
 * Derive and cache a viewer-only Draco GLB preview in the background.
 * Deduplicated per (assetId, revision), serialized via encodeQueue, and non-fatal.
 */
export function ensureDracoPreview(options: EnsureDracoPreviewOptions): Promise<ArrayBuffer | null> {
  const { assetId, revision, glbBuffer, signal, encoderFactory } = options;
  if ((!ENABLE_BROWSER_DRACO_PREVIEW && !encoderFactory) || !assetId || !revision || !glbBuffer || signal?.aborted) {
    return Promise.resolve(null);
  }

  const key = buildPreviewCacheKey(assetId, revision);
  const existing = inFlightPreviews.get(key);
  if (existing) return existing;

  const job = new Promise<ArrayBuffer | null>((resolve) => {
    encodeQueue = encodeQueue
      .then(async () => {
        if (signal?.aborted) {
          resolve(null);
          return;
        }
        const alreadyCached = await getCachedDracoPreview(assetId, revision, signal);
        if (alreadyCached) {
          resolve(alreadyCached);
          return;
        }
        const compressed = await encodeGlbToDracoPreview(glbBuffer, encoderFactory);
        if (!compressed || signal?.aborted) {
          resolve(null);
          return;
        }
        setL1Preview(key, compressed);
        await writePreviewToCacheStorage(key, compressed);
        resolve(compressed);
      })
      .catch(() => resolve(null))
      .finally(() => {
        if (inFlightPreviews.get(key) === job) {
          inFlightPreviews.delete(key);
        }
      });
  });

  inFlightPreviews.set(key, job);
  return job;
}

export function __resetDracoPreviewCacheForTests(): void {
  l1PreviewCache.clear();
  l1CacheBytes = 0;
  inFlightPreviews.clear();
  browserEncoderPromise = null;
}

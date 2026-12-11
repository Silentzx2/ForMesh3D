import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Runtime API Proxy for /api/v1/* requests
 * 
 * CRITICAL FIX: This route proxies API calls at RUNTIME, not build time.
 * 
 * Next.js rewrites() in next.config.js are evaluated during build, so
 * the BACKEND_URL value gets "baked in" at build time. In Docker, this means
 * the rewrites would use localhost:7842 (from build) instead of api:7842
 * (the Docker service name). This causes ECONNREFUSED errors.
 * 
 * This API route reads BACKEND_URL from process.env at REQUEST time,
 * allowing proper Docker networking to work.
 * 
* Endpoint patterns:
   * - /api/v1/generate -> backend:7842/api/v1/generate
   * - /api/v1/texture -> backend:7842/api/v1/texture
   * - /api/v1/retopo, /api/v1/unwrap, /api/v1/rig, /api/v1/motion, /api/v1/segment -> canonical backend tool routes
   * - /api/v1/file-upload/image -> backend:7842/api/v1/file-upload/image
   * - /api/v1/system/jobs/{job_id} -> backend:7842/api/v1/system/jobs/{job_id}
   * - /api/v1/system/jobs/history -> backend:7842/api/v1/system/jobs/history
   * - SSE endpoints are handled with streaming responses
 */

let activeBackendUrl: string | null = null;

// Local dev & Colab -> loopback 127.0.0.1:7842
// BACKEND_URL always takes precedence if provided.
function getBackendUrl(): string {
  if (activeBackendUrl) {
    return activeBackendUrl;
  }

  const value = process.env.BACKEND_URL?.trim();

  if (value && value !== 'undefined' && value !== 'null') {
    const withoutComment = value.split('#')[0].trim();
    const clean = withoutComment.replace(/\/+$/, '');
    // In Node.js on Linux/Colab, localhost can resolve to IPv6 ::1 and fail with ECONNREFUSED
    if (clean.includes('//localhost:7842')) {
      return clean.replace('//localhost:7842', '//127.0.0.1:7842');
    }
    return clean;
  }

  // Default to IPv4 loopback where FastAPI runs in native / Colab environments
  return 'http://127.0.0.1:7842';
}

/**
 * Resilient fetcher that forwards requests to the backend.
 * If the configured backend URL uses Docker hostname 'api' or 'localhost' and fails,
 * it automatically fails over to 127.0.0.1:7842.
 */
async function fetchWithBackendFallback(
  url: string,
  init: RequestInit & { duplex?: 'half' }
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error: any) {
    const isDnsOrConnectionError =
      error?.cause?.code === 'ENOTFOUND' ||
      error?.code === 'ENOTFOUND' ||
      error?.cause?.code === 'ECONNREFUSED' ||
      error?.code === 'ECONNREFUSED' ||
      error?.message?.includes('ENOTFOUND') ||
      error?.message?.includes('ECONNREFUSED') ||
      error?.message?.includes('fetch failed');

    if (isDnsOrConnectionError) {
      if (url.includes('//api:7842') || url.includes('//api/')) {
        const fallbackUrl = url.replace(/\/\/api(:7842)?\//, '//127.0.0.1:7842/');
        console.warn(`[API Proxy] Host 'api' unreachable; failing over to ${fallbackUrl}`);
        activeBackendUrl = 'http://127.0.0.1:7842';
        return await fetch(fallbackUrl, init);
      }
      if (url.includes('//localhost:7842')) {
        const fallbackUrl = url.replace('//localhost:7842', '//127.0.0.1:7842');
        console.warn(`[API Proxy] Host 'localhost' unreachable; failing over to ${fallbackUrl}`);
        activeBackendUrl = 'http://127.0.0.1:7842';
        return await fetch(fallbackUrl, init);
      }
    }
    throw error;
  }
}

// SSE endpoints that need streaming responses
// NOTE: fullPath from params does NOT have a leading slash (e.g. "admin/install/stream/model_id")
// so patterns must match without assuming a leading /
const SSE_PATHS = [
  'install/stream',
  'logs/stream',
  'admin/install/stream',
  'admin/logs/stream',
];

// Broader patterns: any path ending with /stream is treated as SSE
function isSsePath(path: string): boolean {
  if (SSE_PATHS.some(sse => path.includes(sse))) return true;
  return path.endsWith('/stream');
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const params = await context.params;
  const pathSegments = params.path || [];
  const fullPath = pathSegments.join('/');
  const BACKEND_URL = getBackendUrl();
  const targetUrl = `${BACKEND_URL}/api/v1/${fullPath}${request.nextUrl.search}`;
  
  // Handle SSE endpoints with streaming
  if (isSsePath(fullPath)) {
    return streamResponse(targetUrl, request);
  }
  
  // Dynamic timeout: large binary downloads/exports get 10 minutes (600000ms), other endpoints get 3 minutes (180000ms)
  const isLargeAssetPath =
    fullPath.includes('download') ||
    fullPath.includes('export') ||
    fullPath.includes('thumbnail') ||
    fullPath.includes('file-upload') ||
    fullPath.includes('artifact_format') ||
    fullPath.includes('assets') ||
    fullPath.endsWith('.glb') ||
    fullPath.endsWith('.gltf') ||
    fullPath.endsWith('.obj') ||
    fullPath.endsWith('.zip') ||
    fullPath.endsWith('.png');

  const timeoutMs = isLargeAssetPath ? 600000 : 180000;

  try {
    const response = await fetchWithBackendFallback(targetUrl, {
      method: 'GET',
      headers: getForwardingHeaders(request),
      signal: AbortSignal.timeout(timeoutMs),
    });
    
    return await createProxyResponse(response, request);
  } catch (error) {
    console.error(`[API Proxy] GET ${fullPath} failed:`, error);
    return corsJson(
      { success: false, message: `Backend unavailable or timed out at ${BACKEND_URL}` },
      { status: 504 },
      request
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const params = await context.params;
  const pathSegments = params.path || [];
  const fullPath = pathSegments.join('/');
  const BACKEND_URL = getBackendUrl();
  const targetUrl = `${BACKEND_URL}/api/v1/${fullPath}${request.nextUrl.search}`;
  
  try {
    // Check if this is a file upload (multipart/form-data)
    const contentType = request.headers.get('content-type') || '';
    
    let body: BodyInit | undefined;
    const headers: Record<string, string> = {};
    
    
    
    // Forward authorization header if present
    const auth = request.headers.get('authorization');
    if (auth) headers['authorization'] = auth;

    const isMultipart = contentType.includes('multipart/form-data');
    if (isMultipart) {
      body = request.body || undefined;
      headers['content-type'] = contentType;
      const contentLength = request.headers.get('content-length');
      if (contentLength) headers['content-length'] = contentLength;
    } else {
      body = await request.text();
      if (contentType) headers['content-type'] = contentType;
    }
    
    const response = await fetchWithBackendFallback(targetUrl, {
      method: 'POST',
      headers,
      body: body || undefined,
      duplex: isMultipart ? 'half' : undefined,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(600000)]), // 10 minutes for generation/uploads
    });
    
    return await createProxyResponse(response, request);
  } catch (error) {
    console.error(`[API Proxy] POST ${fullPath} failed:`, error);
    return corsJson(
      { success: false, message: `Upload/POST request failed: ${error instanceof Error ? error.message : 'Unknown error'}` },
      { status: 500 },
      request
    );
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const params = await context.params;
  const pathSegments = params.path || [];
  const fullPath = pathSegments.join('/');
  const BACKEND_URL = getBackendUrl();
  const targetUrl = `${BACKEND_URL}/api/v1/${fullPath}${request.nextUrl.search}`;
  
  try {
    const body = await request.text();
    const response = await fetchWithBackendFallback(targetUrl, {
      method: 'PUT',
      headers: {
        'content-type': request.headers.get('content-type') || 'application/json',
        ...getAuthHeader(request),
      },
      body: body || undefined,
      signal: AbortSignal.timeout(30000),
    });
    
    return await createProxyResponse(response, request);
  } catch (error) {
    console.error(`[API Proxy] PUT ${fullPath} failed:`, error);
    return corsJson(
      { success: false, message: `Backend unavailable at ${BACKEND_URL} — is the backend service running?` },
      { status: 502 },
      request
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const params = await context.params;
  const pathSegments = params.path || [];
  const fullPath = pathSegments.join('/');
  const BACKEND_URL = getBackendUrl();
  const targetUrl = `${BACKEND_URL}/api/v1/${fullPath}${request.nextUrl.search}`;
  
  try {
    const response = await fetchWithBackendFallback(targetUrl, {
      method: 'DELETE',
      headers: getForwardingHeaders(request),
      signal: AbortSignal.timeout(10000),
    });
    
    return await createProxyResponse(response, request);
  } catch (error) {
    return corsJson(
      { success: false, message: `Backend unavailable at ${BACKEND_URL} — is the backend service running?` },
      { status: 502 },
      request
    );
  }
}

export async function OPTIONS(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  // Define allowed origins - only local frontend (port 3000)
  // Backend, Redis, DB, MCP are internal only
  // Users only access via port 3000
  // MCP requires token authentication
  const ALLOWED_ORIGINS = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ];

  const origin = request.headers.get('origin');
  const allowedOrigin = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Client-Info, Apikey',
    'Access-Control-Max-Age': '86400',
  };
  
  // Only set credentials if origin is explicitly allowed
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  } else {
    headers['Access-Control-Allow-Origin'] = ALLOWED_ORIGINS[0];
    // Don't set credentials for wildcard/untrusted origins
    headers['Access-Control-Allow-Credentials'] = 'false';
  }
  
  return new NextResponse(null, {
    status: 204,
    headers,
  });
}

// Helper: Get headers to forward to backend
function getForwardingHeaders(request: NextRequest): HeadersInit {
  const headers: HeadersInit = {};

  const contentType = request.headers.get('content-type');
  if (contentType) headers['content-type'] = contentType;

  const auth = request.headers.get('authorization');
  if (auth) headers['authorization'] = auth;

  return headers;
}

// Helper: Get just the auth header if present
function getAuthHeader(request: NextRequest): HeadersInit {
  const headers: HeadersInit = {};
  const auth = request.headers.get('authorization');
  if (auth) headers['authorization'] = auth;
  return headers;
}

// Helper: JSON response with proper CORS headers reflecting request origin
function corsJson(data: any, init?: ResponseInit, request?: NextRequest): NextResponse {
  const origin = request?.headers.get('origin');
  const headers = new Headers(init?.headers);
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Client-Info, Apikey');
    headers.set('Access-Control-Allow-Credentials', 'true');
  }
  return NextResponse.json(data, { ...init, headers });
}

// Helper: Create response from backend response
async function createProxyResponse(response: Response, request?: NextRequest): Promise<NextResponse> {
  const headers = new Headers();

  // Forward relevant headers.
  // CRITICAL: NEVER forward 'content-length' or 'content-encoding'!
  // Node.js fetch() automatically decompresses gzip/deflate responses from the backend.
  // If the upstream backend sent a gzipped response (e.g. FastAPI GZipMiddleware for >1000b payloads),
  // upstream content-length is the COMPRESSED size, while response.body is DECOMPRESSED.
  // Forwarding compressed content-length causes the browser to truncate the JSON payload mid-stream!
  const forwardHeaders = ['content-type', 'accept-ranges', 'content-range', 'cache-control', 'etag', 'last-modified', 'content-disposition'];
  for (const header of forwardHeaders) {
    const value = response.headers.get(header);
    if (value) headers.set(header, value);
  }

  // Forward content-length for binary assets if content-encoding is absent (allows download progress)
  const contentEncoding = response.headers.get('content-encoding');
  const contentLength = response.headers.get('content-length');
  if (contentLength && !contentEncoding) {
    headers.set('content-length', contentLength);
  }

  const origin = request?.headers.get('origin');
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Client-Info, Apikey');
    headers.set('Access-Control-Allow-Credentials', 'true');
  }

  // Stream response body directly through a TransformStream to absorb client aborts gracefully without unhandled Next.js pipe errors
  if (response.body) {
    const transform = new TransformStream();
    response.body.pipeTo(transform.writable).catch(() => {
      // Stream aborted by client or upstream timeout - safely absorbed
    });
    return new NextResponse(transform.readable, {
      status: response.status,
      headers,
    });
  }

  return new NextResponse(null, {
    status: response.status,
    headers,
  });
}

// Helper: Handle SSE streaming
async function streamResponse(targetUrl: string, request: NextRequest): Promise<NextResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 1800000); // 30 min safety timeout; jobs can run longer than 5 min

  const onDisconnect = () => {
    controller.abort();
  };
  const cleanup = () => {
    clearTimeout(timeoutId);
    request.signal?.removeEventListener('abort', onDisconnect);
  };
  request.signal?.addEventListener('abort', onDisconnect);

  try {
    const sseHeaders: Record<string, string> = {
      accept: 'text/event-stream',
      'cache-control': 'no-cache',
    };
    const authorization = request.headers.get('authorization');
    const lastEventId = request.headers.get('last-event-id');
    if (authorization) sseHeaders.authorization = authorization;
    if (lastEventId) sseHeaders['last-event-id'] = lastEventId;

    const response = await fetchWithBackendFallback(targetUrl, {
      method: 'GET',
      headers: sseHeaders,
      signal: controller.signal,
    });

    if (!response.ok) {
      cleanup();
      return corsJson(
        { success: false, message: `SSE connection failed: ${response.status}` },
        { status: response.status },
        request
      );
    }

    // Use same allowed origins list for SSE (only local frontend)
    const ALLOWED_ORIGINS = [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ];
    const origin = request.headers.get('origin');
    const allowedOrigin = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
    const headers = new Headers({
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    });
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      headers.set('access-control-allow-origin', origin);
      headers.set('access-control-allow-credentials', 'true');
    } else {
      headers.set('access-control-allow-origin', ALLOWED_ORIGINS[0]);
      headers.set('access-control-allow-credentials', 'false');
    }

    if (response.body) {
      const transform = new TransformStream();
      response.body
        .pipeTo(transform.writable, { signal: controller.signal })
        .catch(() => {})
        .finally(cleanup);
      return new NextResponse(transform.readable, {
        status: 200,
        headers,
      });
    }

    cleanup();
    return new NextResponse(null, {
      status: 200,
      headers,
    });
  } catch (error) {
    cleanup();
    controller.abort();
    console.error('[API Proxy] SSE stream failed:', error);
    return corsJson(
      { success: false, message: `SSE connection failed: ${error instanceof Error ? error.message : 'Unknown error'}` },
      { status: 502 },
      request
    );
  }
}

import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type StreamingRequestInit = RequestInit & { duplex?: 'half' };

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
];

async function proxyMcpRequest(request: NextRequest): Promise<Response> {
  const incomingPath = request.nextUrl.pathname;
  const isProtocolPath = incomingPath === '/mcp' || incomingPath === '/mcp/';
  const isUploadPath = incomingPath === '/mcp/upload';
  const isTransferPath = incomingPath.startsWith('/mcp/api/v1/');

  // Do not expose internal health or arbitrary MCP-service routes through the Studio.
  if (!isProtocolPath && !isUploadPath && !isTransferPath) {
    return Response.json({ detail: 'Not Found' }, { status: 404 });
  }

  const portText = process.env.FORMESH_MCP_PORT?.trim() || '8765';
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Response.json({ detail: 'MCP internal port configuration is invalid.' }, { status: 503 });
  }

  const upstreamUrl = new URL(request.url);
  upstreamUrl.protocol = 'http:';
  upstreamUrl.hostname = '127.0.0.1';
  upstreamUrl.port = String(port);
  upstreamUrl.pathname = isProtocolPath ? '/mcp' : incomingPath.slice('/mcp'.length) || '/';
  upstreamUrl.hash = '';

  const requestHeaders = new Headers(request.headers);
  for (const header of HOP_BY_HOP_HEADERS) requestHeaders.delete(header);
  requestHeaders.delete('host');
  requestHeaders.delete('content-length');
  requestHeaders.delete('accept-encoding');

  const init: StreamingRequestInit = {
    method: request.method,
    headers: requestHeaders,
    cache: 'no-store',
    redirect: 'manual',
    signal: request.signal,
  };
  if (request.body && request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    init.duplex = 'half';
  }

  try {
    const upstream = await fetch(upstreamUrl, init);
    const responseHeaders = new Headers(upstream.headers);
    for (const header of HOP_BY_HOP_HEADERS) responseHeaders.delete(header);

    // Node fetch may transparently decompress an upstream response.
    if (upstream.headers.has('content-encoding')) {
      responseHeaders.delete('content-encoding');
      responseHeaders.delete('content-length');
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    console.error(
      '[MCP proxy] Internal service request failed.',
      error instanceof Error ? error.message : 'Unknown error',
    );
    return Response.json({ detail: 'MCP service is unavailable.' }, { status: 502 });
  }
}

export const GET = proxyMcpRequest;
export const POST = proxyMcpRequest;
export const DELETE = proxyMcpRequest;
export const HEAD = proxyMcpRequest;
export const OPTIONS = proxyMcpRequest;

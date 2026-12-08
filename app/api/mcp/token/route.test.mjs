import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { NextRequest } from 'next/server';
import { createMcpTokenHandlers } from './token-store.ts';

const temporaryDirectories = [];

async function createHandlers() {
  const directory = await mkdtemp(join(tmpdir(), 'formesh-mcp-token-'));
  temporaryDirectories.push(directory);
  return {
    envPath: join(directory, '.env'),
    handlers: createMcpTokenHandlers(join(directory, '.env')),
  };
}

function request(action) {
  return new NextRequest('http://studio.local/api/mcp/token', {
    method: 'POST',
    headers: {
      origin: 'http://studio.local',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ action }),
  });
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(path =>
    rm(path, { recursive: true, force: true }),
  ));
});

test('generates a one-time token and status never returns the secret', async () => {
  const { handlers, envPath } = await createHandlers();
  const generated = await handlers.POST(request('generate'));
  assert.equal(generated.status, 200);
  const { token } = await generated.json();
  assert.equal(typeof token, 'string');
  assert.equal(token.length, 43);

  const contents = await readFile(envPath, 'utf8');
  assert.equal((await stat(envPath)).mode & 0o777, 0o600);
  assert.match(contents, /^FORMESH_MCP_ENABLED=true$/m);
  assert.match(contents, new RegExp('^FORMESH_MCP_TOKEN=' + token + '$', 'm'));

  const status = await handlers.GET();
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.deepEqual(statusBody, { configured: true });
  assert.equal(JSON.stringify(statusBody).includes(token), false);

  const duplicateGenerate = await handlers.POST(request('generate'));
  assert.equal(duplicateGenerate.status, 409);
});

test('rotation replaces the token and immediately changes the persisted value', async () => {
  const { handlers, envPath } = await createHandlers();
  const first = await handlers.POST(request('generate'));
  const firstToken = (await first.json()).token;
  const rotated = await handlers.POST(request('rotate'));
  assert.equal(rotated.status, 200);
  const secondToken = (await rotated.json()).token;
  assert.notEqual(secondToken, firstToken);

  const contents = await readFile(envPath, 'utf8');
  assert.equal((contents.match(/^FORMESH_MCP_TOKEN=/gm) ?? []).length, 1);
  assert.match(contents, new RegExp('^FORMESH_MCP_TOKEN=' + secondToken + '$', 'm'));
  assert.equal(contents.includes(firstToken), false);
});

test('rejects cross-origin token mutations', async () => {
  const { handlers } = await createHandlers();
  const crossOrigin = new NextRequest('http://studio.local/api/mcp/token', {
    method: 'POST',
    headers: {
      origin: 'https://attacker.example',
      'sec-fetch-site': 'cross-site',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ action: 'generate' }),
  });
  const response = await handlers.POST(crossOrigin);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { message: 'Forbidden.' });
});

test('serializes concurrent generation requests so only one token is created', async () => {
  const { handlers, envPath } = await createHandlers();
  const [first, second] = await Promise.all([
    handlers.POST(request('generate')),
    handlers.POST(request('generate')),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const contents = await readFile(envPath, 'utf8');
  assert.equal((contents.match(/^FORMESH_MCP_TOKEN=/gm) ?? []).length, 1);
});

import { randomBytes, randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { NextResponse, type NextRequest } from "next/server";

const MAX_ENV_BYTES = 1024 * 1024;
const PRIVATE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
};

type EnvSnapshot = {
  exists: boolean;
  content: string;
  values: Map<string, string>;
};

function parseEnvValue(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  const quote = value[0];
  if (quote === "'" || quote === '"') {
    if (value.length < 2 || value[value.length - 1] !== quote) {
      throw new Error("Malformed quoted environment value.");
    }
    return value.slice(1, -1);
  }
  const commentIndex = value.search(/\s+#/);
  return (commentIndex >= 0 ? value.slice(0, commentIndex) : value).trim();
}

function parseManagedValues(content: string): Map<string, string> {
  const managedKeys = new Set(["FORMESH_MCP_ENABLED", "FORMESH_MCP_TOKEN"]);
  const values = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || !managedKeys.has(match[1])) continue;
    if (values.has(match[1])) {
      throw new Error("Duplicate MCP environment entries are not allowed.");
    }
    values.set(match[1], parseEnvValue(match[2]));
  }
  return values;
}

async function readEnvSnapshot(envFilePath: string): Promise<EnvSnapshot> {
  try {
    const info = await lstat(envFilePath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_ENV_BYTES) {
      throw new Error("The project .env file is not a regular file or is too large.");
    }
    const content = await readFile(envFilePath, "utf8");
    return { exists: true, content, values: parseManagedValues(content) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { exists: false, content: "", values: new Map() };
    }
    throw error;
  }
}

function parseEnabled(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["", "0", "false", "no", "off"].includes(normalized)) return false;
  throw new Error("FORMESH_MCP_ENABLED must be true or false.");
}

async function readTokenState(envFilePath: string) {
  const snapshot = await readEnvSnapshot(envFilePath);
  const token = snapshot.exists
    ? (snapshot.values.get("FORMESH_MCP_TOKEN") ?? "")
    : (process.env.FORMESH_MCP_TOKEN ?? "").trim();
  const enabledValue = snapshot.values.has("FORMESH_MCP_ENABLED")
    ? snapshot.values.get("FORMESH_MCP_ENABLED")
    : process.env.FORMESH_MCP_ENABLED;
  const enabled = parseEnabled(enabledValue);
  return {
    configured: enabled && token.length >= 32,
  };
}

function replaceEnvValue(content: string, key: string, value: string): string {
  const lines = content.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const pattern = new RegExp("^\\s*(?:export\\s+)?" + key + "\\s*=");
  const indexes = lines.flatMap((line, index) => pattern.test(line) ? [index] : []);
  if (indexes.length > 1) {
    throw new Error("Duplicate MCP environment entries are not allowed.");
  }
  if (indexes.length === 1) {
    lines[indexes[0]] = key + "=" + value;
  } else {
    lines.push(key + "=" + value);
  }
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  return lines.join(eol) + eol;
}

async function atomicallyWriteEnvFile(envFilePath: string, content: string): Promise<void> {
  const temporaryPath = join(
    dirname(envFilePath),
    "." + basename(envFilePath) + "." + randomUUID() + ".tmp",
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.chmod(0o600);
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, envFilePath);
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function isSameOriginRequest(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const requestHost = request.headers.get("host") || request.nextUrl.host;
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim();
    const requestProtocol = forwardedProto
      ? forwardedProto + ":"
      : request.nextUrl.protocol;
    if (originUrl.host.toLowerCase() !== requestHost.toLowerCase()) return false;
    if (originUrl.protocol !== requestProtocol) return false;
    const fetchSite = request.headers.get("sec-fetch-site");
    return fetchSite === null || fetchSite === "same-origin";
  } catch {
    return false;
  }
}

async function readLimitedBody(request: NextRequest): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      totalBytes += part.value.byteLength;
      if (totalBytes > 256) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const payload = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    payload.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(payload);
}

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: PRIVATE_HEADERS });
}

export function createMcpTokenHandlers(envFilePath: string) {
  let mutationInProgress = false;

  async function GET(): Promise<NextResponse> {
    try {
      const state = await readTokenState(envFilePath);
      return json(state);
    } catch (error) {
      console.error("[MCP token] Could not read token configuration.", error);
      return json({ message: "Unable to read MCP token configuration." }, 500);
    }
  }

  async function POST(request: NextRequest): Promise<NextResponse> {
    if (!isSameOriginRequest(request)) {
      return json({ message: "Forbidden." }, 403);
    }
    const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") {
      return json({ message: "Expected an application/json request." }, 415);
    }
    if (mutationInProgress) {
      return json({ message: "Another MCP token update is already in progress." }, 409);
    }

    mutationInProgress = true;
    try {
      const body = await readLimitedBody(request);
      if (body === null) return json({ message: "Request body is too large." }, 413);

      let action: unknown;
      try {
        const parsed: unknown = JSON.parse(body);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return json({ message: "Invalid request body." }, 400);
        }
        action = (parsed as { action?: unknown }).action;
      } catch {
        return json({ message: "Invalid JSON request body." }, 400);
      }
      if (action !== "generate" && action !== "rotate") {
        return json({ message: "Action must be generate or rotate." }, 400);
      }

      const state = await readTokenState(envFilePath);
      if (action === "generate" && state.configured) {
        return json({ message: "An MCP token is already configured. Rotate it instead." }, 409);
      }
      if (action === "rotate" && !state.configured) {
        return json({ message: "No MCP token is configured. Generate one first." }, 409);
      }

      const token = randomBytes(32).toString("base64url");
      const snapshot = await readEnvSnapshot(envFilePath);
      let content = snapshot.content;
      content = replaceEnvValue(content, "FORMESH_MCP_ENABLED", "true");
      content = replaceEnvValue(content, "FORMESH_MCP_TOKEN", token);
      await atomicallyWriteEnvFile(envFilePath, content);

      // The plaintext is returned only in this one mutation response. GET never returns it.
      return json({ token });
    } catch (error) {
      console.error("[MCP token] Could not persist token configuration.", error);
      return json({ message: "Unable to save MCP token. Check the project .env file permissions." }, 500);
    } finally {
      mutationInProgress = false;
    }
  }

  return { GET, POST };
}

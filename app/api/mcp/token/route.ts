import { resolve } from "node:path";
import { createMcpTokenHandlers } from "./token-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createMcpTokenHandlers(resolve(process.cwd(), ".env"));

export const GET = handlers.GET;
export const POST = handlers.POST;

import { NextResponse } from "next/server";

export function cors(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, x-api-key, anthropic-version, anthropic-beta, content-type, x-stainless-lang, x-stainless-package-version, x-stainless-os, x-stainless-arch, x-stainless-runtime, x-stainless-runtime-version",
    "Access-Control-Max-Age": "86400",
  };
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: cors() });
}

export function jsonError(
  type: string,
  message: string,
  status: number,
): NextResponse {
  return NextResponse.json(
    { error: { message, type, code: type } },
    { status, headers: cors() },
  );
}

export function anthropicError(
  type: string,
  message: string,
  status: number,
): NextResponse {
  return NextResponse.json(
    { type: "error", error: { type, message } },
    { status, headers: cors() },
  );
}

export function jsonOk(body: unknown, init?: ResponseInit): NextResponse {
  const headers = new Headers(init?.headers);
  for (const [k, v] of Object.entries(cors())) headers.set(k, v);
  return NextResponse.json(body, { ...init, headers });
}

export function readBearer(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) {
    const value = header.slice(7).trim();
    if (value) return value;
  }
  const apiKey = req.headers.get("x-api-key");
  if (apiKey) return apiKey.trim();
  return null;
}

import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { hostAllowed } from "@/lib/egress";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_KEYS = 500;
const MIN_KEY_LEN = 3;
const MAX_KEY_LEN = 512;
const MAX_LABEL_LEN = 100;
const EXISTING_CHUNK = 100;
const UPSERT_CHUNK = 200;

interface ExistingRow {
  api_key: string;
  label: string;
  base_url: string;
  quota_check_url: string | null;
}

interface UpsertRow {
  api_key: string;
  label: string;
  base_url: string;
  quota_check_url: string | null;
}

function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

// Hashing both sides first keeps timingSafeEqual from comparing unequal-length
// buffers, so the secret's length is not leaked through an early return.
function authorized(req: Request): boolean {
  const secret = process.env.INGEST_SECRET?.trim();
  const header = req.headers.get("x-ingest-secret")?.trim();
  if (!secret || !header) return false;
  return timingSafeEqual(digest(header), digest(secret));
}

// Canonical form: no trailing slashes on the path, no fragment, query kept.
// Consumers append a path segment to this string, so a stored query or
// fragment would otherwise swallow it. Colons in the path are re-encoded by
// the serializer, which every provider accepts.
function normalizeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Reject blocked hosts (metadata/link-local) at storage time too; the
    // serving path re-checks at fetch time, which is what actually stops SSRF.
    if (!hostAllowed(url.hostname)) return null;
    url.pathname = url.pathname.replace(/\/+$/, "");
    url.hash = "";
    // A special-scheme URL serializes an empty path back to "/", so a bare
    // origin would keep a trailing slash here. Drop it explicitly.
    const path = url.pathname === "/" ? "" : url.pathname;
    return `${url.origin}${path}${url.search}`;
  } catch {
    return null;
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!process.env.INGEST_SECRET) return fail("ingest disabled", 500);
  if (!authorized(req)) return fail("Invalid ingest secret.", 401);

  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return fail("Content-Type must be application/json.", 400);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("Request body must be JSON.", 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return fail("Request body must be an object.", 400);
  }
  const record = body as Record<string, unknown>;

  if (!Array.isArray(record.keys)) return fail("keys must be an array.", 400);
  if (record.keys.length > MAX_KEYS) {
    return fail(`At most ${MAX_KEYS} keys per request.`, 400);
  }

  const keys: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < record.keys.length; i += 1) {
    const entry = record.keys[i];
    if (typeof entry !== "string") return fail(`keys[${i}] must be a string.`, 400);
    const key = entry.trim();
    if (key.length === 0) continue;
    if (key.length < MIN_KEY_LEN || key.length > MAX_KEY_LEN) {
      return fail(
        `keys[${i}] must be ${MIN_KEY_LEN}..${MAX_KEY_LEN} characters.`,
        400,
      );
    }
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  if (keys.length === 0) return fail("No usable keys supplied.", 400);

  let label: string | null = null;
  if (typeof record.label === "string") {
    const trimmed = record.label.trim();
    if (trimmed.length > MAX_LABEL_LEN) {
      return fail(`label must be at most ${MAX_LABEL_LEN} characters.`, 400);
    }
    if (trimmed.length > 0) label = trimmed;
  }

  let suppliedBase: string | null = null;
  if (record.base_url !== undefined) {
    if (typeof record.base_url !== "string") {
      return fail("base_url must be a string.", 400);
    }
    suppliedBase = normalizeUrl(record.base_url.trim());
    if (!suppliedBase) return fail("base_url must be an http(s) URL.", 400);
  }

  // null clears a stored quota URL; undefined (field omitted) carries it.
  let quotaCheckUrl: string | null | undefined;
  if (record.quota_check_url !== undefined) {
    if (record.quota_check_url === null) {
      quotaCheckUrl = null;
    } else if (typeof record.quota_check_url !== "string") {
      return fail("quota_check_url must be a string or null.", 400);
    } else if (record.quota_check_url.trim() === "") {
      quotaCheckUrl = null;
    } else {
      quotaCheckUrl = normalizeUrl(record.quota_check_url.trim());
      if (!quotaCheckUrl) {
        return fail("quota_check_url must be an http(s) URL.", 400);
      }
    }
  }

  const db = createServiceClient();

  const existing = new Map<string, ExistingRow>();
  for (const chunk of chunks(keys, EXISTING_CHUNK)) {
    const { data, error } = await db
      .from("upstream_keys")
      .select("api_key, label, base_url, quota_check_url")
      .in("api_key", chunk)
      .returns<ExistingRow[]>();
    if (error) return fail("Failed to read existing keys.", 500);
    for (const row of data ?? []) existing.set(row.api_key, row);
  }

  // The env base URL only has to cover keys that are new and arrived without an
  // explicit base_url; a re-sent key keeps the one it already has.
  let fallbackBase = suppliedBase;
  if (!fallbackBase && keys.some((key) => !existing.has(key))) {
    const envBase = process.env.INGEST_BASE_URL;
    if (!envBase) return fail("INGEST_BASE_URL is not configured.", 500);
    fallbackBase = normalizeUrl(envBase.trim());
    if (!fallbackBase) return fail("INGEST_BASE_URL is not a valid URL.", 500);
  }

  // Supplied values win; for re-sent keys the stored values are carried through
  // so an omitted field is not blanked by the upsert.
  const rows: UpsertRow[] = keys.map((apiKey) => {
    const prior = existing.get(apiKey);
    return {
      api_key: apiKey,
      label: label ?? prior?.label ?? apiKey.slice(-8),
      base_url: suppliedBase ?? prior?.base_url ?? (fallbackBase as string),
      quota_check_url:
        quotaCheckUrl === undefined
          ? (prior?.quota_check_url ?? null)
          : quotaCheckUrl,
    };
  });

  const written: string[] = [];
  for (const chunk of chunks(rows, UPSERT_CHUNK)) {
    const { data, error } = await db
      .from("upstream_keys")
      .upsert(chunk, { onConflict: "api_key", ignoreDuplicates: false })
      .select("api_key")
      .returns<{ api_key: string }[]>();
    if (error) return fail("Failed to write upstream keys.", 500);
    for (const row of data ?? []) written.push(row.api_key);
  }

  const updated = written.filter((key) => existing.has(key)).length;
  return NextResponse.json(
    { ok: true, inserted: written.length - updated, updated },
    { headers: { "Cache-Control": "no-store" } },
  );
}

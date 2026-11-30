import { NextResponse } from "next/server";
import { getSessionProfile, isAdmin } from "@/lib/auth";

const SLUG_RE = /^[a-z0-9-]{2,40}$/;
const MAX_NAME = 80;
const MAX_CATEGORY = 40;
const MAX_BADGE = 40;
const MAX_BLURB = 300;
const MAX_FEATURES = 8;
const MAX_FEATURE_LEN = 60;
const MAX_SORT = 100_000;

const COLUMNS =
  "id, slug, name, category, credits, price_vnd, list_price_vnd, badge, blurb, features, is_active, sort, created_at";

function fail(error: string, status: number): NextResponse {
  return NextResponse.json(
    { ok: false, error },
    { status, headers: { "cache-control": "no-store" } },
  );
}

async function adminGuard(): Promise<NextResponse | null> {
  const session = await getSessionProfile();
  if (!session) return fail("Sign in required.", 401);
  if (!(await isAdmin(session.userId))) return fail("Admin access required.", 403);
  return null;
}

async function bodyObject(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function trimmed(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function intOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

/** Normalises the features textarea/array into a bounded string array. */
function readFeatures(value: unknown): { features: string[] } | { error: string } {
  if (value === undefined) return { features: [] };

  const source: unknown[] = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/\r?\n/)
      : [];
  if (source.length === 0 && !Array.isArray(value) && typeof value !== "string") {
    return { error: "features must be an array or newline-separated text." };
  }

  const features: string[] = [];
  for (const item of source) {
    if (typeof item !== "string") continue;
    const line = item.trim().slice(0, MAX_FEATURE_LEN);
    if (line.length > 0) features.push(line);
  }

  if (features.length > MAX_FEATURES) {
    return { error: `features accepts at most ${MAX_FEATURES} entries.` };
  }
  return { features };
}

function discountOf(list: number | null, price: number): number | null {
  if (list === null || list <= price) return null;
  return Math.round(((list - price) / list) * 100);
}

export { SLUG_RE, MAX_NAME, MAX_CATEGORY, MAX_BADGE, MAX_BLURB, MAX_FEATURES, MAX_FEATURE_LEN, MAX_SORT, COLUMNS, fail, adminGuard, bodyObject, trimmed, intOrNull, readFeatures, discountOf };

import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { PAGE_SIZE } from "@/lib/types";
import { SLUG_RE, MAX_NAME, MAX_CATEGORY, MAX_BADGE, MAX_BLURB, MAX_FEATURES, MAX_FEATURE_LEN, MAX_SORT, COLUMNS, fail, adminGuard, bodyObject, trimmed, intOrNull, readFeatures, discountOf } from "./shared";

function parsePage(raw: string | null): number {
  const page = Number.parseInt(raw ?? "1", 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}

export async function GET(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const page = parsePage(new URL(req.url).searchParams.get("page"));
  const from = (page - 1) * PAGE_SIZE;

  const db = createServiceClient();
  const { data, error, count } = await db
    .from("products")
    .select(COLUMNS, { count: "exact" })
    .order("sort", { ascending: true })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, from + PAGE_SIZE - 1);

  if (error) return fail(error.message, 500);

  const total = count ?? 0;
  return NextResponse.json(
    {
      ok: true,
      products: data ?? [],
      page,
      pageSize: PAGE_SIZE,
      total,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export async function POST(req: Request): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  const slug = trimmed(body.slug, 40);
  if (!SLUG_RE.test(slug)) {
    return fail("slug must be 2-40 characters of a-z, 0-9 or hyphen.", 400);
  }

  const name = trimmed(body.name, MAX_NAME);
  if (!name) return fail("name is required.", 400);

  const category = trimmed(body.category, MAX_CATEGORY) || "credits";

  const credits = intOrNull(body.credits);
  if (credits === null || credits <= 0) {
    return fail("credits must be a positive whole number.", 400);
  }

  const price = intOrNull(body.price_vnd);
  if (price === null || price <= 0) {
    return fail("price_vnd must be a positive whole number.", 400);
  }

  let listPrice: number | null = null;
  if (body.list_price_vnd !== undefined && body.list_price_vnd !== null && body.list_price_vnd !== "") {
    listPrice = intOrNull(body.list_price_vnd);
    if (listPrice === null || listPrice <= price) {
      return fail("list_price_vnd must be a whole number greater than price_vnd.", 400);
    }
  }

  const badge = trimmed(body.badge, MAX_BADGE) || null;
  const blurb = trimmed(body.blurb, MAX_BLURB);

  const parsedFeatures = readFeatures(body.features);
  if ("error" in parsedFeatures) return fail(parsedFeatures.error, 400);

  let sort = 100;
  if (body.sort !== undefined && body.sort !== null && body.sort !== "") {
    const parsedSort = intOrNull(body.sort);
    if (parsedSort === null || parsedSort < 0 || parsedSort > MAX_SORT) {
      return fail(`sort must be a whole number between 0 and ${MAX_SORT}.`, 400);
    }
    sort = parsedSort;
  }

  const isActive = typeof body.is_active === "boolean" ? body.is_active : true;

  const db = createServiceClient();
  const { data, error } = await db
    .from("products")
    .insert({
      slug,
      name,
      category,
      credits,
      price_vnd: price,
      list_price_vnd: listPrice,
      badge,
      blurb,
      features: parsedFeatures.features,
      is_active: isActive,
      sort,
    })
    .select(COLUMNS)
    .maybeSingle();

  if (error) {
    if (error.code === "23505") {
      return fail(`slug "${slug}" is already in use.`, 409);
    }
    return fail(error.message, 500);
  }

  return NextResponse.json(
    { ok: true, product: data, discount: discountOf(listPrice, price) },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}

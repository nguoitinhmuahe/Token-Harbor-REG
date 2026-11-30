import { NextResponse } from "next/server";
import {
  adminGuard,
  bodyObject,
  discountOf,
  fail,
  intOrNull,
  readFeatures,
  trimmed,
  MAX_BADGE,
  MAX_BLURB,
  MAX_CATEGORY,
  MAX_NAME,
  MAX_SORT,
  SLUG_RE,
  COLUMNS,
} from "../shared";
import { createServiceClient } from "@/lib/supabase/server";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ProductRow {
  id: string;
  slug: string;
  name: string;
  category: string;
  credits: number;
  price_vnd: number;
  list_price_vnd: number | null;
  badge: string | null;
  blurb: string;
  features: string[];
  is_active: boolean;
  sort: number;
  created_at: string;
}

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail("Product not found.", 404);

  const body = await bodyObject(req);
  if (!body) return fail("Request body must be a JSON object.", 400);

  const db = createServiceClient();
  const { data: existing, error: fetchError } = await db
    .from("products")
    .select(COLUMNS)
    .eq("id", id)
    .maybeSingle<ProductRow>();

  if (fetchError) return fail(fetchError.message, 500);
  if (!existing) return fail("Product not found.", 404);

  const patch: Record<string, unknown> = {};

  if (body.slug !== undefined) {
    const slug = trimmed(body.slug, 40);
    if (!SLUG_RE.test(slug)) {
      return fail("slug must be 2-40 characters of a-z, 0-9 or hyphen.", 400);
    }
    patch.slug = slug;
  }

  if (body.name !== undefined) {
    const name = trimmed(body.name, MAX_NAME);
    if (!name) return fail("name is required.", 400);
    patch.name = name;
  }

  if (body.category !== undefined) {
    patch.category = trimmed(body.category, MAX_CATEGORY) || "credits";
  }

  if (body.credits !== undefined) {
    const credits = intOrNull(body.credits);
    if (credits === null || credits <= 0) {
      return fail("credits must be a positive whole number.", 400);
    }
    patch.credits = credits;
  }

  if (body.price_vnd !== undefined) {
    const price = intOrNull(body.price_vnd);
    if (price === null || price <= 0) {
      return fail("price_vnd must be a positive whole number.", 400);
    }
    patch.price_vnd = price;
  }

  // list_price_vnd cross-checks against whichever price ends up stored.
  if (body.list_price_vnd !== undefined) {
    const effectivePrice =
      (patch.price_vnd as number | undefined) ?? existing.price_vnd;
    if (body.list_price_vnd === null || body.list_price_vnd === "") {
      patch.list_price_vnd = null;
    } else {
      const listPrice = intOrNull(body.list_price_vnd);
      if (listPrice === null || listPrice <= effectivePrice) {
        return fail("list_price_vnd must be a whole number greater than price_vnd.", 400);
      }
      patch.list_price_vnd = listPrice;
    }
  }

  // A reduced price can invalidate an untouched list price.
  if (
    body.price_vnd !== undefined &&
    body.list_price_vnd === undefined &&
    existing.list_price_vnd !== null &&
    (patch.price_vnd as number) >= existing.list_price_vnd
  ) {
    return fail("price_vnd must stay below the existing list_price_vnd.", 400);
  }

  if (body.badge !== undefined) {
    patch.badge = trimmed(body.badge, MAX_BADGE) || null;
  }

  if (body.blurb !== undefined) {
    patch.blurb = trimmed(body.blurb, MAX_BLURB);
  }

  if (body.features !== undefined) {
    const parsedFeatures = readFeatures(body.features);
    if ("error" in parsedFeatures) return fail(parsedFeatures.error, 400);
    patch.features = parsedFeatures.features;
  }

  if (body.sort !== undefined) {
    const sort = intOrNull(body.sort);
    if (sort === null || sort < 0 || sort > MAX_SORT) {
      return fail(`sort must be a whole number between 0 and ${MAX_SORT}.`, 400);
    }
    patch.sort = sort;
  }

  if (body.is_active !== undefined) {
    if (typeof body.is_active !== "boolean") {
      return fail("is_active must be a boolean.", 400);
    }
    patch.is_active = body.is_active;
  }

  if (Object.keys(patch).length === 0) {
    return fail("Nothing to update.", 400);
  }

  const { data, error } = await db
    .from("products")
    .update(patch)
    .eq("id", id)
    .select(COLUMNS)
    .maybeSingle<ProductRow>();

  if (error) {
    if (error.code === "23505") {
      return fail("That slug is already in use.", 409);
    }
    return fail(error.message, 500);
  }
  if (!data) return fail("Product not found.", 404);

  return NextResponse.json(
    {
      ok: true,
      product: data,
      discount: discountOf(data.list_price_vnd, data.price_vnd),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const guarded = await adminGuard();
  if (guarded) return guarded;

  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return fail("Product not found.", 404);

  const db = createServiceClient();
  const { data, error } = await db
    .from("products")
    .delete()
    .eq("id", id)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error) return fail(error.message, 500);
  if (!data) return fail("Product not found.", 404);

  return NextResponse.json(
    { ok: true, id: data.id },
    { headers: { "cache-control": "no-store" } },
  );
}

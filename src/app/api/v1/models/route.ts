import { NextResponse } from "next/server";
import { publicModels } from "@/lib/models";
import { cors, preflight } from "@/lib/http";

export const maxDuration = 300;

export async function OPTIONS(): Promise<Response> {
  return preflight();
}

export async function GET(): Promise<Response> {
  const models = await publicModels();
  const data = models.map((model) => ({
    id: model.id,
    object: "model" as const,
    owned_by: "hub",
    context_window: model.context_window,
    pricing: {
      in_per_mtok: model.price_in_per_mtok,
      out_per_mtok: model.price_out_per_mtok,
    },
  }));

  return NextResponse.json(
    { object: "list", data },
    {
      headers: {
        ...cors(),
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
      },
    },
  );
}

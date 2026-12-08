// app/api/recommendations/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { cleanPlainText } from "@/lib/order-email";

interface RecommendationRow {
  id: number;
  slug: string | null;
  sku: string | null;
  name: string;
  effective_price: number | string | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  primary_image: string | null;
  in_stock: boolean | null;
}

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { searchParams } = new URL(request.url);
    const productId = Number(searchParams.get("productId") || 0);
    const supabase = getSupabaseAdmin();

    let upsellIds: number[] = [];
    let crossSellIds: number[] = [];

    if (productId > 0) {
      const { data: current } = await supabase
        .from("products")
        .select("id, meta")
        .eq("id", productId)
        .maybeSingle();

      const meta =
        typeof current?.meta === "object" && current?.meta !== null
          ? (current.meta as Record<string, unknown>)
          : {};

      if (Array.isArray(meta.upsell_ids)) {
        upsellIds = meta.upsell_ids
          .map((x) => Number(x))
          .filter((n) => Number.isFinite(n) && n > 0);
      }
      if (Array.isArray(meta.cross_sell_ids)) {
        crossSellIds = meta.cross_sell_ids
          .map((x) => Number(x))
          .filter((n) => Number.isFinite(n) && n > 0);
      }
    }

    const wantedIds = Array.from(new Set([...upsellIds, ...crossSellIds]));
    const selected: RecommendationRow[] = [];

    if (wantedIds.length > 0) {
      const { data } = await supabase
        .from("products")
        .select(
          "id, slug, sku, name, effective_price, regular_price, sale_price, primary_image, in_stock"
        )
        .in("id", wantedIds)
        .eq("published", true);

      for (const item of (data || []) as RecommendationRow[]) {
        selected.push(item);
      }
    }

    if (selected.length < 4) {
      const { data: fallback } = await supabase
        .from("products")
        .select(
          "id, slug, sku, name, effective_price, regular_price, sale_price, primary_image, in_stock"
        )
        .eq("published", true)
        .eq("in_stock", true)
        .neq("id", productId || 0)
        .order("id", { ascending: false })
        .limit(8);

      const seen = new Set(selected.map((p) => Number(p.id)));
      for (const item of (fallback || []) as RecommendationRow[]) {
        if (!seen.has(Number(item.id))) {
          selected.push(item);
          seen.add(Number(item.id));
        }
        if (selected.length >= 6) break;
      }
    }

    const cleaned: RecommendationRow[] = selected.map((p) => ({
      id: Number(p.id),
      slug: p.slug,
      sku: p.sku,
      name: cleanPlainText(String(p.name || "")),
      effective_price: p.effective_price,
      regular_price: p.regular_price,
      sale_price: p.sale_price,
      primary_image: p.primary_image,
      in_stock: p.in_stock,
    }));

    return NextResponse.json({
      upsells: cleaned.filter((p) => upsellIds.includes(Number(p.id))),
      crossSells: cleaned.filter((p) => crossSellIds.includes(Number(p.id))),
      items: cleaned.slice(0, 6),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load recommendations." },
      { status: 500 }
    );
  }
}
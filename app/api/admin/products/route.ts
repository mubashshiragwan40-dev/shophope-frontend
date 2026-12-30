// app/api/admin/products/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { cleanPlainText } from "@/lib/order-email";

const COOKIE_NAME = "shophope_admin_session";

function isAuthorized(request: Request): boolean {
  const secret = process.env.ADMIN_IMPORT_TOKEN;
  if (!secret) return false;
  const authHeader = request.headers.get("authorization") || "";
  const tokenHeader = request.headers.get("x-admin-token") || "";
  if (authHeader === `Bearer ${secret}` || tokenHeader === secret) return true;

  const cookieHeader = request.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1 && part.slice(0, idx).trim() === COOKIE_NAME) {
      return decodeURIComponent(part.slice(idx + 1).trim()) === secret;
    }
  }
  return false;
}

function toSlug(input: string): string {
  return input
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function toPrice(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : parseFloat(String(val));
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(3)) : null;
}

function toStockQty(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = parseInt(String(val), 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export async function GET(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data: products, error } = await supabase
      .from("products")
      .select("*")
      .order("id", { ascending: false })
      .limit(1000);

    if (error) throw new Error(error.message);

    const ids = (products || []).map((p: { id: number }) => p.id);
    const varsByProd = new Map<number, unknown[]>();
    if (ids.length > 0) {
      const { data: variations } = await supabase
        .from("product_variations")
        .select("*")
        .in("product_id", ids)
        .order("id", { ascending: true });

      for (const v of variations || []) {
        const pid = Number((v as { product_id: number }).product_id);
        const arr = varsByProd.get(pid) || [];
        arr.push(v);
        varsByProd.set(pid, arr);
      }
    }

    const merged = (products || []).map((p: Record<string, unknown>) => ({
      ...p,
      name: cleanPlainText(String(p.name || "")),
      description: cleanPlainText(String(p.description || "")),
      short_description: cleanPlainText(String(p.short_description || "")),
      variations: varsByProd.get(Number(p.id)) || [],
    }));

    return NextResponse.json({ products: merged });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load products." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      name: string;
      sku?: string;
      product_type?: "simple" | "variable";
      regular_price?: number | string | null;
      sale_price?: number | string | null;
      stock_qty?: number | string | null;
      in_stock?: boolean;
      published?: boolean;
      short_description?: string;
      description?: string;
      gallery_images?: string[];
      tags?: string[];
      upsell_ids?: number[];
      cross_sell_ids?: number[];
      variations?: Array<{
        name: string;
        sku?: string;
        regular_price?: number | string | null;
        sale_price?: number | string | null;
        stock_qty?: number | string | null;
        image_url?: string | null;
        in_stock?: boolean;
        published?: boolean;
      }>;
    };

    if (!body.name?.trim()) {
      return NextResponse.json({ error: "Product name is required." }, { status: 400 });
    }

    const cleanName = cleanPlainText(body.name);
    const sku =
      body.sku?.trim() ||
      `SKU-${toSlug(cleanName)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const slug = toSlug(`${cleanName}-${sku}`);
    const gallery = (body.gallery_images || []).map((u) => u.trim()).filter(Boolean);
    const hasVars = (body.variations?.length || 0) > 0;
    const pType = hasVars ? "variable" : body.product_type || "simple";
    const parsedStock = toStockQty(body.stock_qty);

    const supabase = getSupabaseAdmin();
    const { data: created, error } = await supabase
      .from("products")
      .insert({
        sku,
        slug,
        name: cleanName,
        product_type: pType,
        published: body.published ?? true,
        in_stock: parsedStock === 0 ? false : (body.in_stock ?? true),
        stock_qty: parsedStock,
        regular_price: toPrice(body.regular_price),
        sale_price: toPrice(body.sale_price),
        primary_image: gallery[0] || null,
        gallery_images: gallery,
        short_description: body.short_description ? cleanPlainText(body.short_description) : null,
        description: body.description ? cleanPlainText(body.description) : null,
        tags: body.tags || [],
        meta: {
          upsell_ids: body.upsell_ids || [],
          cross_sell_ids: body.cross_sell_ids || [],
        },
        updated_at: new Date().toISOString(),
      })
      .select("*")
      .single();

    if (error || !created) {
      throw new Error(error?.message || "Failed to create product.");
    }

    if (hasVars && body.variations) {
      const varRows = body.variations.map((v, idx) => {
        const vStock = toStockQty(v.stock_qty);
        return {
          product_id: created.id,
          sku: v.sku?.trim() || `${sku}-V${idx + 1}-${Math.floor(10 + Math.random() * 89)}`,
          name: cleanPlainText(v.name) || `${cleanName} - Var ${idx + 1}`,
          published: v.published ?? true,
          in_stock: vStock === 0 ? false : (v.in_stock ?? true),
          stock_qty: vStock,
          regular_price: toPrice(v.regular_price) ?? toPrice(body.regular_price),
          sale_price: toPrice(v.sale_price) ?? toPrice(body.sale_price),
          image_url: v.image_url?.trim() || gallery[0] || null,
          attributes: [],
        };
      });

      const { error: varErr } = await supabase
        .from("product_variations")
        .upsert(varRows, { onConflict: "sku" });
      if (varErr) throw new Error(varErr.message);

      try {
        await supabase.rpc("sync_variable_product_summary", { p_product_id: created.id });
      } catch {
        // Ignore if RPC is absent
      }
    }

    return NextResponse.json({ success: true, product: created }, { status: 201 });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Product create error." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      id: number;
      name?: string;
      regular_price?: number | string | null;
      sale_price?: number | string | null;
      stock_qty?: number | string | null;
      in_stock?: boolean;
      published?: boolean;
      primary_image?: string | null;
      gallery_images?: string[];
      description?: string;
      tags?: string[];
      upsell_ids?: number[];
      cross_sell_ids?: number[];
      deletedVariationIds?: number[];
      updatedVariations?: Array<{
        id: number;
        name: string;
        sku?: string;
        regular_price: number | string | null;
        sale_price: number | string | null;
        stock_qty: number | string | null;
        image_url?: string | null;
        in_stock: boolean;
        published: boolean;
      }>;
      newVariation?: {
        name: string;
        sku?: string;
        regular_price?: number | string | null;
        sale_price?: number | string | null;
        stock_qty?: number | string | null;
        image_url?: string | null;
        in_stock?: boolean;
        published?: boolean;
      };
    };

    if (!body.id) {
      return NextResponse.json({ error: "Product id is required." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: existing, error: fetchErr } = await supabase
      .from("products")
      .select("id, meta, primary_image, gallery_images, product_type")
      .eq("id", body.id)
      .single();

    if (fetchErr || !existing) {
      throw new Error(fetchErr?.message || "Product not found.");
    }

    const existingMeta =
      typeof existing.meta === "object" && existing.meta !== null
        ? (existing.meta as Record<string, unknown>)
        : {};

    const gallery = body.gallery_images
      ? body.gallery_images.map((u) => u.trim()).filter(Boolean)
      : undefined;

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.name !== undefined) patch.name = cleanPlainText(body.name);
    if (body.regular_price !== undefined) patch.regular_price = toPrice(body.regular_price);
    if (body.sale_price !== undefined) patch.sale_price = toPrice(body.sale_price);
    if (body.in_stock !== undefined) patch.in_stock = body.in_stock;
    if (body.published !== undefined) patch.published = body.published;
    if (body.description !== undefined) {
      patch.description = cleanPlainText(body.description);
      patch.short_description = cleanPlainText(body.description).slice(0, 140);
    }
    if (body.tags !== undefined) patch.tags = body.tags;
    if (body.stock_qty !== undefined) {
      const nextStock = toStockQty(body.stock_qty);
      patch.stock_qty = nextStock;
      if (body.in_stock === undefined && nextStock !== null) {
        patch.in_stock = nextStock > 0;
      }
    }
    if (gallery !== undefined) {
      patch.gallery_images = gallery;
      patch.primary_image =
        body.primary_image && gallery.includes(body.primary_image)
          ? body.primary_image
          : gallery[0] ?? null;
    } else if (body.primary_image !== undefined) {
      patch.primary_image = body.primary_image;
    }

    if (body.upsell_ids !== undefined || body.cross_sell_ids !== undefined) {
      patch.meta = {
        ...existingMeta,
        ...(body.upsell_ids !== undefined ? { upsell_ids: body.upsell_ids } : {}),
        ...(body.cross_sell_ids !== undefined ? { cross_sell_ids: body.cross_sell_ids } : {}),
      };
    }

    let touchedVariations = false;

    const deletedIds = Array.from(
      new Set(
        (body.deletedVariationIds || [])
          .map((n) => Number(n))
          .filter((n) => Number.isFinite(n) && n > 0)
      )
    );
    if (deletedIds.length > 0) {
      touchedVariations = true;
      const { error: delVarErr } = await supabase
        .from("product_variations")
        .delete()
        .eq("product_id", body.id)
        .in("id", deletedIds);
      if (delVarErr) {
        throw new Error(`Variant delete failed: ${delVarErr.message}`);
      }
    }

    if (Array.isArray(body.updatedVariations) && body.updatedVariations.length > 0) {
      touchedVariations = true;
      for (const v of body.updatedVariations) {
        const vStock = toStockQty(v.stock_qty);
        const { error: vUpdErr } = await supabase
          .from("product_variations")
          .update({
            name: cleanPlainText(v.name),
            ...(v.sku ? { sku: v.sku.trim() } : {}),
            regular_price: toPrice(v.regular_price),
            sale_price: toPrice(v.sale_price),
            stock_qty: vStock,
            in_stock: vStock === 0 ? false : v.in_stock,
            published: v.published,
            image_url: v.image_url?.trim() || null,
          })
          .eq("id", v.id);

        if (vUpdErr) {
          throw new Error(`Variant update failed: ${vUpdErr.message}`);
        }
      }
    }

    if (body.newVariation?.name?.trim()) {
      touchedVariations = true;
      patch.product_type = "variable";
      const nvStock = toStockQty(body.newVariation.stock_qty);
      const { error: nvErr } = await supabase.from("product_variations").insert({
        product_id: body.id,
        sku:
          body.newVariation.sku?.trim() ||
          `VAR-${body.id}-${Date.now().toString().slice(-4)}`,
        name: cleanPlainText(body.newVariation.name),
        published: body.newVariation.published ?? true,
        in_stock: nvStock === 0 ? false : (body.newVariation.in_stock ?? true),
        stock_qty: nvStock,
        regular_price: toPrice(body.newVariation.regular_price),
        sale_price: toPrice(body.newVariation.sale_price),
        image_url: body.newVariation.image_url?.trim() || null,
      });
      if (nvErr) throw new Error(`New variant insert failed: ${nvErr.message}`);
    }

    if (touchedVariations) {
      const { count: remainingVars } = await supabase
        .from("product_variations")
        .select("id", { count: "exact", head: true })
        .eq("product_id", body.id);
      if ((remainingVars ?? 0) === 0) {
        patch.product_type = "simple";
      }
    }

    const { data: updated, error } = await supabase
      .from("products")
      .update(patch)
      .eq("id", body.id)
      .select("*")
      .single();

    if (error || !updated) {
      throw new Error(error?.message || "Failed to update product.");
    }

    if (touchedVariations || existing.product_type === "variable") {
      try {
        await supabase.rpc("sync_variable_product_summary", { p_product_id: body.id });
      } catch {
        // Ignore if RPC is absent
      }
    }

    return NextResponse.json({ success: true, product: updated });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Product update error." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    let ids: number[] = [];

    const idParam = searchParams.get("id");
    const idsParam = searchParams.get("ids");

    if (idsParam) {
      ids = idsParam
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
    } else if (idParam) {
      const single = Number(idParam);
      if (Number.isFinite(single) && single > 0) ids = [single];
    } else {
      const body = (await request.json().catch(() => ({}))) as { ids?: unknown };
      if (Array.isArray(body.ids)) {
        ids = body.ids
          .map((v) => Number(v))
          .filter((n) => Number.isFinite(n) && n > 0);
      }
    }

    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return NextResponse.json(
        { error: "Provide at least one valid product id." },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();

    const { error: varDelErr } = await supabase
      .from("product_variations")
      .delete()
      .in("product_id", uniqueIds);
    if (varDelErr) throw new Error(varDelErr.message);

    const { error: prodDelErr } = await supabase
      .from("products")
      .delete()
      .in("id", uniqueIds);
    if (prodDelErr) throw new Error(prodDelErr.message);

    return NextResponse.json({ success: true, deletedCount: uniqueIds.length });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Delete failed." },
      { status: 500 }
    );
  }
}
// app/api/admin/products/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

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
      .limit(150);

    if (error) throw new Error(error.message);

    const ids = (products || []).map((p: { id: number }) => p.id);
    const varsByProd = new Map<number, unknown[]>();
    if (ids.length > 0) {
      const { data: variations } = await supabase
        .from("product_variations")
        .select("*")
        .in("product_id", ids);

      for (const v of variations || []) {
        const pid = Number((v as { product_id: number }).product_id);
        const arr = varsByProd.get(pid) || [];
        arr.push(v);
        varsByProd.set(pid, arr);
      }
    }

    const merged = (products || []).map((p: Record<string, unknown>) => ({
      ...p,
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
      variations?: Array<{
        name: string;
        sku?: string;
        regular_price?: number | string | null;
        sale_price?: number | string | null;
        stock_qty?: number | string | null;
        image_url?: string | null;
        attributes?: Array<{ name: string; value: string }>;
      }>;
    };

    if (!body.name?.trim()) {
      return NextResponse.json({ error: "Product name is required." }, { status: 400 });
    }

    const sku =
      body.sku?.trim() ||
      `SKU-${toSlug(body.name)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const slug = toSlug(`${body.name}-${sku}`);
    const gallery = (body.gallery_images || []).map((u) => u.trim()).filter(Boolean);
    const hasVars = (body.variations?.length || 0) > 0;
    const pType = hasVars ? "variable" : body.product_type || "simple";

    const supabase = getSupabaseAdmin();
    const { data: created, error } = await supabase
      .from("products")
      .insert({
        sku,
        slug,
        name: body.name.trim(),
        product_type: pType,
        published: body.published ?? true,
        in_stock: body.in_stock ?? true,
        stock_qty:
          body.stock_qty !== undefined && body.stock_qty !== null && body.stock_qty !== ""
            ? parseInt(String(body.stock_qty), 10)
            : null,
        regular_price: toPrice(body.regular_price),
        sale_price: toPrice(body.sale_price),
        primary_image: gallery[0] || null,
        gallery_images: gallery,
        short_description: body.short_description?.trim() || null,
        description: body.description?.trim() || null,
        tags: body.tags || [],
        updated_at: new Date().toISOString(),
      })
      .select("*")
      .single();

    if (error || !created) {
      throw new Error(error?.message || "Failed to create product.");
    }

    if (hasVars && body.variations) {
      const varRows = body.variations.map((v, idx) => ({
        product_id: created.id,
        sku: v.sku?.trim() || `${sku}-V${idx + 1}`,
        name: v.name.trim() || `${created.name} - Var ${idx + 1}`,
        published: true,
        in_stock: true,
        stock_qty:
          v.stock_qty !== undefined && v.stock_qty !== null && v.stock_qty !== ""
            ? parseInt(String(v.stock_qty), 10)
            : null,
        regular_price: toPrice(v.regular_price) ?? toPrice(body.regular_price),
        sale_price: toPrice(v.sale_price) ?? toPrice(body.sale_price),
        image_url: v.image_url?.trim() || gallery[0] || null,
        attributes: v.attributes || [],
      }));

      await supabase.from("product_variations").upsert(varRows, { onConflict: "sku" });
      try {
        await supabase.rpc("sync_variable_product_summary", { p_product_id: created.id });
      } catch {
        // Ignore if RPC is not defined in this environment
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
      newVariation?: {
        name: string;
        sku?: string;
        regular_price?: number | string | null;
        sale_price?: number | string | null;
        stock_qty?: number | string | null;
        image_url?: string | null;
      };
    };

    if (!body.id) {
      return NextResponse.json({ error: "Product id is required." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const gallery = body.gallery_images
      ? body.gallery_images.map((u) => u.trim()).filter(Boolean)
      : undefined;

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.regular_price !== undefined) patch.regular_price = toPrice(body.regular_price);
    if (body.sale_price !== undefined) patch.sale_price = toPrice(body.sale_price);
    if (body.in_stock !== undefined) patch.in_stock = body.in_stock;
    if (body.published !== undefined) patch.published = body.published;
    if (body.stock_qty !== undefined) {
      patch.stock_qty =
        body.stock_qty === null || body.stock_qty === ""
          ? null
          : parseInt(String(body.stock_qty), 10);
    }
    if (gallery !== undefined) {
      patch.gallery_images = gallery;
      patch.primary_image = body.primary_image ?? gallery[0] ?? null;
    } else if (body.primary_image !== undefined) {
      patch.primary_image = body.primary_image;
    }

    if (body.newVariation?.name?.trim()) {
      patch.product_type = "variable";
      await supabase.from("product_variations").insert({
        product_id: body.id,
        sku: body.newVariation.sku?.trim() || `VAR-${body.id}-${Date.now().toString().slice(-4)}`,
        name: body.newVariation.name.trim(),
        published: true,
        in_stock: true,
        stock_qty:
          body.newVariation.stock_qty !== undefined &&
          body.newVariation.stock_qty !== null &&
          body.newVariation.stock_qty !== ""
            ? parseInt(String(body.newVariation.stock_qty), 10)
            : null,
        regular_price: toPrice(body.newVariation.regular_price),
        sale_price: toPrice(body.newVariation.sale_price),
        image_url: body.newVariation.image_url?.trim() || null,
      });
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
    const idParam = searchParams.get("id");
    const id = idParam ? Number(idParam) : 0;
    if (!id) {
      return NextResponse.json({ error: "Valid product id is required." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    await supabase.from("product_variations").delete().eq("product_id", id);
    const { error } = await supabase.from("products").delete().eq("id", id);
    if (error) throw new Error(error.message);

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Delete failed." },
      { status: 500 }
    );
  }
}
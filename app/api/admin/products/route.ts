// app/api/admin/products/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { cleanPlainText } from "@/lib/order-email";

const COOKIE_NAME = "shophope_admin_session";

interface VariationAttributeInput {
  name?: string;
  option?: string;
  value?: string;
}

interface VariationPayloadInput {
  id?: number;
  name?: string;
  sku?: string;
  color?: string | null;
  size?: string | null;
  regular_price?: number | string | null;
  sale_price?: number | string | null;
  stock_qty?: number | string | null;
  image_url?: string | null;
  in_stock?: boolean;
  published?: boolean;
  attributes?: VariationAttributeInput[];
}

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

function parseColorSizeFromLabel(
  rawName: string,
  parentName?: string
): { color: string | null; size: string | null } {
  const cleaned = cleanPlainText(rawName);
  if (!cleaned) return { color: null, size: null };
  const pName = cleanPlainText(parentName);
  const withoutParent =
    pName && cleaned.toLowerCase().startsWith(pName.toLowerCase())
      ? cleaned.slice(pName.length).replace(/^[\s\-–—:|]+/, "").trim()
      : cleaned;

  const parts = withoutParent
    .split(/\s*(?:\||\/|\s[-–—]\s)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    return { color: parts[0], size: parts[1] };
  }

  const knownSizes = new Set([
    "xxs",
    "xs",
    "s",
    "small",
    "m",
    "medium",
    "l",
    "large",
    "xl",
    "xxl",
    "2xl",
    "3xl",
    "free size",
    "onesize",
  ]);
  const lower = withoutParent.toLowerCase();
  if (knownSizes.has(lower)) {
    return { color: null, size: withoutParent };
  }
  return { color: withoutParent, size: null };
}

function buildVariationAttributes(
  v: VariationPayloadInput,
  parentName: string
): {
  attributes: Array<{ name: string; option: string }>;
  color: string | null;
  size: string | null;
} {
  const parsed = parseColorSizeFromLabel(v.name || "", parentName);
  let color =
    typeof v.color === "string" && v.color.trim()
      ? cleanPlainText(v.color)
      : parsed.color;
  let size =
    typeof v.size === "string" && v.size.trim()
      ? cleanPlainText(v.size)
      : parsed.size;

  const normalized: Array<{ name: string; option: string }> = [];
  if (Array.isArray(v.attributes)) {
    for (const attr of v.attributes) {
      const aName = cleanPlainText(attr?.name || "");
      const aVal = cleanPlainText(attr?.option || attr?.value || "");
      if (!aName || !aVal) continue;
      normalized.push({ name: aName, option: aVal });
      if (aName.toLowerCase() === "color" && !color) color = aVal;
      if (aName.toLowerCase() === "size" && !size) size = aVal;
    }
  }

  if (color && !normalized.some((a) => a.name.toLowerCase() === "color")) {
    normalized.push({ name: "Color", option: color });
  }
  if (size && !normalized.some((a) => a.name.toLowerCase() === "size")) {
    normalized.push({ name: "Size", option: size });
  }

  return { attributes: normalized, color, size };
}

function buildProductAttributesFromVariations(
  variations: Array<{ attributes?: unknown; name?: string }>,
  parentName: string
): Array<{ id: number; name: string; position: number; visible: boolean; variation: boolean; options: string[] }> {
  const colorSet = new Set<string>();
  const sizeSet = new Set<string>();

  for (const v of variations) {
    const attrs = Array.isArray(v.attributes) ? v.attributes : [];
    let foundAttr = false;
    for (const a of attrs) {
      const obj = a as { name?: string; option?: string; value?: string };
      const k = String(obj?.name || "").trim().toLowerCase();
      const val = cleanPlainText(obj?.option || obj?.value || "");
      if (!val) continue;
      if (k === "color") {
        colorSet.add(val);
        foundAttr = true;
      } else if (k === "size") {
        sizeSet.add(val);
        foundAttr = true;
      }
    }
    if (!foundAttr && v.name) {
      const parsed = parseColorSizeFromLabel(v.name, parentName);
      if (parsed.color) colorSet.add(parsed.color);
      if (parsed.size) sizeSet.add(parsed.size);
    }
  }

  const out: Array<{
    id: number;
    name: string;
    position: number;
    visible: boolean;
    variation: boolean;
    options: string[];
  }> = [];

  if (colorSet.size > 0) {
    out.push({
      id: 1,
      name: "Color",
      position: 0,
      visible: true,
      variation: true,
      options: Array.from(colorSet),
    });
  }
  if (sizeSet.size > 0) {
    out.push({
      id: 2,
      name: "Size",
      position: 1,
      visible: true,
      variation: true,
      options: Array.from(sizeSet),
    });
  }

  return out;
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
    const varsByProd = new Map<number, Array<Record<string, unknown>>>();
    if (ids.length > 0) {
      const { data: variations } = await supabase
        .from("product_variations")
        .select("*")
        .in("product_id", ids)
        .order("id", { ascending: true });

      for (const v of variations || []) {
        const row = v as Record<string, unknown>;
        const pid = Number(row.product_id);
        const arr = varsByProd.get(pid) || [];
        arr.push(row);
        varsByProd.set(pid, arr);
      }
    }

    const merged = (products || []).map((p: Record<string, unknown>) => {
      const parentName = cleanPlainText(String(p.name || ""));
      const rawVars = varsByProd.get(Number(p.id)) || [];
      const enrichedVars = rawVars.map((v) => {
        const built = buildVariationAttributes(
          {
            name: String(v.name || ""),
            attributes: Array.isArray(v.attributes)
              ? (v.attributes as VariationAttributeInput[])
              : [],
          },
          parentName
        );
        return {
          ...v,
          color: built.color,
          size: built.size,
        };
      });

      return {
        ...p,
        name: parentName,
        description: cleanPlainText(String(p.description || "")),
        short_description: cleanPlainText(String(p.short_description || "")),
        variations: enrichedVars,
      };
    });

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
      variations?: VariationPayloadInput[];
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

    const builtVarRows = hasVars && body.variations
      ? body.variations.map((v, idx) => {
          const vStock = toStockQty(v.stock_qty);
          const attrInfo = buildVariationAttributes(v, cleanName);
          const label =
            cleanPlainText(v.name || "") ||
            [attrInfo.color, attrInfo.size].filter(Boolean).join(" - ") ||
            `${cleanName} - Var ${idx + 1}`;
          return {
            sku: v.sku?.trim() || `${sku}-V${idx + 1}-${Math.floor(10 + Math.random() * 89)}`,
            name: label,
            published: v.published ?? true,
            in_stock: vStock === 0 ? false : (v.in_stock ?? true),
            stock_qty: vStock,
            regular_price: toPrice(v.regular_price) ?? toPrice(body.regular_price),
            sale_price: toPrice(v.sale_price) ?? toPrice(body.sale_price),
            image_url: v.image_url?.trim() || gallery[0] || null,
            attributes: attrInfo.attributes,
          };
        })
      : [];

    const productAttributes = hasVars
      ? buildProductAttributesFromVariations(builtVarRows, cleanName)
      : [];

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
        attributes: productAttributes,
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

    if (builtVarRows.length > 0) {
      const varRows = builtVarRows.map((row) => ({
        ...row,
        product_id: created.id,
      }));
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
      updatedVariations?: VariationPayloadInput[];
      newVariation?: VariationPayloadInput;
    };

    if (!body.id) {
      return NextResponse.json({ error: "Product id is required." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: existing, error: fetchErr } = await supabase
      .from("products")
      .select("id, name, meta, primary_image, gallery_images, product_type")
      .eq("id", body.id)
      .single();

    if (fetchErr || !existing) {
      throw new Error(fetchErr?.message || "Product not found.");
    }

    const effectiveParentName =
      body.name !== undefined
        ? cleanPlainText(body.name)
        : cleanPlainText(String(existing.name || ""));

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
    if (body.name !== undefined) patch.name = effectiveParentName;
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
        if (!v.id) continue;
        const vStock = toStockQty(v.stock_qty);
        const attrInfo = buildVariationAttributes(v, effectiveParentName);
        const { error: vUpdErr } = await supabase
          .from("product_variations")
          .update({
            name: cleanPlainText(v.name || ""),
            ...(v.sku ? { sku: v.sku.trim() } : {}),
            regular_price: toPrice(v.regular_price),
            sale_price: toPrice(v.sale_price),
            stock_qty: vStock,
            in_stock: vStock === 0 ? false : (v.in_stock ?? true),
            published: v.published ?? true,
            image_url: v.image_url?.trim() || null,
            attributes: attrInfo.attributes,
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
      const attrInfo = buildVariationAttributes(body.newVariation, effectiveParentName);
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
        attributes: attrInfo.attributes,
      });
      if (nvErr) throw new Error(`New variant insert failed: ${nvErr.message}`);
    }

    if (touchedVariations) {
      const { data: remainingVars } = await supabase
        .from("product_variations")
        .select("id, name, attributes")
        .eq("product_id", body.id);

      const list = remainingVars || [];
      if (list.length === 0) {
        patch.product_type = "simple";
        patch.attributes = [];
      } else {
        patch.product_type = "variable";
        patch.attributes = buildProductAttributesFromVariations(
          list as Array<{ attributes?: unknown; name?: string }>,
          effectiveParentName
        );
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
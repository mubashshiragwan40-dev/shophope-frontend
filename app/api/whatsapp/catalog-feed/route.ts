// app/api/whatsapp/catalog-feed/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/$/, "") ||
  "https://shophope.online";

function csvEscape(val: unknown): string {
  const s = String(val ?? "").replace(/\r?\n/g, " ").trim();
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function formatKwd(val: unknown): string | null {
  const n = typeof val === "number" ? val : parseFloat(String(val ?? ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return `${n.toFixed(3)} KWD`;
}

export async function GET(): Promise<NextResponse> {
  try {
    const supabase = getSupabaseAdmin();

    const { data: products, error: prodErr } = await supabase
      .from("products")
      .select(
        "id, sku, slug, name, product_type, published, in_stock, stock_qty, regular_price, sale_price, primary_image, gallery_images, short_description, description"
      )
      .eq("published", true)
      .order("id", { ascending: false })
      .limit(5000);

    if (prodErr) throw new Error(prodErr.message);

    const productIds = (products || []).map((p) => p.id as number);
    const varsByProduct = new Map<number, Array<Record<string, unknown>>>();

    if (productIds.length > 0) {
      const { data: variations } = await supabase
        .from("product_variations")
        .select(
          "id, product_id, sku, name, published, in_stock, stock_qty, regular_price, sale_price, image_url"
        )
        .in("product_id", productIds)
        .eq("published", true)
        .order("id", { ascending: true });

      for (const v of variations || []) {
        const row = v as Record<string, unknown>;
        const pid = Number(row.product_id);
        const list = varsByProduct.get(pid) || [];
        list.push(row);
        varsByProduct.set(pid, list);
      }
    }

    const headers = [
      "id",
      "item_group_id",
      "title",
      "description",
      "availability",
      "condition",
      "price",
      "sale_price",
      "link",
      "image_link",
      "brand",
    ];

    const lines: string[] = [headers.join(",")];

    for (const p of products || []) {
      const pid = Number(p.id);
      const vars = varsByProduct.get(pid) || [];
      const baseTitle = String(p.name || "Product").trim();
      const baseDesc = String(
        p.short_description || p.description || baseTitle
      )
        .trim()
        .slice(0, 5000);
      const link = p.slug
        ? `${SITE_URL}/product/${p.slug}`
        : `${SITE_URL}/shop`;
      const gallery = Array.isArray(p.gallery_images)
        ? (p.gallery_images as string[])
        : [];
      const defaultImg = String(p.primary_image || gallery[0] || "").trim();

      if (vars.length > 0) {
        for (const v of vars) {
          const vReg = formatKwd(v.regular_price ?? p.regular_price);
          if (!vReg) continue; // Skip items without valid price
          const vSale = formatKwd(v.sale_price ?? p.sale_price);
          const vStock =
            typeof v.stock_qty === "number" ? v.stock_qty : null;
          const isAvail =
            v.in_stock === true && (vStock === null || vStock > 0);
          const vImg = String(v.image_url || defaultImg).trim();
          if (!vImg) continue;

          const vSku = String(v.sku || `VAR-${v.id}`).trim();
          const vName = String(v.name || "").trim();
          const title = vName
            ? vName.toLowerCase().startsWith(baseTitle.toLowerCase())
              ? vName
              : `${baseTitle} - ${vName}`
            : baseTitle;

          lines.push(
            [
              csvEscape(vSku),
              csvEscape(p.sku || `PROD-${pid}`),
              csvEscape(title),
              csvEscape(baseDesc),
              isAvail ? "in stock" : "out of stock",
              "new",
              csvEscape(vReg),
              csvEscape(vSale && vSale !== vReg ? vSale : ""),
              csvEscape(link),
              csvEscape(vImg),
              "Shop & Hope",
            ].join(",")
          );
        }
      } else {
        const regPrice = formatKwd(p.regular_price);
        if (!regPrice || !defaultImg) continue;
        const salePrice = formatKwd(p.sale_price);
        const stock = typeof p.stock_qty === "number" ? p.stock_qty : null;
        const isAvail = p.in_stock === true && (stock === null || stock > 0);

        lines.push(
          [
            csvEscape(p.sku || `PROD-${pid}`),
            csvEscape(p.sku || `PROD-${pid}`),
            csvEscape(baseTitle),
            csvEscape(baseDesc),
            isAvail ? "in stock" : "out of stock",
            "new",
            csvEscape(regPrice),
            csvEscape(salePrice && salePrice !== regPrice ? salePrice : ""),
            csvEscape(link),
            csvEscape(defaultImg),
            "Shop & Hope",
          ].join(",")
        );
      }
    }

    return new NextResponse(lines.join("\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Cache-Control": "public, max-age=300",
      },
    });
  } catch (err: unknown) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to generate WhatsApp catalog feed.",
      },
      { status: 500 }
    );
  }
}
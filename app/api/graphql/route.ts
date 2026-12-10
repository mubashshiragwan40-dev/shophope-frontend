// app/api/graphql/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

interface GraphqlBody {
  query?: string;
  operationName?: string;
  variables?: Record<string, unknown>;
}

interface ProductRow {
  id: number;
  sku: string;
  slug: string;
  name: string;
  product_type: string | null;
  published: boolean | null;
  is_featured: boolean | null;
  short_description: string | null;
  description: string | null;
  in_stock: boolean | null;
  stock_qty: number | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  primary_image: string | null;
  gallery_images: string[] | null;
  tags: string[] | null;
  attributes: unknown;
}

interface VariationRow {
  id: number;
  product_id: number;
  sku: string;
  name: string;
  published: boolean | null;
  in_stock: boolean | null;
  stock_qty: number | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  image_url: string | null;
  attributes: unknown;
}

interface CategoryRow {
  id: number;
  name: string;
  slug: string;
  parent_id: number | null;
}

function fmtKd(val: unknown): string {
  const num = typeof val === "number" ? val : parseFloat(String(val ?? "0"));
  const safe = Number.isFinite(num) ? num : 0;
  return `KD ${safe.toFixed(3)}`;
}

function formatProductNode(prod: ProductRow, variations: VariationRow[]) {
  const activePrice =
    prod.sale_price !== null && prod.sale_price !== undefined && String(prod.sale_price) !== ""
      ? prod.sale_price
      : prod.regular_price;

  const images = Array.isArray(prod.gallery_images) && prod.gallery_images.length > 0
    ? prod.gallery_images.map((url, idx) => ({
        id: `${prod.id}-img-${idx}`,
        sourceUrl: url,
        altText: prod.name,
      }))
    : prod.primary_image
      ? [
          {
            id: `${prod.id}-img-0`,
            sourceUrl: prod.primary_image,
            altText: prod.name,
          },
        ]
      : [];

  return {
    id: String(prod.id),
    databaseId: prod.id,
    sku: prod.sku,
    slug: prod.slug,
    name: prod.name,
    type: prod.product_type === "variable" ? "VARIABLE" : "SIMPLE",
    featured: Boolean(prod.is_featured),
    onSale: prod.sale_price !== null && prod.sale_price !== undefined,
    stockStatus: prod.in_stock === false ? "OUT_OF_STOCK" : "IN_STOCK",
    stockQuantity: prod.stock_qty,
    price: fmtKd(activePrice),
    regularPrice: fmtKd(prod.regular_price),
    salePrice:
      prod.sale_price !== null && prod.sale_price !== undefined
        ? fmtKd(prod.sale_price)
        : null,
    shortDescription: prod.short_description || "",
    description: prod.description || "",
    image: images[0] || null,
    galleryImages: { nodes: images },
    variations: {
      nodes: variations.map((v) => ({
        id: String(v.id),
        databaseId: v.id,
        sku: v.sku,
        name: v.name,
        stockStatus: v.in_stock === false ? "OUT_OF_STOCK" : "IN_STOCK",
        stockQuantity: v.stock_qty,
        price: fmtKd(v.sale_price ?? v.regular_price),
        regularPrice: fmtKd(v.regular_price),
        salePrice:
          v.sale_price !== null && v.sale_price !== undefined
            ? fmtKd(v.sale_price)
            : null,
        image: v.image_url
          ? { id: `${v.id}-vimg`, sourceUrl: v.image_url, altText: v.name }
          : null,
      })),
    },
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = (await req.json().catch(() => ({}))) as GraphqlBody;
    const queryStr = String(body.query || "").toLowerCase();
    const variables = body.variables || {};
    const supabase = getSupabaseAdmin();

    const wantFeaturedOnly =
      queryStr.includes("featured") || Boolean(variables.featured);
    const onSaleOnly = Boolean(variables.onSale);
    const limitVal =
      typeof variables.first === "number" && variables.first > 0
        ? Math.min(variables.first, 200)
        : 100;

    let prodQuery = supabase
      .from("products")
      .select(
        "id,sku,slug,name,product_type,published,is_featured,short_description,description,in_stock,stock_qty,regular_price,sale_price,primary_image,gallery_images,tags,attributes"
      )
      .eq("published", true)
      .order("id", { ascending: false })
      .limit(limitVal);

    if (wantFeaturedOnly) {
      prodQuery = prodQuery.eq("is_featured", true);
    }
    if (onSaleOnly) {
      prodQuery = prodQuery.not("sale_price", "is", null);
    }

    const { data: rawProducts, error: prodErr } = await prodQuery;
    if (prodErr) {
      throw new Error(`Supabase products query error: ${prodErr.message}`);
    }

    let finalProducts = (rawProducts || []) as ProductRow[];

    // Fallback to latest published products if is_featured has 0 rows
    if (wantFeaturedOnly && finalProducts.length === 0) {
      const { data: fallbackProds, error: fbErr } = await supabase
        .from("products")
        .select(
          "id,sku,slug,name,product_type,published,is_featured,short_description,description,in_stock,stock_qty,regular_price,sale_price,primary_image,gallery_images,tags,attributes"
        )
        .eq("published", true)
        .order("id", { ascending: false })
        .limit(limitVal);
      if (!fbErr && fallbackProds) {
        finalProducts = fallbackProds as ProductRow[];
      }
    }

    const prodIds = finalProducts.map((p) => p.id);
    let variationsByProduct = new Map<number, VariationRow[]>();

    if (prodIds.length > 0) {
      const { data: rawVars } = await supabase
        .from("product_variations")
        .select(
          "id,product_id,sku,name,published,in_stock,stock_qty,regular_price,sale_price,image_url,attributes"
        )
        .in("product_id", prodIds);

      variationsByProduct = new Map<number, VariationRow[]>();
      for (const v of (rawVars || []) as VariationRow[]) {
        const list = variationsByProduct.get(v.product_id) || [];
        list.push(v);
        variationsByProduct.set(v.product_id, list);
      }
    }

    const { data: rawCategories } = await supabase
      .from("categories")
      .select("id,name,slug,parent_id")
      .order("name", { ascending: true });

    const productNodes = finalProducts.map((p) =>
      formatProductNode(p, variationsByProduct.get(p.id) || [])
    );

    const categoryNodes = ((rawCategories || []) as CategoryRow[]).map((c) => ({
      id: String(c.id),
      databaseId: c.id,
      name: c.name,
      slug: c.slug,
      count: productNodes.length,
    }));

    return NextResponse.json({
      data: {
        products: {
          nodes: productNodes,
          pageInfo: {
            hasNextPage: false,
            endCursor: null,
          },
        },
        productCategories: {
          nodes: categoryNodes,
        },
        featuredProducts: productNodes,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "GraphQL query error";
    return NextResponse.json(
      {
        errors: [{ message }],
        data: {
          products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
          productCategories: { nodes: [] },
          featuredProducts: [],
        },
      },
      { status: 200 }
    );
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  return POST(req);
}
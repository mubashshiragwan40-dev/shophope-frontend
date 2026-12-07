// lib/supabase-storefront.ts
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface StorefrontVariation {
  id: string;
  databaseId: number;
  name: string;
  sku: string;
  price: string | null;
  regularPrice: string | null;
  stockStatus: "IN_STOCK" | "OUT_OF_STOCK";
  purchasable: boolean;
  image: { sourceUrl: string } | null;
  attributes: {
    nodes: Array<{ name: string; value: string }>;
  };
}

export interface StorefrontCategoryRef {
  id: string;
  databaseId: number;
  name: string;
  slug: string;
  count?: number;
  parentDatabaseId: number | null;
}

export interface StorefrontAttributeGroup {
  name: string;
  options: string[];
}

export interface StorefrontProduct {
  id: string;
  databaseId: number;
  sku: string;
  name: string;
  slug: string;
  productType: "simple" | "variable";
  featured: boolean;
  shortDescription: string | null;
  description: string | null;
  stockStatus: "IN_STOCK" | "OUT_OF_STOCK";
  stockQuantity: number | null;
  price: string | null;
  regularPrice: string | null;
  effectivePriceNum: number | null;
  onSale: boolean;
  image: { sourceUrl: string } | null;
  galleryImages: string[];
  tags: string[];
  attributes: {
    nodes: StorefrontAttributeGroup[];
  };
  variations: {
    nodes: StorefrontVariation[];
  };
  productCategories: {
    nodes: StorefrontCategoryRef[];
  };
}

export type StorefrontSortKey = "default" | "price-asc" | "price-desc" | "name-asc";

interface DbCategoryRow {
  id: number;
  name: string;
  slug: string;
  parent_id: number | null;
  image_url: string | null;
  display_order: number;
}

interface DbProductRow {
  id: number;
  sku: string;
  slug: string;
  name: string;
  product_type: "simple" | "variable";
  published: boolean;
  is_featured: boolean;
  short_description: string | null;
  description: string | null;
  in_stock: boolean;
  stock_qty: number | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  effective_price: number | string | null;
  on_sale: boolean;
  primary_image: string | null;
  gallery_images: string[] | null;
  tags: string[] | null;
  attributes: Array<{ name?: string; options?: string[] }> | null;
  created_at: string;
}

interface DbVariationRow {
  id: number;
  product_id: number;
  sku: string;
  name: string;
  published: boolean;
  in_stock: boolean;
  stock_qty: number | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  effective_price: number | string | null;
  image_url: string | null;
  attributes: Array<{ name?: string; value?: string }> | null;
}

let cachedClient: SupabaseClient | null = null;

function getSupabaseClient(): SupabaseClient {
  if (cachedClient) return cachedClient;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY in environment."
    );
  }

  cachedClient = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return cachedClient;
}

function toNum(val: number | string | null | undefined): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : parseFloat(String(val));
  return Number.isFinite(n) ? n : null;
}

function formatPriceHtml(amount: number | null): string | null {
  if (amount === null || !Number.isFinite(amount)) return null;
  return `KD ${amount.toFixed(3)}`;
}

function mapProductRow(
  row: DbProductRow,
  categoriesByProduct: Map<number, StorefrontCategoryRef[]>,
  variationsByProduct: Map<number, StorefrontVariation[]>
): StorefrontProduct {
  const effNum = toNum(row.effective_price) ?? toNum(row.sale_price) ?? toNum(row.regular_price);
  const regNum = toNum(row.regular_price);
  const saleNum = toNum(row.sale_price);
  const isSale = Boolean(
    row.on_sale || (saleNum !== null && regNum !== null && saleNum < regNum)
  );

  const normalizedAttrs: StorefrontAttributeGroup[] = Array.isArray(row.attributes)
    ? row.attributes
        .filter((a) => a && typeof a.name === "string" && a.name.trim())
        .map((a) => ({
          name: a.name!.trim(),
          options: Array.isArray(a.options)
            ? a.options.map((o) => String(o).trim()).filter(Boolean)
            : [],
        }))
    : [];

  const gallery = Array.isArray(row.gallery_images)
    ? row.gallery_images.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
    : row.primary_image
      ? [row.primary_image]
      : [];

  return {
    id: `prod-${row.id}`,
    databaseId: row.id,
    sku: row.sku,
    name: row.name,
    slug: row.slug,
    productType: row.product_type === "variable" ? "variable" : "simple",
    featured: Boolean(row.is_featured),
    shortDescription: row.short_description,
    description: row.description,
    stockStatus: row.in_stock ? "IN_STOCK" : "OUT_OF_STOCK",
    stockQuantity: row.stock_qty,
    price: formatPriceHtml(effNum),
    regularPrice: formatPriceHtml(regNum),
    effectivePriceNum: effNum,
    onSale: isSale,
    image: row.primary_image ? { sourceUrl: row.primary_image } : null,
    galleryImages: gallery,
    tags: Array.isArray(row.tags) ? row.tags : [],
    attributes: { nodes: normalizedAttrs },
    variations: { nodes: variationsByProduct.get(row.id) ?? [] },
    productCategories: { nodes: categoriesByProduct.get(row.id) ?? [] },
  };
}

async function hydrateProductRelations(
  supabase: SupabaseClient,
  rows: DbProductRow[]
): Promise<StorefrontProduct[]> {
  if (rows.length === 0) return [];

  const productIds = rows.map((r) => r.id);

  const [joinRes, varRes, allCatsRes] = await Promise.all([
    supabase
      .from("product_categories")
      .select("product_id, category_id")
      .in("product_id", productIds),
    supabase
      .from("product_variations")
      .select(
        "id, product_id, sku, name, published, in_stock, stock_qty, regular_price, sale_price, effective_price, image_url, attributes"
      )
      .in("product_id", productIds)
      .eq("published", true),
    supabase
      .from("categories")
      .select("id, name, slug, parent_id, image_url, display_order"),
  ]);

  const catById = new Map<number, DbCategoryRow>();
  for (const c of (allCatsRes.data ?? []) as DbCategoryRow[]) {
    catById.set(c.id, c);
  }

  const categoriesByProduct = new Map<number, StorefrontCategoryRef[]>();
  for (const link of (joinRes.data ?? []) as Array<{ product_id: number; category_id: number }>) {
    const cat = catById.get(link.category_id);
    if (!cat) continue;
    const list = categoriesByProduct.get(link.product_id) ?? [];
    list.push({
      id: `cat-${cat.id}`,
      databaseId: cat.id,
      name: cat.name,
      slug: cat.slug.toLowerCase(),
      parentDatabaseId: cat.parent_id,
    });
    categoriesByProduct.set(link.product_id, list);
  }

  const variationsByProduct = new Map<number, StorefrontVariation[]>();
  for (const v of (varRes.data ?? []) as DbVariationRow[]) {
    const vEff = toNum(v.effective_price) ?? toNum(v.sale_price) ?? toNum(v.regular_price);
    const vReg = toNum(v.regular_price);
    const attrs = Array.isArray(v.attributes)
      ? v.attributes
          .filter((a) => a && typeof a.name === "string" && a.value !== undefined)
          .map((a) => ({
            name: a.name!.trim(),
            value: String(a.value ?? "").trim(),
          }))
      : [];

    const mappedVar: StorefrontVariation = {
      id: `var-${v.id}`,
      databaseId: v.id,
      name: v.name,
      sku: v.sku,
      price: formatPriceHtml(vEff),
      regularPrice: formatPriceHtml(vReg),
      stockStatus: v.in_stock ? "IN_STOCK" : "OUT_OF_STOCK",
      purchasable: Boolean(v.in_stock),
      image: v.image_url ? { sourceUrl: v.image_url } : null,
      attributes: { nodes: attrs },
    };

    const existing = variationsByProduct.get(v.product_id) ?? [];
    existing.push(mappedVar);
    variationsByProduct.set(v.product_id, existing);
  }

  return rows.map((r) => mapProductRow(r, categoriesByProduct, variationsByProduct));
}

export async function fetchStorefrontCategories(): Promise<StorefrontCategoryRef[]> {
  const supabase = getSupabaseClient();

  const [catsRes, linksRes] = await Promise.all([
    supabase
      .from("categories")
      .select("id, name, slug, parent_id, image_url, display_order")
      .order("display_order", { ascending: true })
      .order("name", { ascending: true }),
    supabase.from("product_categories").select("category_id"),
  ]);

  const counts = new Map<number, number>();
  for (const row of (linksRes.data ?? []) as Array<{ category_id: number }>) {
    counts.set(row.category_id, (counts.get(row.category_id) ?? 0) + 1);
  }

  return ((catsRes.data ?? []) as DbCategoryRow[])
    .filter((c) => c.name && c.name.toLowerCase() !== "uncategorized")
    .map((c) => ({
      id: `cat-${c.id}`,
      databaseId: c.id,
      name: c.name,
      slug: c.slug.toLowerCase(),
      count: counts.get(c.id) ?? 0,
      parentDatabaseId: c.parent_id,
    }));
}

export interface FetchProductsBatchParams {
  limit?: number;
  offset?: number;
  search?: string | null;
  categorySlug?: string | null;
  tag?: string | null;
  onSaleOnly?: boolean;
  featuredOnly?: boolean;
  minPrice?: number | null;
  maxPrice?: number | null;
  sort?: StorefrontSortKey;
}

export interface ProductsBatchResult {
  products: StorefrontProduct[];
  hasNextPage: boolean;
  nextOffset: number | null;
}

export async function fetchStorefrontProductsBatch(
  params: FetchProductsBatchParams = {}
): Promise<ProductsBatchResult> {
  const supabase = getSupabaseClient();
  const limit = Math.max(1, Math.min(100, params.limit ?? 24));
  const offset = Math.max(0, params.offset ?? 0);

  let allowedProductIds: number[] | null = null;
  if (params.categorySlug && params.categorySlug.trim()) {
    const cleanSlug = params.categorySlug.trim().toLowerCase();
    const { data: catRow } = await supabase
      .from("categories")
      .select("id")
      .eq("slug", cleanSlug)
      .maybeSingle();

    if (!catRow?.id) {
      return { products: [], hasNextPage: false, nextOffset: null };
    }

    const { data: childCats } = await supabase
      .from("categories")
      .select("id")
      .eq("parent_id", catRow.id);

    const targetCatIds = [
      catRow.id,
      ...((childCats ?? []) as Array<{ id: number }>).map((c) => c.id),
    ];

    const { data: joined } = await supabase
      .from("product_categories")
      .select("product_id")
      .in("category_id", targetCatIds);

    const uniqueIds = Array.from(
      new Set(((joined ?? []) as Array<{ product_id: number }>).map((j) => j.product_id))
    );
    if (uniqueIds.length === 0) {
      return { products: [], hasNextPage: false, nextOffset: null };
    }
    allowedProductIds = uniqueIds;
  }

  let query = supabase
    .from("products")
    .select(
      "id, sku, slug, name, product_type, published, is_featured, short_description, description, in_stock, stock_qty, regular_price, sale_price, effective_price, on_sale, primary_image, gallery_images, tags, attributes, created_at"
    )
    .eq("published", true);

  if (allowedProductIds !== null) {
    query = query.in("id", allowedProductIds);
  }
  if (params.featuredOnly) {
    query = query.eq("is_featured", true);
  }
  if (params.onSaleOnly) {
    query = query.eq("on_sale", true);
  }
  if (params.tag && params.tag.trim()) {
    query = query.contains("tags", [params.tag.trim()]);
  }
  if (params.minPrice !== null && params.minPrice !== undefined && Number.isFinite(params.minPrice)) {
    query = query.gte("effective_price", params.minPrice);
  }
  if (params.maxPrice !== null && params.maxPrice !== undefined && Number.isFinite(params.maxPrice)) {
    query = query.lte("effective_price", params.maxPrice);
  }
  if (params.search && params.search.trim()) {
    const q = params.search.trim().replace(/[%_]/g, "");
    query = query.or(`name.ilike.%${q}%,sku.ilike.%${q}%`);
  }

  switch (params.sort ?? "default") {
    case "price-asc":
      query = query
        .order("effective_price", { ascending: true, nullsFirst: false })
        .order("id", { ascending: false });
      break;
    case "price-desc":
      query = query
        .order("effective_price", { ascending: false, nullsFirst: false })
        .order("id", { ascending: false });
      break;
    case "name-asc":
      query = query.order("name", { ascending: true }).order("id", { ascending: false });
      break;
    default:
      query = query.order("created_at", { ascending: false }).order("id", { ascending: false });
      break;
  }

  // Fetch limit + 1 to detect if more items exist without expensive count(*)
  const { data, error } = await query.range(offset, offset + limit);
  if (error) {
    throw new Error(`Supabase products query failed: ${error.message}`);
  }

  const rawRows = (data ?? []) as DbProductRow[];
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;

  const hydrated = await hydrateProductRelations(supabase, pageRows);
  return {
    products: hydrated,
    hasNextPage: hasMore,
    nextOffset: hasMore ? offset + limit : null,
  };
}

export async function fetchStorefrontProductBySlug(
  slug: string
): Promise<StorefrontProduct | null> {
  const supabase = getSupabaseClient();
  const cleanSlug = decodeURIComponent(slug).trim().toLowerCase();
  if (!cleanSlug) return null;

  const baseSelect =
    "id, sku, slug, name, product_type, published, is_featured, short_description, description, in_stock, stock_qty, regular_price, sale_price, effective_price, on_sale, primary_image, gallery_images, tags, attributes, created_at";

  let { data, error } = await supabase
    .from("products")
    .select(baseSelect)
    .eq("published", true)
    .eq("slug", cleanSlug)
    .maybeSingle();

  if (!data && !error) {
    const fallback = await supabase
      .from("products")
      .select(baseSelect)
      .eq("published", true)
      .ilike("slug", cleanSlug)
      .maybeSingle();
    data = fallback.data;
    error = fallback.error;
  }

  if (error) {
    throw new Error(`Failed to fetch product by slug: ${error.message}`);
  }
  if (!data) return null;

  const hydrated = await hydrateProductRelations(supabase, [data as DbProductRow]);
  return hydrated[0] ?? null;
}
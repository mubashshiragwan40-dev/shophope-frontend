// app/api/admin/import-csv/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

interface CsvRecord {
  [key: string]: string;
}

interface ParsedAttribute {
  name: string;
  options?: string[];
  value?: string;
}

const COOKIE_NAME = "shophope_admin_session";

function getValidSecrets(): string[] {
  return [process.env.ADMIN_IMPORT_TOKEN, process.env.ADMIN_PASSWORD]
    .map((s) => (s || "").trim())
    .filter(Boolean);
}

function readCookieToken(req: NextRequest): string {
  const cookieVal = req.cookies.get(COOKIE_NAME)?.value;
  if (cookieVal) return decodeURIComponent(cookieVal).trim();

  const cookieHeader = req.headers.get("cookie") || "";
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1 && part.slice(0, idx).trim() === COOKIE_NAME) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return "";
}

function isAuthorized(req: NextRequest): boolean {
  const secrets = getValidSecrets();
  if (secrets.length === 0) return false;

  const authHeader = (req.headers.get("authorization") || "").trim();
  const tokenHeader = (req.headers.get("x-admin-token") || "").trim();
  const cookieToken = readCookieToken(req);

  return secrets.some(
    (secret) =>
      authHeader === `Bearer ${secret}` ||
      tokenHeader === secret ||
      cookieToken === secret
  );
}

function parseCsvRecords(csvText: string): CsvRecord[] {
  const clean = csvText.replace(/^\uFEFF/, "");
  const matrix: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field);
      matrix.push(row);
      row = [];
      field = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      matrix.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    matrix.push(row);
  }

  if (matrix.length < 2) return [];

  const headers = matrix[0].map((h) => h.trim());
  const records: CsvRecord[] = [];

  for (let r = 1; r < matrix.length; r += 1) {
    const line = matrix[r];
    if (line.every((cell) => !cell || !cell.trim())) continue;
    const obj: CsvRecord = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]] = (line[c] ?? "").trim();
    }
    records.push(obj);
  }

  return records;
}

function toSlug(input: string): string {
  return input
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function parsePrice(val: string | undefined): number | null {
  if (!val) return null;
  const cleaned = val.replace(/[^0-9.,]/g, "").replace(",", ".");
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num >= 0 ? Number(num.toFixed(3)) : null;
}

function parseBool(val: string | undefined, defaultVal: boolean): boolean {
  if (!val) return defaultVal;
  const v = val.trim().toLowerCase();
  if (["1", "true", "yes", "instock", "in stock"].includes(v)) return true;
  if (["0", "false", "no", "outofstock", "out of stock"].includes(v)) return false;
  return defaultVal;
}

function extractParentAttributes(rec: CsvRecord): ParsedAttribute[] {
  const attrs: ParsedAttribute[] = [];
  for (let i = 1; i <= 5; i += 1) {
    const name = rec[`Attribute ${i} name`];
    const rawVals = rec[`Attribute ${i} value(s)`];
    if (name && rawVals) {
      const options = rawVals
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (options.length > 0) {
        attrs.push({ name, options });
      }
    }
  }
  return attrs;
}

function extractVariationAttributes(rec: CsvRecord): Array<{ name: string; option: string; value: string }> {
  const attrs: Array<{ name: string; option: string; value: string }> = [];
  for (let i = 1; i <= 5; i += 1) {
    const name = rec[`Attribute ${i} name`];
    const val = rec[`Attribute ${i} value(s)`];
    if (name && val) {
      attrs.push({ name, option: val, value: val });
    }
  }
  return attrs;
}

function inferParentSkuFromVariation(rec: CsvRecord, knownSkus: Iterable<string>): string {
  const explicit = (rec["Parent"] || "").trim();
  if (explicit) return explicit;

  const sku = (rec["SKU"] || "").trim();
  if (sku) {
    const sorted = Array.from(knownSkus).sort((a, b) => b.length - a.length);
    for (const candidate of sorted) {
      if (candidate && sku.startsWith(`${candidate}-`)) {
        return candidate;
      }
    }
  }
  return "";
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized import request." }, { status: 401 });
  }

  try {
    const body = (await req.json()) as { csvText?: string };
    if (!body.csvText || typeof body.csvText !== "string") {
      return NextResponse.json({ error: "csvText is required." }, { status: 400 });
    }

    const records = parseCsvRecords(body.csvText);
    if (records.length === 0) {
      return NextResponse.json({ error: "No valid rows found in CSV." }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();

    // 1. Collect & upsert categories from "Categories" column (supports "A > B > C, D")
    const categoryIdBySlug = new Map<string, number>();

    for (const rec of records) {
      const catField = rec["Categories"] || "";
      if (!catField) continue;

      const paths = catField
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);

      for (const pathStr of paths) {
        const parts = pathStr
          .split(">")
          .map((s) => s.trim())
          .filter(Boolean);

        let parentId: number | null = null;
        for (const partName of parts) {
          const slug = toSlug(partName);
          if (!slug) continue;

          if (categoryIdBySlug.has(slug)) {
            parentId = categoryIdBySlug.get(slug)!;
            continue;
          }

          const existingRes: { data: { id: number } | null } = await supabase
            .from("categories")
            .select("id")
            .eq("slug", slug)
            .maybeSingle();

          if (existingRes.data?.id) {
            categoryIdBySlug.set(slug, existingRes.data.id);
            parentId = existingRes.data.id;
          } else {
            const insertRes: {
              data: { id: number } | null;
              error: { message: string } | null;
            } = await supabase
              .from("categories")
              .insert({
                name: partName,
                slug,
                parent_id: parentId,
              })
              .select("id")
              .single();

            if (insertRes.error || !insertRes.data) {
              throw new Error(
                `Category insert error (${partName}): ${insertRes.error?.message || "Unknown error"}`
              );
            }
            categoryIdBySlug.set(slug, insertRes.data.id);
            parentId = insertRes.data.id;
          }
        }
      }
    }

    // 2. Separate parent products (simple / variable) and child variations
    const parentRecords = records.filter(
      (r) => (r["Type"] || "simple").toLowerCase() !== "variation"
    );
    const variationRecords = records.filter(
      (r) => (r["Type"] || "").toLowerCase() === "variation"
    );

    const productIdBySku = new Map<string, number>();
    const touchedVariableIds = new Set<number>();
    let productsImported = 0;

    for (const rec of parentRecords) {
      const sku =
        rec["SKU"] ||
        `SKU-${toSlug(rec["Name"] || "item")}-${Math.random().toString(36).slice(2, 7)}`;
      const name = rec["Name"] || sku;
      const slug = toSlug(`${name}-${sku}`);
      const pType =
        (rec["Type"] || "simple").toLowerCase() === "variable" ? "variable" : "simple";
      const imagesList = (rec["Images"] || "")
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean);
      const tagsList = (rec["Tags"] || "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const stockNum = rec["Stock"] ? parseInt(rec["Stock"], 10) : null;
      const regularPrice = parsePrice(rec["Regular price"]);
      const salePrice = parsePrice(rec["Sale price"]);

      const payload = {
        sku,
        slug,
        name,
        product_type: pType,
        published: parseBool(rec["Published"], true),
        is_featured: parseBool(rec["Is featured?"], false),
        visibility: rec["Visibility in catalog"] || "visible",
        short_description: rec["Short description"] || null,
        description: rec["Description"] || null,
        in_stock: parseBool(rec["In stock?"], true),
        stock_qty: Number.isFinite(stockNum as number) ? stockNum : null,
        regular_price: regularPrice,
        sale_price: salePrice,
        primary_image: imagesList[0] || null,
        gallery_images: imagesList,
        tags: tagsList,
        attributes: extractParentAttributes(rec),
        meta: {
          supplier_code: rec["Meta: _supplier_code"] || null,
          catalog_date: rec["Meta: _catalog_date"] || null,
        },
        updated_at: new Date().toISOString(),
      };

      const prodRes: {
        data: { id: number } | null;
        error: { message: string } | null;
      } = await supabase
        .from("products")
        .upsert(payload, { onConflict: "sku" })
        .select("id")
        .single();

      if (prodRes.error || !prodRes.data) {
        throw new Error(
          `Product upsert failed (${sku}): ${prodRes.error?.message || "Unknown error"}`
        );
      }

      productIdBySku.set(sku, prodRes.data.id);
      if (pType === "variable") {
        touchedVariableIds.add(prodRes.data.id);
      }
      productsImported += 1;

      // Sync product_categories
      const catNames = (rec["Categories"] || "")
        .split(",")
        .map((p) => p.split(">").pop()?.trim() || "")
        .filter(Boolean);

      if (catNames.length > 0) {
        await supabase.from("product_categories").delete().eq("product_id", prodRes.data.id);
        const joinRows = catNames
          .map((cName) => categoryIdBySlug.get(toSlug(cName)))
          .filter((cid): cid is number => typeof cid === "number")
          .map((cid) => ({ product_id: prodRes.data!.id, category_id: cid }));

        if (joinRows.length > 0) {
          await supabase
            .from("product_categories")
            .upsert(joinRows, { onConflict: "product_id,category_id" });
        }
      }
    }

    // 3. Upsert child variations
    let variationsImported = 0;
    for (const rec of variationRecords) {
      const parentSku = inferParentSkuFromVariation(rec, productIdBySku.keys());
      let parentId = parentSku ? productIdBySku.get(parentSku) : undefined;

      if (!parentId && parentSku) {
        const parentRes: { data: { id: number } | null } = await supabase
          .from("products")
          .select("id")
          .eq("sku", parentSku)
          .maybeSingle();
        if (parentRes.data?.id) {
          parentId = parentRes.data.id;
          productIdBySku.set(parentSku, parentRes.data.id);
        }
      }

      if (!parentId) continue;

      const sku = rec["SKU"] || `${parentSku}-VAR-${variationsImported + 1}`;
      const imagesList = (rec["Images"] || "")
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean);
      const stockNum = rec["Stock"] ? parseInt(rec["Stock"], 10) : null;

      const varPayload = {
        product_id: parentId,
        sku,
        name: rec["Name"] || sku,
        published: parseBool(rec["Published"], true),
        in_stock: parseBool(rec["In stock?"], true),
        stock_qty: Number.isFinite(stockNum as number) ? stockNum : null,
        regular_price: parsePrice(rec["Regular price"]),
        sale_price: parsePrice(rec["Sale price"]),
        image_url: imagesList[0] || null,
        attributes: extractVariationAttributes(rec),
        meta: {
          supplier_code: rec["Meta: _supplier_code"] || null,
          catalog_date: rec["Meta: _catalog_date"] || null,
        },
      };

      const varRes: { error: { message: string } | null } = await supabase
        .from("product_variations")
        .upsert(varPayload, { onConflict: "sku" });

      if (varRes.error) {
        throw new Error(`Variation upsert failed (${sku}): ${varRes.error.message}`);
      }

      touchedVariableIds.add(parentId);
      variationsImported += 1;
    }

    // 4. Sync parent price/stock summary from variations
    for (const varParentId of touchedVariableIds) {
      try {
        await supabase.rpc("sync_variable_product_summary", { p_product_id: varParentId });
      } catch {
        // Ignore if RPC is not present
      }
    }

    return NextResponse.json({
      success: true,
      totalRowsParsed: records.length,
      categoriesSynced: categoryIdBySlug.size,
      productsImported,
      variationsImported,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "CSV import failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
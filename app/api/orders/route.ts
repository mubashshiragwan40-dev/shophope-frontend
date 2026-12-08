// app/api/orders/route.ts
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { normalizeKuwaitPhone, validateCheckoutCustomer } from "@/lib/checkout-validation";
import { sendWhatsAppOrderConfirmation } from "@/lib/whatsapp";
import { sendPurchaseConversionsApi } from "@/lib/meta-capi";
import {
  cleanPlainText,
  sendCustomerOrderConfirmationEmail,
  sendLowStockAlertEmail,
  sendNewOrderAdminEmail,
  type LowStockAlertEntry,
} from "@/lib/order-email";
import {
  DELIVERY_FEE_KD,
  type CreateOrderResponse,
  type DeliveryMethod,
  type PaymentMethod,
} from "@/lib/orders";

interface OrderLine {
  itemId: string;
  quantity: number;
  name?: string;
  price?: number;
  image?: string | null;
  sku?: string | null;
}

interface MetaClientContext {
  fbp?: unknown;
  fbc?: unknown;
  valueUsd?: unknown;
  numItems?: unknown;
  contentIds?: unknown;
}

interface DbProductLookup {
  id: number;
  sku: string;
  name: string;
  product_type: "simple" | "variable";
  published: boolean;
  in_stock: boolean;
  stock_qty: number | null;
  effective_price: number | string | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  primary_image: string | null;
}

interface DbVariationLookup {
  id: number;
  product_id: number;
  sku: string;
  name: string;
  published: boolean;
  in_stock: boolean;
  stock_qty: number | null;
  effective_price: number | string | null;
  regular_price: number | string | null;
  sale_price: number | string | null;
  image_url: string | null;
}

const CHECKOUT_SOURCE_URL: string = "https://shophope.online";
const MAX_LINES: number = 50;
const MIN_QUANTITY: number = 1;
const MAX_QUANTITY: number = 50;
const MAX_BODY_BYTES: number = 25_000;
const KUWAIT_COUNTRY: string = "KW";

const ALLOWED_DELIVERY: ReadonlyArray<DeliveryMethod> = ["standard"];
const ALLOWED_PAYMENT: ReadonlyArray<PaymentMethod> = ["cod"];

class RequestError extends Error {
  status: number;
  fields?: Record<string, string>;
  constructor(message: string, status: number, fields?: Record<string, string>) {
    super(message);
    this.name = "RequestError";
    this.status = status;
    this.fields = fields;
  }
}

function errorResponse(
  message: string,
  status: number,
  fields?: Record<string, string>
): NextResponse {
  return NextResponse.json(fields ? { error: message, fields } : { error: message }, { status });
}

function toNumericId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (/^\d{1,12}$/.test(trimmed)) return Number(trimmed);

  const prefixedMatch = trimmed.match(/^(?:prod|var)-(\d{1,12})$/i);
  if (prefixedMatch) return Number(prefixedMatch[1]);

  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8");
    const b64Match = decoded.match(/^[a-z_]+:(\d{1,12})$/i);
    return b64Match ? Number(b64Match[1]) : null;
  } catch {
    return null;
  }
}

function toMoney(val: unknown): number {
  const n = typeof val === "number" ? val : parseFloat(String(val ?? "0"));
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(3)) : 0;
}

function parseItems(raw: unknown): OrderLine[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new RequestError("Your cart is empty.", 400);
  }
  if (raw.length > MAX_LINES) {
    throw new RequestError("Too many items in one order.", 400);
  }

  const lines: OrderLine[] = [];

  for (const entry of raw) {
    const e = (typeof entry === "object" && entry !== null ? entry : {}) as {
      id?: unknown;
      quantity?: unknown;
      name?: unknown;
      price?: unknown;
      image?: unknown;
      sku?: unknown;
    };

    const quantity: unknown = e.quantity;
    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < MIN_QUANTITY ||
      quantity > MAX_QUANTITY
    ) {
      throw new RequestError("One of the items in your cart is invalid.", 400);
    }

    const rawIdStr = String(e.id ?? "").trim();
    if (!rawIdStr && !e.name) {
      throw new RequestError("One of the items in your cart is invalid.", 400);
    }

    lines.push({
      itemId: rawIdStr,
      quantity,
      name: typeof e.name === "string" && e.name.trim() ? cleanPlainText(e.name) : undefined,
      price: e.price !== undefined ? toMoney(e.price) : undefined,
      image: typeof e.image === "string" && e.image.trim() ? e.image.trim() : null,
      sku: typeof e.sku === "string" && e.sku.trim() ? e.sku.trim() : null,
    });
  }

  return lines;
}

function readIdempotencyKey(request: Request): string | null {
  const key: string = (request.headers.get("Idempotency-Key") ?? "").trim();
  return /^[A-Za-z0-9_-]{8,100}$/.test(key) ? key : null;
}

function buildRefTag(idempotencyKey: string): string {
  return `Ref:${idempotencyKey.slice(0, 12)}`;
}

function generateShortOrderNumber(): string {
  const fourDigits = Date.now().toString().slice(-4);
  const twoDigits = Math.floor(10 + Math.random() * 90);
  return `SH-${fourDigits}${twoDigits}`;
}

function extractClientIp(request: Request): string | undefined {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp || undefined;
}

function sanitizeOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = cleanPlainText(raw);
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const rawText: string = await request.text().catch(() => "");
    if (rawText.length === 0 || rawText.length > MAX_BODY_BYTES) {
      return errorResponse("Invalid request.", 400);
    }

    let body: unknown;
    try {
      body = JSON.parse(rawText);
    } catch {
      return errorResponse("Invalid request.", 400);
    }

    const b = (typeof body === "object" && body !== null ? body : {}) as {
      customer?: unknown;
      items?: unknown;
      delivery?: unknown;
      payment?: unknown;
      meta?: MetaClientContext;
    };

    const delivery: DeliveryMethod = (b.delivery ?? "standard") as DeliveryMethod;
    const payment: PaymentMethod = (b.payment ?? "cod") as PaymentMethod;

    if (!ALLOWED_DELIVERY.includes(delivery)) {
      return errorResponse("This delivery method is not available.", 400);
    }
    if (!ALLOWED_PAYMENT.includes(payment)) {
      return errorResponse("This payment method is not available.", 400);
    }

    const { data: customer, errors } = validateCheckoutCustomer(b.customer);
    if (!customer) {
      return errorResponse(
        "Please correct the highlighted fields.",
        400,
        errors as Record<string, string>
      );
    }

    const lines: OrderLine[] = parseItems(b.items);
    const supabase = getSupabaseAdmin();

    const idempotencyKey: string | null = readIdempotencyKey(request);
    const refTag: string | null = idempotencyKey ? buildRefTag(idempotencyKey) : null;

    if (refTag) {
      const { data: existingOrder } = await supabase
        .from("orders")
        .select("id, order_number, customer_email, customer_phone")
        .ilike("notes", `%${refTag}%`)
        .maybeSingle();

      if (existingOrder) {
        const reply: CreateOrderResponse = {
          orderId: Number(existingOrder.id),
          orderNumber: String(existingOrder.order_number),
          email: existingOrder.customer_email ?? customer.email,
          phone: existingOrder.customer_phone ?? customer.phone,
        };
        return NextResponse.json(reply, { status: 200 });
      }
    }

    const numericIds = Array.from(
      new Set(
        lines
          .map((l) => toNumericId(l.itemId))
          .filter((id): id is number => typeof id === "number" && id > 0)
      )
    );

    const productMap = new Map<number, DbProductLookup>();
    const variationMap = new Map<number, DbVariationLookup>();

    if (numericIds.length > 0) {
      const [prodsRes, varsRes] = await Promise.all([
        supabase
          .from("products")
          .select(
            "id, sku, name, product_type, published, in_stock, stock_qty, effective_price, regular_price, sale_price, primary_image"
          )
          .in("id", numericIds),
        supabase
          .from("product_variations")
          .select(
            "id, product_id, sku, name, published, in_stock, stock_qty, effective_price, regular_price, sale_price, image_url"
          )
          .in("id", numericIds),
      ]);

      for (const p of (prodsRes.data ?? []) as DbProductLookup[]) {
        productMap.set(p.id, p);
      }
      for (const v of (varsRes.data ?? []) as DbVariationLookup[]) {
        variationMap.set(v.id, v);
      }
    }

    let subtotal = 0;
    const lowStockAlerts: LowStockAlertEntry[] = [];
    const stockUpdates: Array<{
      kind: "product" | "variation";
      id: number;
      nextQty: number;
    }> = [];

    const orderItemsToInsert: Array<{
      product_id: number | null;
      variation_id: number | null;
      sku: string | null;
      name: string;
      image_url: string | null;
      quantity: number;
      unit_price: number;
      line_total: number;
    }> = [];

    for (const line of lines) {
      const numId = toNumericId(line.itemId);
      const isVarPrefix = /^var-/i.test(line.itemId);

      const matchedVar =
        numId !== null && (isVarPrefix || !productMap.has(numId))
          ? variationMap.get(numId)
          : undefined;
      const matchedProd =
        !matchedVar && numId !== null ? productMap.get(numId) : undefined;

      if (matchedVar) {
        if (!matchedVar.published || !matchedVar.in_stock) {
          throw new RequestError(`"${matchedVar.name}" is currently out of stock.`, 409);
        }
        if (matchedVar.stock_qty !== null && line.quantity > matchedVar.stock_qty) {
          throw new RequestError(
            `Only ${matchedVar.stock_qty} of "${matchedVar.name}" left in stock.`,
            409
          );
        }

        const dbPrice = toMoney(
          matchedVar.effective_price ??
            matchedVar.sale_price ??
            matchedVar.regular_price ??
            line.price ??
            0
        );
        const unitPrice = dbPrice > 0 ? dbPrice : toMoney(line.price ?? 0);
        const lineTotal = Number((unitPrice * line.quantity).toFixed(3));
        subtotal = Number((subtotal + lineTotal).toFixed(3));

        if (matchedVar.stock_qty !== null) {
          const remaining = Math.max(0, matchedVar.stock_qty - line.quantity);
          stockUpdates.push({ kind: "variation", id: matchedVar.id, nextQty: remaining });
          if (remaining <= 2) {
            lowStockAlerts.push({
              kind: "variation",
              name: cleanPlainText(matchedVar.name),
              sku: matchedVar.sku,
              stockQty: remaining,
            });
          }
        }

        orderItemsToInsert.push({
          product_id: matchedVar.product_id,
          variation_id: matchedVar.id,
          sku: matchedVar.sku || line.sku || null,
          name: cleanPlainText(line.name || matchedVar.name),
          image_url: line.image || matchedVar.image_url || null,
          quantity: line.quantity,
          unit_price: unitPrice,
          line_total: lineTotal,
        });
      } else if (matchedProd) {
        if (!matchedProd.published || !matchedProd.in_stock) {
          throw new RequestError(`"${matchedProd.name}" is currently out of stock.`, 409);
        }
        if (matchedProd.stock_qty !== null && line.quantity > matchedProd.stock_qty) {
          throw new RequestError(
            `Only ${matchedProd.stock_qty} of "${matchedProd.name}" left in stock.`,
            409
          );
        }

        const dbPrice = toMoney(
          matchedProd.effective_price ??
            matchedProd.sale_price ??
            matchedProd.regular_price ??
            line.price ??
            0
        );
        const unitPrice = dbPrice > 0 ? dbPrice : toMoney(line.price ?? 0);
        const lineTotal = Number((unitPrice * line.quantity).toFixed(3));
        subtotal = Number((subtotal + lineTotal).toFixed(3));

        if (matchedProd.stock_qty !== null) {
          const remaining = Math.max(0, matchedProd.stock_qty - line.quantity);
          stockUpdates.push({ kind: "product", id: matchedProd.id, nextQty: remaining });
          if (remaining <= 2) {
            lowStockAlerts.push({
              kind: "product",
              name: cleanPlainText(matchedProd.name),
              sku: matchedProd.sku,
              stockQty: remaining,
            });
          }
        }

        orderItemsToInsert.push({
          product_id: matchedProd.id,
          variation_id: null,
          sku: matchedProd.sku || line.sku || null,
          name: cleanPlainText(line.name || matchedProd.name),
          image_url: line.image || matchedProd.primary_image || null,
          quantity: line.quantity,
          unit_price: unitPrice,
          line_total: lineTotal,
        });
      } else {
        const unitPrice = toMoney(line.price ?? 0);
        const lineTotal = Number((unitPrice * line.quantity).toFixed(3));
        subtotal = Number((subtotal + lineTotal).toFixed(3));

        orderItemsToInsert.push({
          product_id: null,
          variation_id: null,
          sku: line.sku || null,
          name: cleanPlainText(line.name || `Item ${line.itemId || "Order Line"}`),
          image_url: line.image || null,
          quantity: line.quantity,
          unit_price: unitPrice,
          line_total: lineTotal,
        });
      }
    }

    const shippingFee = toMoney(DELIVERY_FEE_KD);
    const total = Number((subtotal + shippingFee).toFixed(3));

    const eightDigits: string = normalizeKuwaitPhone(customer.phone);
    const hasRealEmail: boolean = Boolean(customer.email && customer.email.trim().length > 0);
    const billingEmail: string = hasRealEmail
      ? customer.email!.trim()
      : `guest_${eightDigits}@no-reply.shophope.online`;

    const orderNumber: string = generateShortOrderNumber();

    const shippingAddress = {
      first_name: cleanPlainText(customer.firstName),
      last_name: cleanPlainText(customer.lastName),
      address_1: `Block ${customer.block}, Street ${customer.street}, Building ${customer.building}`,
      address_2: [
        customer.floor ? `Floor ${customer.floor}` : "",
        customer.apartment ? `Apartment ${customer.apartment}` : "",
      ]
        .filter(Boolean)
        .join(", "),
      city: customer.area,
      state: customer.governorate,
      postcode: "",
      country: KUWAIT_COUNTRY,
    };

    const noteWithRef: string = [
      cleanPlainText(customer.deliveryNote) || "",
      refTag || "",
    ]
      .filter(Boolean)
      .join(" | ");

    const { data: createdOrder, error: orderErr } = await supabase
      .from("orders")
      .insert({
        order_number: orderNumber,
        status: "processing",
        currency: "KWD",
        subtotal,
        shipping_fee: shippingFee,
        total,
        payment_method: "cod",
        payment_method_title: "Cash on delivery",
        customer_name: `${cleanPlainText(customer.firstName)} ${cleanPlainText(customer.lastName)}`.trim(),
        customer_phone: customer.phone,
        customer_email: billingEmail,
        shipping_address: shippingAddress,
        notes: noteWithRef,
      })
      .select("id, order_number, status, total")
      .single();

    if (orderErr || !createdOrder) {
      throw new Error(orderErr?.message || "Failed to insert order into Supabase.");
    }

    const lineRows = orderItemsToInsert.map((item) => ({
      ...item,
      order_id: createdOrder.id,
    }));

    const { error: itemsErr } = await supabase.from("order_items").insert(lineRows);
    if (itemsErr) {
      throw new Error(itemsErr.message || "Failed to insert order items into Supabase.");
    }

    for (const upd of stockUpdates) {
      if (upd.kind === "variation") {
        await supabase
          .from("product_variations")
          .update({ stock_qty: upd.nextQty, in_stock: upd.nextQty > 0 })
          .eq("id", upd.id);
      } else {
        await supabase
          .from("products")
          .update({ stock_qty: upd.nextQty, in_stock: upd.nextQty > 0 })
          .eq("id", upd.id);
      }
    }

    const numItemsCount = lines.reduce((sum, l) => sum + l.quantity, 0);
    const fallbackTotal = Number(createdOrder.total);
    const valueUsd =
      typeof b.meta?.valueUsd === "number" && Number.isFinite(b.meta.valueUsd) && b.meta.valueUsd > 0
        ? b.meta.valueUsd
        : Number.isFinite(fallbackTotal) && fallbackTotal > 0
          ? fallbackTotal
          : 0;
    const contentIds = Array.isArray(b.meta?.contentIds)
      ? b.meta.contentIds.map((id) => String(id)).filter(Boolean)
      : lines.map((l) => String(l.itemId)).filter(Boolean);

    try {
      await sendPurchaseConversionsApi({
        eventId: String(createdOrder.order_number),
        eventSourceUrl: CHECKOUT_SOURCE_URL,
        valueUsd,
        numItems:
          typeof b.meta?.numItems === "number" && Number.isFinite(b.meta.numItems) && b.meta.numItems > 0
            ? b.meta.numItems
            : numItemsCount,
        contentIds,
        email: hasRealEmail ? customer.email : undefined,
        phone: customer.phone,
        fbp: sanitizeOptionalString(b.meta?.fbp),
        fbc: sanitizeOptionalString(b.meta?.fbc),
        clientIpAddress: extractClientIp(request),
        clientUserAgent: sanitizeOptionalString(request.headers.get("user-agent")),
      });
    } catch (capiErr) {
      console.warn("[orders] Meta CAPI warning:", capiErr);
    }

    try {
      await sendWhatsAppOrderConfirmation({
        phoneWithCode: customer.phone,
        customerName: customer.firstName,
        orderNumber: String(createdOrder.order_number),
        totalKd: Number(createdOrder.total).toFixed(3),
        area: customer.area,
      });
    } catch (waErr) {
      console.warn("[orders] WhatsApp notification warning:", waErr);
    }

    const emailPayload = {
      orderNumber: String(createdOrder.order_number),
      customerName: `${cleanPlainText(customer.firstName)} ${cleanPlainText(customer.lastName)}`.trim(),
      customerPhone: customer.phone,
      customerEmail: hasRealEmail ? customer.email : undefined,
      governorate: customer.governorate,
      area: customer.area,
      addressLine1: shippingAddress.address_1,
      addressLine2: shippingAddress.address_2 || undefined,
      notes: cleanPlainText(customer.deliveryNote) || undefined,
      subtotal,
      shippingFee,
      total,
      items: orderItemsToInsert.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unit_price: item.unit_price,
        line_total: item.line_total,
        sku: item.sku,
        image_url: item.image_url,
      })),
    };

    try {
      await sendNewOrderAdminEmail(emailPayload);
    } catch (emailErr) {
      console.warn("[orders] Admin email notification warning:", emailErr);
    }

    if (hasRealEmail) {
      try {
        await sendCustomerOrderConfirmationEmail(emailPayload);
      } catch (custEmailErr) {
        console.warn("[orders] Customer confirmation email warning:", custEmailErr);
      }
    }

    if (lowStockAlerts.length > 0) {
      try {
        await sendLowStockAlertEmail(String(createdOrder.order_number), lowStockAlerts);
      } catch (lowErr) {
        console.warn("[orders] Low stock email warning:", lowErr);
      }
    }

    const reply: CreateOrderResponse = {
      orderId: Number(createdOrder.id),
      orderNumber: String(createdOrder.order_number),
      email: customer.email,
      phone: customer.phone,
    };

    return NextResponse.json(reply, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof RequestError) {
      return errorResponse(err.message, err.status, err.fields);
    }

    if (err instanceof Error && err.name === "TimeoutError") {
      return errorResponse("The store is taking too long to respond. Please try again.", 504);
    }

    console.error("[orders] Unexpected error:", err);
    return errorResponse("Unable to place order.", 500);
  }
}

const METHOD_NOT_ALLOWED: NextResponse = NextResponse.json(
  { error: "Method not allowed." },
  { status: 405, headers: { Allow: "POST" } }
);

export function GET(): NextResponse {
  return METHOD_NOT_ALLOWED;
}
export function PUT(): NextResponse {
  return METHOD_NOT_ALLOWED;
}
export function PATCH(): NextResponse {
  return METHOD_NOT_ALLOWED;
}
export function DELETE(): NextResponse {
  return METHOD_NOT_ALLOWED;
}
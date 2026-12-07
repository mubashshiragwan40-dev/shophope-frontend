// app/api/orders/route.ts
import { NextResponse } from "next/server";
import { wcFetch, WooError } from "@/lib/woocommerce";
import { normalizeKuwaitPhone, validateCheckoutCustomer } from "@/lib/checkout-validation";
import { sendWhatsAppOrderConfirmation } from "@/lib/whatsapp";
import { sendPurchaseConversionsApi } from "@/lib/meta-capi";
import {
  DELIVERY_FEE_KD,
  type CreateOrderResponse,
  type DeliveryMethod,
  type PaymentMethod,
} from "@/lib/orders";

/* ============================================================
   TYPES
   ============================================================ */
interface WcProduct {
  id: number;
  parent_id?: number;
  name: string;
  status: string;
  type: string;
  purchasable: boolean;
  price: string;
  manage_stock: boolean;
  stock_status: string;
  stock_quantity: number | null;
  backorders_allowed: boolean;
}

interface WcCreatedOrder {
  id: number;
  number: string;
  status: string;
  total: string;
}

interface OrderLine {
  productId: number;
  quantity: number;
}

interface MetaClientContext {
  fbp?: unknown;
  fbc?: unknown;
  valueUsd?: unknown;
  numItems?: unknown;
  contentIds?: unknown;
}

/* ============================================================
   CONSTANTS
   ============================================================ */
const CHECKOUT_SOURCE_URL: string = "https://www.shophope.online/checkout";
const MAX_LINES: number = 50;
const MIN_QUANTITY: number = 1;
const MAX_QUANTITY: number = 50;
const MAX_BODY_BYTES: number = 20_000;
const KUWAIT_COUNTRY: string = "KW";

const ALLOWED_DELIVERY: ReadonlyArray<DeliveryMethod> = ["standard"];
const ALLOWED_PAYMENT: ReadonlyArray<PaymentMethod> = ["cod"];

/* ============================================================
   HELPERS
   ============================================================ */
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

function toProductId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw !== "string") return null;

  const value: string = raw.trim();
  if (/^\d{1,12}$/.test(value)) return Number(value);

  try {
    const decoded: string = Buffer.from(value, "base64").toString("utf8");
    const match: RegExpMatchArray | null = decoded.match(/^[a-z_]+:(\d{1,12})$/i);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

function parseItems(raw: unknown): OrderLine[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new RequestError("Your cart is empty.", 400);
  }
  if (raw.length > MAX_LINES) {
    throw new RequestError("Too many items in one order.", 400);
  }

  const merged: Map<number, number> = new Map();

  for (const entry of raw) {
    const e = (typeof entry === "object" && entry !== null ? entry : {}) as {
      id?: unknown;
      quantity?: unknown;
    };
    const productId: number | null = toProductId(e.id);
    const quantity: unknown = e.quantity;

    if (
      productId === null ||
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < MIN_QUANTITY ||
      quantity > MAX_QUANTITY
    ) {
      throw new RequestError("One of the items in your cart is invalid.", 400);
    }

    const total: number = (merged.get(productId) ?? 0) + quantity;
    if (total > MAX_QUANTITY) {
      throw new RequestError(`You can order at most ${MAX_QUANTITY} of one item.`, 400);
    }
    merged.set(productId, total);
  }

  return Array.from(merged, ([productId, quantity]) => ({ productId, quantity }));
}

async function loadProducts(lines: OrderLine[]): Promise<Map<number, WcProduct>> {
  const uniqueIds: number[] = Array.from(new Set(lines.map((l) => l.productId)));
  const byId: Map<number, WcProduct> = new Map();

  if (uniqueIds.length > 0) {
    const batchProducts: WcProduct[] = await wcFetch<WcProduct[]>(
      `/products?include=${uniqueIds.join(",")}&per_page=${uniqueIds.length}`
    );
    for (const item of batchProducts) {
      byId.set(item.id, item);
    }
  }

  const missingIds: number[] = uniqueIds.filter((id) => !byId.has(id));
  if (missingIds.length > 0) {
    await Promise.all(
      missingIds.map(async (id) => {
        try {
          const fetched = await wcFetch<WcProduct>(`/products/${id}`);
          if (fetched && typeof fetched.id === "number") {
            byId.set(fetched.id, fetched);
          }
        } catch (err: unknown) {
          if (err instanceof WooError && (err.status === 401 || err.status === 403 || err.status >= 500)) {
            throw err;
          }
        }
      })
    );
  }

  for (const line of lines) {
    const product: WcProduct | undefined = byId.get(line.productId);

    if (!product || product.status !== "publish" || !product.purchasable) {
      throw new RequestError(
        "An item in your cart is no longer available. Please remove it and try again.",
        409
      );
    }
    if (product.type === "variable") {
      throw new RequestError(
        `"${product.name}" requires selecting an option (such as Colour or Size) before ordering.`,
        409
      );
    }
    if (product.type !== "simple" && product.type !== "variation") {
      throw new RequestError(
        `"${product.name}" cannot be ordered directly.`,
        409
      );
    }
    if (product.type === "variation" && (!product.parent_id || product.parent_id <= 0)) {
      throw new RequestError(
        `"${product.name}" is missing product configuration. Please refresh and try again.`,
        409
      );
    }
    if (product.stock_status === "outofstock") {
      throw new RequestError(`"${product.name}" is out of stock.`, 409);
    }
    if (
      product.manage_stock &&
      !product.backorders_allowed &&
      product.stock_quantity !== null &&
      line.quantity > product.stock_quantity
    ) {
      throw new RequestError(
        `Only ${product.stock_quantity} of "${product.name}" left in stock.`,
        409
      );
    }
  }

  return byId;
}

function readIdempotencyKey(request: Request): string | null {
  const key: string = (request.headers.get("Idempotency-Key") ?? "").trim();
  return /^[A-Za-z0-9_-]{8,100}$/.test(key) ? key : null;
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
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

async function findExistingOrder(key: string): Promise<WcCreatedOrder | null> {
  const found: WcCreatedOrder[] = await wcFetch<WcCreatedOrder[]>(
    `/orders?search=${encodeURIComponent(key)}&per_page=5`
  ).catch(() => []);
  return found.length > 0 ? found[0] : null;
}

/* ============================================================
   POST /api/orders
   ============================================================ */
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

    const idempotencyKey: string | null = readIdempotencyKey(request);
    if (idempotencyKey) {
      const existing: WcCreatedOrder | null = await findExistingOrder(idempotencyKey);
      if (existing) {
        const reply: CreateOrderResponse = {
          orderId: existing.id,
          orderNumber: existing.number,
          email: customer.email,
          phone: customer.phone,
        };
        return NextResponse.json(reply, { status: 200 });
      }
    }

    const productsById = await loadProducts(lines);

    const eightDigits: string = normalizeKuwaitPhone(customer.phone);
    const hasRealEmail: boolean = Boolean(customer.email && customer.email.trim().length > 0);
    const billingEmail: string = hasRealEmail
      ? customer.email!.trim()
      : `guest_${eightDigits}@no-reply.shophope.online`;

    const address = {
      first_name: customer.firstName,
      last_name: customer.lastName,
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

    const metaData = [
      { key: "_shophope_whatsapp_number", value: customer.phone },
      { key: "_shophope_email_optional", value: hasRealEmail ? "provided" : "omitted" },
      ...(idempotencyKey ? [{ key: "_idempotency_key", value: idempotencyKey }] : []),
    ];

    const lineItems = lines.map((l) => {
      const prod = productsById.get(l.productId);
      if (prod && prod.type === "variation" && prod.parent_id) {
        return {
          product_id: prod.parent_id,
          variation_id: prod.id,
          quantity: l.quantity,
        };
      }
      return { product_id: l.productId, quantity: l.quantity };
    });

    const created: WcCreatedOrder = await wcFetch<WcCreatedOrder>("/orders", {
      method: "POST",
      body: JSON.stringify({
        customer_id: 0,
        status: "processing",
        set_paid: false,
        payment_method: "cod",
        payment_method_title: "Cash on delivery",
        billing: { ...address, email: billingEmail, phone: customer.phone },
        shipping: { ...address, phone: customer.phone },
        customer_note: customer.deliveryNote ?? "",
        line_items: lineItems,
        shipping_lines: [
          {
            method_id: "flat_rate",
            method_title: "Standard delivery",
            total: DELIVERY_FEE_KD.toFixed(3),
          },
        ],
        meta_data: metaData,
      }),
    });

    const numItemsCount = lines.reduce((sum, l) => sum + l.quantity, 0);
    const fallbackTotal = Number(created.total);
    const valueUsd =
      typeof b.meta?.valueUsd === "number" && Number.isFinite(b.meta.valueUsd) && b.meta.valueUsd > 0
        ? b.meta.valueUsd
        : Number.isFinite(fallbackTotal) && fallbackTotal > 0
          ? fallbackTotal
          : 0;
    const contentIds = Array.isArray(b.meta?.contentIds)
      ? b.meta.contentIds.map((id) => String(id)).filter(Boolean)
      : lines.map((l) => String(l.productId));

    await sendPurchaseConversionsApi({
      eventId: created.number,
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

    await sendWhatsAppOrderConfirmation({
      phoneWithCode: customer.phone,
      customerName: customer.firstName,
      orderNumber: created.number,
      totalKd: created.total,
      area: customer.area,
    });

    const reply: CreateOrderResponse = {
      orderId: created.id,
      orderNumber: created.number,
      email: customer.email,
      phone: customer.phone,
    };

    return NextResponse.json(reply, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof RequestError) {
      return errorResponse(err.message, err.status, err.fields);
    }

    if (err instanceof WooError) {
      if (err.status === 401 || err.status === 403) {
        console.error("[orders] WooCommerce auth rejected. Check WC_CONSUMER_KEY/SECRET (Read/Write).");
      }
      console.error("[orders] WooCommerce error:", err.status, err.message);
      return errorResponse(
        "We could not place your order right now. Please try again in a moment.",
        502
      );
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
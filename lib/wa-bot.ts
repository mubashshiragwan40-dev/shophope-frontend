// lib/wa-bot.ts
import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const GRAPH_VERSION = process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
const PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID?.trim();
const ACCESS_TOKEN = process.env.META_WA_ACCESS_TOKEN?.trim();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL =
  process.env.GEMINI_WA_MODEL?.trim() || "gemini-3.5-flash-lite";

const SESSION_RESET_MARKER = "[SESSION_RESET]";

export interface WaOrderPayload {
  catalog_id?: string;
  text?: string;
  product_items: Array<{
    product_retailer_id: string;
    quantity: number;
    item_price: number;
    currency: string;
  }>;
}

interface VerifiedCatalogItem {
  sku: string;
  name: string;
  unitPrice: number;
  inStock: boolean;
  stockQty: number | null;
  imageUrl?: string | null;
}

type VerifiedCatalogMap = Record<string, VerifiedCatalogItem>;

const SHOP_INFO = `
- Store Name: Shop & Hope Kuwait
- Website: https://shophope.online
- Store Type: 100% Online Store ONLY (NO physical shop, NO showroom, NO walk-in visits, NEVER share any shop address).
- Delivery: Home delivery across ALL of Kuwait (Cash on Delivery / COD).
- Delivery Charges:
  * Subtotal >= 20.000 KD -> FREE delivery (0.000 KD)
  * Subtotal < 20.000 KD -> 1.000 KD delivery fee
- Support Phone / WhatsApp: +965 99429456
`;

const SYSTEM_PROMPT = `You are the senior, professional WhatsApp sales assistant for "Shop & Hope Kuwait".

STORE INFORMATION:
${SHOP_INFO}

1. STRICT INVENTORY & ANTI-HALLUCINATION RULE (HIGHEST PRIORITY):
   - NEVER guess or invent a product price or stock status!
   - When the system provides [INVENTORY_LOOKUP] results from Supabase, use ONLY those exact prices and stock statuses.
   - If a product is NOT found in [INVENTORY_LOOKUP] and has NO clear price tag in the image, politely say: "Please wait 2 minutes—let me check with our team whether this exact item is available, and they will reply shortly."
   - Marketing images often show box + product or multiple colors. Printed price is ALWAYS for **1 single piece (per piece / each)** ONLY unless explicit text like "2 PCS", "Pack of 2", "Set of 3", or "Combo" is printed.

2. AUTO PRODUCT IMAGE SENDING:
   - You CAN send real product images in chat! NEVER say "I cannot send images directly in chat."
   - Whenever the customer asks for images/photos/pics (e.g., "image do", "photo dikhao", "show pictures", "send photos") of products listed in [INVENTORY_LOOKUP] or mentioned in the active conversation, include a separate tag for each product SKU you want to send (max 5 images at once):
     [[SEND_IMAGE:SKU_HERE]]
     Example:
     [[SEND_IMAGE:SH-TOP-04]]
     [[SEND_IMAGE:SH-TOP-05]]
   - Only use SKUs that exist in [INVENTORY_LOOKUP] or earlier conversation turns.

3. STRICT LANGUAGE RULES:
   - ALWAYS reply strictly in the language of the customer's LATEST message (or voice note) ONLY. Ignore older history language!
     * Latest message English (or image with no caption) -> pure, clear English only.
     * Latest message Arabic -> polite Gulf/Kuwaiti-friendly Arabic only.
     * Latest message Hindi/Hinglish -> polite Hinglish/Hindi only.
   - NEVER mix Hinglish with English in the same reply.

4. STRICT ONLINE-ONLY POLICY:
   - If asked for shop address, location, showroom, or visit, politely state we are a 100% ONLINE store only with home delivery across Kuwait.

5. ACCURATE VISUAL EXTRACTION:
   - Identify the exact PRIMARY PRODUCT COLOR (do NOT confuse box/packaging color with product color).
   - If multiple product colors appear in the same photo, write "(Color? Black / Beige)".
   - Always extract SKU/code printed in small boxes (e.g. "-136124", "SH-TRACK-...").

6. SMART INTENT HANDLING:
   - Case A (Image WITHOUT caption/question):
     * If verified in [INVENTORY_LOOKUP] or clear KD price tag visible:
       "✅ Noted: [Color or Color? X/Y] [Product Name / Model] [SKU] — [Exact Price] KD (1 pc)"
     * If OUT OF STOCK in [INVENTORY_LOOKUP]:
       "❌ Sorry, [Product Name] ([SKU]) is currently out of stock."
     * If NOT found and NO price tag: politely ask to wait 2 minutes for our team to verify.
   - Case B (Image WITH caption/question): Directly answer the customer's question using [INVENTORY_LOOKUP] data when available.
   - Case C (Voice note / Audio): Listen carefully and reply directly in the exact language spoken.
   - Case D (General Q&A / Shop info / Human request): Keep casual greetings brief and steer back to shopping.
   - Case E (Cancel / Clear / Start fresh): Confirm politely that the previous list/order is cleared.

7. ORDER BILLING & STRICT ADDRESS VALIDATION (JSON):
   - Before calculating a bill, scan the conversation history ONLY AFTER the last "${SESSION_RESET_MARKER}" marker. Count EVERY noted item accurately.
   - Kuwait delivery fee: Subtotal >= 20.000 KD -> 0.000 KD (FREE); Subtotal < 20.000 KD -> 1.000 KD.
   - CRITICAL: NEVER emit \`\`\`order_json\`\`\` if the customer says "same address", "previous address", "purana address", or hasn't written their actual Area + Block/Street/House number (or Google Maps link)!
   - ONLY when the customer has explicitly provided real delivery details (Name, Governorate/Area, Block/Street/House or Map Pin) to confirm the COD order, end your message with:
\`\`\`order_json
{
  "customer_name": "Customer Name",
  "governorate": "Hawalli / Farwaniya / Mubarak Al-Kabeer / etc.",
  "area": "Salmiya / etc.",
  "address": "Block X, Street Y, House Z",
  "location_pin_url": "",
  "items": [
    { "name": "Product Name (Color)", "sku": "CODE", "quantity": 1, "unit_price": 2.000 }
  ],
  "subtotal": 2.000,
  "shipping_fee": 1.000,
  "total": 3.000
}
\`\`\``;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isCancelCommand(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower) return false;
  if (
    lower.includes("address") ||
    lower.includes("pata") ||
    lower.includes("location")
  ) {
    return false;
  }
  return (
    /^(cancel|clear|reset|start fresh|new order|radd)\b/.test(lower) ||
    lower.includes("cancel all") ||
    lower.includes("cancel order") ||
    lower.includes("cancel kr") ||
    lower.includes("cancel kar") ||
    lower.includes("clear order") ||
    lower.includes("sab cancel") ||
    lower.includes("hata do") ||
    lower.includes("order hata") ||
    ((lower.includes("phele wala") ||
      lower.includes("pehle wala") ||
      lower.includes("purana")) &&
      (lower.includes("cancel") ||
        lower.includes("hata") ||
        lower.includes("radd")))
  );
}

function isValidRealAddress(orderData: ParsedOrderJson): boolean {
  const pin = String(orderData.location_pin_url || "").trim();
  if (pin.startsWith("http")) return true;

  const addr = String(orderData.address || "").trim().toLowerCase();
  const area = String(orderData.area || "").trim().toLowerCase();
  const combined = `${area} ${addr}`.trim();

  if (combined.length < 6) return false;

  const vaguePatterns = [
    "same as previous",
    "same address",
    "previous address",
    "purana address",
    "phele wala",
    "pehle wala",
    "earlier address",
    "old address",
    "not provided",
    "n/a",
  ];
  return !vaguePatterns.some((p) => combined.includes(p));
}

async function lookupInventoryBySkus(
  skus: string[]
): Promise<VerifiedCatalogMap> {
  const map: VerifiedCatalogMap = {};
  const cleanSkus = Array.from(
    new Set(skus.map((s) => s.trim()).filter(Boolean))
  );
  if (cleanSkus.length === 0) return map;

  const supabase = getSupabaseAdmin();

  const { data: variations } = await supabase
    .from("product_variations")
    .select(
      "sku, name, regular_price, sale_price, in_stock, stock_qty, published, image_url, product_id"
    )
    .in("sku", cleanSkus)
    .eq("published", true);

  const missingVarProductIds: number[] = [];
  for (const v of variations || []) {
    if (!v.image_url && v.product_id) {
      missingVarProductIds.push(Number(v.product_id));
    }
  }

  const parentImages = new Map<number, string>();
  if (missingVarProductIds.length > 0) {
    const { data: parents } = await supabase
      .from("products")
      .select("id, primary_image")
      .in("id", Array.from(new Set(missingVarProductIds)));
    for (const p of parents || []) {
      if (p.primary_image) {
        parentImages.set(Number(p.id), String(p.primary_image).trim());
      }
    }
  }

  for (const v of variations || []) {
    const sku = String(v.sku || "").trim();
    const sale = Number(v.sale_price);
    const reg = Number(v.regular_price);
    const unitPrice =
      Number.isFinite(sale) && sale > 0
        ? sale
        : Number.isFinite(reg) && reg >= 0
          ? reg
          : 0;
    const stockQty = typeof v.stock_qty === "number" ? v.stock_qty : null;
    const inStock = v.in_stock === true && (stockQty === null || stockQty > 0);
    const img =
      (v.image_url ? String(v.image_url).trim() : null) ||
      parentImages.get(Number(v.product_id)) ||
      null;

    map[sku] = {
      sku,
      name: String(v.name || sku).trim(),
      unitPrice,
      inStock,
      stockQty,
      imageUrl: img,
    };
  }

  const remainingSkus = cleanSkus.filter((s) => !map[s]);
  if (remainingSkus.length > 0) {
    const { data: products } = await supabase
      .from("products")
      .select(
        "sku, name, regular_price, sale_price, in_stock, stock_qty, published, primary_image"
      )
      .in("sku", remainingSkus)
      .eq("published", true);

    for (const p of products || []) {
      const sku = String(p.sku || "").trim();
      const sale = Number(p.sale_price);
      const reg = Number(p.regular_price);
      const unitPrice =
        Number.isFinite(sale) && sale > 0
          ? sale
          : Number.isFinite(reg) && reg >= 0
            ? reg
            : 0;
      const stockQty = typeof p.stock_qty === "number" ? p.stock_qty : null;
      const inStock = p.in_stock === true && (stockQty === null || stockQty > 0);
      map[sku] = {
        sku,
        name: String(p.name || sku).trim(),
        unitPrice,
        inStock,
        stockQty,
        imageUrl: p.primary_image ? String(p.primary_image).trim() : null,
      };
    }
  }

  return map;
}

async function searchInventoryByKeyword(
  queryText: string
): Promise<VerifiedCatalogItem[]> {
  const cleaned = queryText
    .replace(/[^\w\s-]/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3)
    .slice(0, 3);
  if (cleaned.length === 0) return [];

  const supabase = getSupabaseAdmin();
  const term = cleaned[0];

  const { data: products } = await supabase
    .from("products")
    .select(
      "sku, name, regular_price, sale_price, in_stock, stock_qty, primary_image"
    )
    .eq("published", true)
    .or(`name.ilike.%${term}%,sku.ilike.%${term}%`)
    .limit(5);

  return (products || []).map((p) => {
    const sale = Number(p.sale_price);
    const reg = Number(p.regular_price);
    const unitPrice =
      Number.isFinite(sale) && sale > 0
        ? sale
        : Number.isFinite(reg) && reg >= 0
          ? reg
          : 0;
    const stockQty = typeof p.stock_qty === "number" ? p.stock_qty : null;
    return {
      sku: String(p.sku || "").trim(),
      name: String(p.name || "Product").trim(),
      unitPrice,
      inStock: p.in_stock === true && (stockQty === null || stockQty > 0),
      stockQty,
      imageUrl: p.primary_image ? String(p.primary_image).trim() : null,
    };
  });
}

async function downloadMetaMediaAsBase64(mediaId: string): Promise<{
  base64: string;
  mimeType: string;
} | null> {
  if (!ACCESS_TOKEN) return null;
  try {
    const metaRes = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`,
      {
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
        cache: "no-store",
      }
    );
    if (!metaRes.ok) return null;
    const metaData = (await metaRes.json()) as {
      url?: string;
      mime_type?: string;
    };
    if (!metaData.url) return null;

    const fileRes = await fetch(metaData.url, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
      cache: "no-store",
    });
    if (!fileRes.ok) return null;

    const arrayBuffer = await fileRes.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString("base64");
    return {
      base64,
      mimeType: metaData.mime_type || "application/octet-stream",
    };
  } catch (err) {
    console.error("[wa-bot] Media download failed:", err);
    return null;
  }
}

async function sendWhatsAppMessage(params: {
  to: string;
  customerName: string | null;
  text: string;
  withOrderButtons?: boolean;
}): Promise<string | null> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return null;

  const bodyText = params.text.slice(0, params.withOrderButtons ? 1000 : 4096);

  const payload = params.withOrderButtons
    ? {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: params.to,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: bodyText },
          action: {
            buttons: [
              {
                type: "reply",
                reply: { id: "BTN_GET_TOTAL", title: "Get Total / Order" },
              },
              {
                type: "reply",
                reply: { id: "BTN_ADD_MORE", title: "Add More Items" },
              },
            ],
          },
        },
      }
    : {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: params.to,
        type: "text",
        text: { preview_url: false, body: bodyText },
      };

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    }
  );

  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
  };
  const waMessageId = data.messages?.[0]?.id?.trim() || null;

  const supabase = getSupabaseAdmin();
  const { data: insertedRow } = await supabase
    .from("whatsapp_messages")
    .insert({
      wa_message_id: waMessageId,
      phone_number: params.to,
      customer_name: params.customerName,
      direction: "outbound",
      message_type: params.withOrderButtons ? "interactive" : "text",
      body: params.text,
      status: res.ok ? "sent" : "failed",
    })
    .select("id")
    .single();

  return insertedRow?.id != null ? String(insertedRow.id) : null;
}

async function sendWhatsAppImage(params: {
  to: string;
  customerName: string | null;
  imageUrl: string;
  caption: string;
}): Promise<string | null> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN || !params.imageUrl) return null;

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: params.to,
    type: "image",
    image: {
      link: params.imageUrl,
      caption: params.caption.slice(0, 1024),
    },
  };

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    }
  );

  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
  };
  const waMessageId = data.messages?.[0]?.id?.trim() || null;

  const supabase = getSupabaseAdmin();
  const { data: insertedRow } = await supabase
    .from("whatsapp_messages")
    .insert({
      wa_message_id: waMessageId,
      phone_number: params.to,
      customer_name: params.customerName,
      direction: "outbound",
      message_type: "image",
      body: `[Image] ${params.caption}`,
      status: res.ok ? "sent" : "failed",
    })
    .select("id")
    .single();

  return insertedRow?.id != null ? String(insertedRow.id) : null;
}

interface ParsedOrderJson {
  customer_name?: string;
  governorate?: string;
  area?: string;
  address?: string;
  location_pin_url?: string;
  items?: Array<{
    name?: string;
    sku?: string;
    quantity?: number;
    unit_price?: number;
  }>;
  subtotal?: number;
  shipping_fee?: number;
  total?: number;
}

async function cancelLatestWaOrderInSupabase(
  phone: string
): Promise<string | null> {
  try {
    const supabase = getSupabaseAdmin();
    const formattedPhone = `+${phone.replace(/\D/g, "")}`;

    const { data: latestOrder } = await supabase
      .from("orders")
      .select("id, order_number")
      .eq("customer_phone", formattedPhone)
      .eq("status", "processing")
      .like("order_number", "WA-%")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!latestOrder) return null;

    await supabase
      .from("orders")
      .update({ status: "cancelled" })
      .eq("id", latestOrder.id);

    return String(latestOrder.order_number);
  } catch (err) {
    console.error("[wa-bot] Failed to cancel latest order:", err);
    return null;
  }
}

async function saveConfirmedOrderToSupabase(params: {
  phone: string;
  fallbackName: string | null;
  orderData: ParsedOrderJson;
}): Promise<{
  orderNumber: string;
  subtotal: number;
  shippingFee: number;
  total: number;
  itemCount: number;
} | null> {
  try {
    if (!isValidRealAddress(params.orderData)) {
      return null;
    }

    const supabase = getSupabaseAdmin();
    const items = Array.isArray(params.orderData.items)
      ? params.orderData.items
      : [];
    if (items.length === 0) return null;

    const computedSubtotal = items.reduce((sum, it) => {
      const qty = Math.max(1, Number(it.quantity || 1));
      const price = Math.max(0, Number(it.unit_price || 0));
      return sum + qty * price;
    }, 0);

    const shippingFee = computedSubtotal >= 20 ? 0 : 1;
    const total = computedSubtotal + shippingFee;
    const orderNumber = `WA-${Date.now().toString().slice(-6)}`;

    const { data: orderRow, error: orderErr } = await supabase
      .from("orders")
      .insert({
        order_number: orderNumber,
        status: "processing",
        currency: "KWD",
        subtotal: Number(computedSubtotal.toFixed(3)),
        shipping_fee: Number(shippingFee.toFixed(3)),
        total: Number(total.toFixed(3)),
        customer_name:
          params.orderData.customer_name?.trim() ||
          params.fallbackName ||
          "WhatsApp Customer",
        customer_phone: `+${params.phone.replace(/\D/g, "")}`,
        notes: "Created automatically by WhatsApp AI Bot",
        shipping_address: {
          state: params.orderData.governorate || "",
          city: params.orderData.area || "",
          address_1: params.orderData.address || "",
          location_pin_url: params.orderData.location_pin_url || "",
        },
      })
      .select("id, order_number")
      .single();

    if (orderErr || !orderRow) {
      console.error("[wa-bot] Failed to insert order:", orderErr?.message);
      return null;
    }

    const orderItems = items.map((it) => {
      const qty = Math.max(1, Number(it.quantity || 1));
      const unitPrice = Math.max(0, Number(it.unit_price || 0));
      return {
        order_id: orderRow.id,
        sku: it.sku ? String(it.sku).trim() : null,
        name: String(it.name || "Product").trim(),
        quantity: qty,
        unit_price: Number(unitPrice.toFixed(3)),
        line_total: Number((qty * unitPrice).toFixed(3)),
      };
    });

    const { error: itemsErr } = await supabase
      .from("order_items")
      .insert(orderItems);

    if (itemsErr) {
      console.error("[wa-bot] Failed to insert order_items:", itemsErr.message);
    }

    const totalItemCount = items.reduce(
      (sum, it) => sum + Math.max(1, Number(it.quantity || 1)),
      0
    );

    return {
      orderNumber: String(orderRow.order_number),
      subtotal: Number(computedSubtotal.toFixed(3)),
      shippingFee: Number(shippingFee.toFixed(3)),
      total: Number(total.toFixed(3)),
      itemCount: totalItemCount,
    };
  } catch (err) {
    console.error("[wa-bot] Order save exception:", err);
    return null;
  }
}

export async function handleAutoBotReply(params: {
  phone: string;
  customerName: string | null;
  messageType: string;
  textBody: string;
  imageId?: string;
  audioId?: string;
  orderPayload?: WaOrderPayload;
  replyToWaMessageId?: string;
}): Promise<void> {
  if (!GEMINI_API_KEY && params.messageType !== "order") return;
  if (
    params.messageType !== "text" &&
    params.messageType !== "image" &&
    params.messageType !== "audio" &&
    params.messageType !== "order" &&
    params.messageType !== "interactive" &&
    params.messageType !== "button"
  ) {
    return;
  }

  // 0. Handle WhatsApp Catalog Cart Orders directly against Supabase inventory
  if (params.messageType === "order" && params.orderPayload) {
    const requested = params.orderPayload.product_items || [];
    const verifiedMap = await lookupInventoryBySkus(
      requested.map((r) => r.product_retailer_id)
    );

    const lines: string[] = [];
    const oosLines: string[] = [];
    let subtotal = 0;

    for (const req of requested) {
      const dbItem = verifiedMap[req.product_retailer_id];
      const qty = Math.max(1, Number(req.quantity || 1));

      if (!dbItem || !dbItem.inStock) {
        oosLines.push(
          `• ${dbItem?.name || req.product_retailer_id} (Out of stock)`
        );
        continue;
      }

      const lineTotal = dbItem.unitPrice * qty;
      subtotal += lineTotal;
      lines.push(
        `• ${dbItem.name} (${dbItem.sku}) x${qty} — KD ${lineTotal.toFixed(3)}`
      );
    }

    if (lines.length === 0) {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: `Sorry, the selected catalog item(s) are currently out of stock:\n${oosLines.join("\n")}\n\nPlease browse other available items in our catalog or message us for alternatives.`,
      });
      return;
    }

    const shippingFee = subtotal >= 20 ? 0 : 1;
    const total = subtotal + shippingFee;

    let reply = `✅ *Catalog Order Received!*\n${lines.join("\n")}`;
    if (oosLines.length > 0) {
      reply += `\n\n⚠️ Currently unavailable:\n${oosLines.join("\n")}`;
    }
    reply += `\n\n• Subtotal: KD ${subtotal.toFixed(3)}\n• Delivery: KD ${shippingFee.toFixed(3)}\n• *Total: KD ${total.toFixed(3)}*\n\nTo confirm your Cash on Delivery (COD) order, please reply with your *Name, Governorate/Area, and Block/Street/House* (or share a Google Maps location pin).`;

    await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: reply,
    });
    return;
  }

  // 1. Handle "Add More Items" button quickly without Gemini
  if (
    params.textBody.includes("Add More Items") ||
    params.textBody.includes("BTN_ADD_MORE")
  ) {
    await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: "Sure! Please send the next product images or browse our WhatsApp Catalog whenever you're ready.",
    });
    return;
  }

  // 2. Real DB Cancel + Hard session reset on cancel/clear commands
  if (params.messageType === "text" && isCancelCommand(params.textBody)) {
    const supabase = getSupabaseAdmin();
    const cancelledOrderNum = await cancelLatestWaOrderInSupabase(params.phone);

    const resetMsg = cancelledOrderNum
      ? `Order #${cancelledOrderNum} has been cancelled and your cart has been cleared. Feel free to send new product images whenever you're ready to start a fresh order!`
      : "Your previous order list has been cleared. Feel free to send new product images whenever you're ready to start a fresh order!";

    await supabase.from("whatsapp_messages").insert({
      wa_message_id: null,
      phone_number: params.phone,
      customer_name: params.customerName,
      direction: "outbound",
      message_type: "text",
      body: `${SESSION_RESET_MARKER} ${resetMsg}`,
      status: "sent",
    });

    await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: resetMsg,
    });
    return;
  }

  try {
    const supabase = getSupabaseAdmin();

    const { data: history } = await supabase
      .from("whatsapp_messages")
      .select("direction, body")
      .eq("phone_number", params.phone)
      .order("created_at", { ascending: false })
      .limit(60);

    const chronological = (history ?? []).reverse();

    let startIdx = 0;
    for (let i = chronological.length - 1; i >= 0; i--) {
      if (String(chronological[i].body || "").includes(SESSION_RESET_MARKER)) {
        startIdx = i + 1;
        break;
      }
    }
    const activeHistory = chronological.slice(startIdx);

    const contents: Array<{
      role: "user" | "model";
      parts: Array<
        | { text: string }
        | { inline_data: { mime_type: string; data: string } }
      >;
    }> = [];

    for (const row of activeHistory) {
      contents.push({
        role: row.direction === "inbound" ? "user" : "model",
        parts: [{ text: String(row.body || "") }],
      });
    }

    const currentParts: Array<
      { text: string } | { inline_data: { mime_type: string; data: string } }
    > = [];

    const isImage = params.messageType === "image" && Boolean(params.imageId);
    const isAudio = params.messageType === "audio" && Boolean(params.audioId);
    const cleanCaption = params.textBody
      .replace(/^\[Image\]\s*/i, "")
      .replace(/^\[Image received\]$/i, "")
      .trim();
    const hasCaptionQuestion = isImage && cleanCaption.length > 0;

    const isGetTotalBtn =
      params.textBody.includes("Get Total / Order") ||
      params.textBody.includes("BTN_GET_TOTAL");

    let quotedContext = "";
    if (params.replyToWaMessageId) {
      const { data: quotedMsg } = await supabase
        .from("whatsapp_messages")
        .select("direction, body")
        .eq("wa_message_id", params.replyToWaMessageId)
        .maybeSingle();

      if (quotedMsg?.body) {
        const who =
          quotedMsg.direction === "outbound"
            ? "your previous message/product photo"
            : "an earlier customer message";
        quotedContext = `\n\n[QUOTED_REPLY_CONTEXT: Customer is directly replying to ${who}: "${String(quotedMsg.body).trim()}"]`;
      }
    }

    let inventoryContext = "";
    const lookupQuery = hasCaptionQuestion ? cleanCaption : params.textBody;
    if (!isAudio && !isGetTotalBtn && lookupQuery.length >= 3) {
      const matches = await searchInventoryByKeyword(lookupQuery);
      if (matches.length > 0) {
        inventoryContext =
          "\n\n[INVENTORY_LOOKUP from Supabase]:\n" +
          matches
            .map(
              (m) =>
                `- SKU: ${m.sku} | Name: ${m.name} | Price: KD ${m.unitPrice.toFixed(3)} | Status: ${m.inStock ? "IN STOCK" : "OUT OF STOCK"} | HasImage: ${m.imageUrl ? "YES" : "NO"}`
            )
            .join("\n");
      }
    }

    if (isAudio && params.audioId) {
      const media = await downloadMetaMediaAsBase64(params.audioId);
      if (!media) {
        await sendWhatsAppMessage({
          to: params.phone,
          customerName: params.customerName,
          text: "Sorry, I couldn't download your voice note. Could you please send it again or type your message?",
        });
        return;
      }

      const cleanMime = media.mimeType.split(";")[0].trim() || "audio/ogg";
      currentParts.push({
        inline_data: { mime_type: cleanMime, data: media.base64 },
      });
      currentParts.push({
        text: `Listen to this customer voice message carefully and reply directly in the exact language they spoke (English, Arabic, or Hinglish/Hindi).${quotedContext} Follow all Shop & Hope Kuwait rules (online-only, 1 pc pricing, free delivery >= 20 KD else 1 KD, never guess prices). NEVER emit order_json unless the customer explicitly provided a real Area + Block/Street/House or Google Maps pin.`,
      });
    } else if (isImage && params.imageId) {
      const media = await downloadMetaMediaAsBase64(params.imageId);
      if (media) {
        currentParts.push({
          inline_data: { mime_type: media.mimeType, data: media.base64 },
        });
      }

      if (hasCaptionQuestion) {
        currentParts.push({
          text: `Customer sent this image with the message: "${cleanCaption}"${quotedContext}${inventoryContext}\n\nAnswer directly in the same language as their message. IMPORTANT: NEVER guess a price if no KD price tag is visible and it is not in [INVENTORY_LOOKUP]. In that case ask them to wait 2 minutes for our team to verify. Price is ALWAYS for 1 PIECE unless explicit text like "Pack of X" / "X PCS" is printed.`,
        });
      } else {
        currentParts.push({
          text: `If a clear price tag (in KD) is printed on this image (or matched in [INVENTORY_LOOKUP]), reply in 1 short line only: '✅ Noted: [Color] [Product Name / Model] [SKU] — [Price] KD (1 pc)'. If NO price is printed and no inventory match exists, do NOT guess—politely reply that our team will check and confirm in 2 minutes.${quotedContext}${inventoryContext}`,
        });
      }
    } else if (isGetTotalBtn) {
      currentParts.push({
        text: "The customer clicked 'Get Total / Order'. Count EVERY noted item in this active session, list them numbered with color/SKU/price in KD (3 decimals), show Total Items, Subtotal, Delivery Fee (0.000 KD if >= 20 KD, else 1.000 KD), and Final Total. Ask for Name, Governorate/Area, and Block/Street/House (or Map pin) to confirm the COD order.",
      });
    } else {
      currentParts.push({
        text: `${params.textBody}${quotedContext}${inventoryContext}\n\n[Instruction: Reply strictly in the same language as this latest message ONLY. Never mix languages. If [QUOTED_REPLY_CONTEXT] is present, resolve references like "ye wali" / "this one" / "isko" / "1 pc" directly to that quoted product SKU & price! Never invent prices/stock not in [INVENTORY_LOOKUP] or [QUOTED_REPLY_CONTEXT]. If the customer asks for images/photos/pics, emit [[SEND_IMAGE:SKU]] tags for the relevant SKUs (max 5). NEVER emit order_json unless the customer explicitly provided their real Area + Block/Street/House or Google Maps pin in this session!]`,
      });
    }

    contents.push({ role: "user", parts: currentParts });

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY!)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents,
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 1500,
          },
        }),
        cache: "no-store",
      }
    );

    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => "");
      console.error("[wa-bot] Gemini error:", geminiRes.status, errText);
      return;
    }

    const geminiJson = (await geminiRes.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const rawReply =
      geminiJson.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "";

    if (!rawReply) return;

    // Extract [[SEND_IMAGE:SKU]] tags (max 5)
    const imageSkuMatches = Array.from(
      rawReply.matchAll(/\[\[SEND_IMAGE:\s*([A-Za-z0-9_-]+)\s*\]\]/gi)
    ).map((m) => m[1].trim());
    const uniqueImageSkus = Array.from(new Set(imageSkuMatches)).slice(0, 5);

    let cleanReplyText = rawReply
      .replace(/\[\[SEND_IMAGE:\s*[A-Za-z0-9_-]+\s*\]\]/gi, "")
      .trim();

    const jsonMatch = cleanReplyText.match(/```order_json\s*([\s\S]*?)\s*```/i);
    if (jsonMatch) {
      cleanReplyText = cleanReplyText.replace(jsonMatch[0], "").trim();
      try {
        const parsed = JSON.parse(jsonMatch[1]) as ParsedOrderJson;
        if (!isValidRealAddress(parsed)) {
          cleanReplyText =
            "Please share your full delivery address (Governorate, Area, Block, Street, House/Building — or a Google Maps location pin) so I can confirm and save your order.";
        } else {
          const saved = await saveConfirmedOrderToSupabase({
            phone: params.phone,
            fallbackName: params.customerName,
            orderData: parsed,
          });
          if (saved) {
            cleanReplyText += `\n\n🆔 *Order #${saved.orderNumber}* confirmed & saved!\n• Items: ${saved.itemCount}\n• Subtotal: KD ${saved.subtotal.toFixed(3)}\n• Delivery: KD ${saved.shippingFee.toFixed(3)}\n• *Final Total: KD ${saved.total.toFixed(3)}*`;

            await supabase.from("whatsapp_messages").insert({
              wa_message_id: null,
              phone_number: params.phone,
              customer_name: params.customerName,
              direction: "outbound",
              message_type: "text",
              body: `${SESSION_RESET_MARKER} Order #${saved.orderNumber} completed.`,
              status: "sent",
            });
          }
        }
      } catch (e) {
        console.error("[wa-bot] Failed to parse order_json:", e);
      }
    }

    // 1. Send product images requested via [[SEND_IMAGE:SKU]]
    if (uniqueImageSkus.length > 0) {
      const imgLookup = await lookupInventoryBySkus(uniqueImageSkus);
      for (const sku of uniqueImageSkus) {
        const item = imgLookup[sku];
        if (item?.imageUrl) {
          await sendWhatsAppImage({
            to: params.phone,
            customerName: params.customerName,
            imageUrl: item.imageUrl,
            caption: `${item.name}\nSKU: ${item.sku} — KD ${item.unitPrice.toFixed(3)}${item.inStock ? "" : " (Out of stock)"}`,
          });
        }
      }
    }

    // 2. Send text reply if present
    let sentRowId: string | null = null;
    if (cleanReplyText) {
      sentRowId = await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: cleanReplyText,
        withOrderButtons: false,
      });
    }

    if (isImage && !hasCaptionQuestion && sentRowId !== null) {
      await sleep(3000);

      const { data: latestOutbound } = await supabase
        .from("whatsapp_messages")
        .select("id")
        .eq("phone_number", params.phone)
        .eq("direction", "outbound")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestOutbound && String(latestOutbound.id) === sentRowId) {
        await sendWhatsAppMessage({
          to: params.phone,
          customerName: params.customerName,
          text: "All items above are noted. Would you like to get your total or add more?",
          withOrderButtons: true,
        });
      }
    }
  } catch (err) {
    console.error("[wa-bot] Auto-reply failed:", err);
  }
}
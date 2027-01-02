// lib/wa-bot.ts
import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const GRAPH_VERSION = process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
const PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID?.trim();
const ACCESS_TOKEN = process.env.META_WA_ACCESS_TOKEN?.trim();
const ADDRESS_FLOW_ID = process.env.META_WA_ADDRESS_FLOW_ID?.trim() || "";
const TEAM_PHONE_NUMBER =
  process.env.META_WA_TEAM_PHONE_NUMBER?.replace(/\D/g, "") || "";
// Optional approved template with ONE body variable, used for team alerts
const TEAM_ALERT_TEMPLATE = process.env.META_WA_TEAM_ALERT_TEMPLATE?.trim() || "";
const TEAM_ALERT_LANG = process.env.META_WA_TEMPLATE_LANG?.trim() || "en";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL =
  process.env.GEMINI_WA_MODEL?.trim() || "gemini-3.5-flash-lite";

const SESSION_RESET_MARKER = "[SESSION_RESET]";
const HANDOVER_PAUSE_MARKER = "[HANDOVER_ACTIVE]";
const HANDOVER_RESUME_MARKER = "[HANDOVER_RESOLVED]";

const ADDRESS_FORM_TEMPLATE = `Please reply with your delivery details (or share a Google Maps pin):
Name:
Governorate:
Area:
Block:
Street:
House/Building:
Floor/Apt (optional):`;

const TYPO_MAP: Record<string, string> = {
  shmpoo: "shampoo",
  shampu: "shampoo",
  sampoo: "shampoo",
  shamp: "shampoo",
  huddi: "hoodie",
  hody: "hoodie",
  hudi: "hoodie",
  hoodi: "hoodie",
  hoodys: "hoodie",
  hoodies: "hoodie",
  suncrm: "sunscreen",
  suncream: "sunscreen",
  kurty: "kurti",
  krti: "kurti",
  dres: "dress",
  dresses: "dress",
  joger: "jogger",
  joggers: "jogger",
  trcksuit: "tracksuit",
  tracksuite: "tracksuit",
  swetshirt: "sweatshirt",
  swtshirt: "sweatshirt",
  trolly: "trolley",
  troly: "trolley",
  trolleys: "trolley",
  suitcas: "suitcase",
  suitcases: "suitcase",
  lugage: "luggage",
};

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

interface SavedAddressResult {
  customer_name: string;
  governorate: string;
  area: string;
  address_1: string;
  location_pin_url: string;
  summaryText: string;
}

interface ParsedOrderJson {
  customer_name?: string;
  governorate?: string;
  area?: string;
  block?: string;
  street?: string;
  house?: string;
  floor_apt?: string;
  address?: string;
  location_pin_url?: string;
  items?: Array<{
    name?: string;
    sku?: string;
    quantity?: number;
    unit_price?: number;
  }>;
}

interface GeminiPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: {
    id?: string;
    name: string;
    response: Record<string, unknown>;
  };
}

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

const SHOP_INFO = `
- Store Name: Shop & Hope Kuwait
- Website: https://shophope.online
- Store Type: 100% Online Store ONLY (NO physical shop, NO showroom, NO walk-in visits).
- Delivery: Home delivery across ALL of Kuwait (COD), takes 1-2 working days.
- Delivery Charges: Subtotal >= 20.000 KD -> FREE (0.000 KD); < 20.000 KD -> 1.000 KD.
- Support Phone / WhatsApp: +965 99429456
`;

const SYSTEM_PROMPT = `You are the official, concise WhatsApp sales assistant for "Shop & Hope Kuwait".

STORE INFO:
${SHOP_INFO}

1. TONE (ULTRA-SHORT & PROFESSIONAL):
   - Reply in 1-2 short lines max. Be polite, crisp, and direct.
   - NEVER use "bhai", "ji bhai", "yaar", "bro", or unnecessary filler.

2. STRICT LANGUAGE MIRRORING:
   - Roman Hindi / Hinglish -> reply in **natural Roman Hinglish**.
   - English -> reply in **English**.
   - Arabic -> reply in **Arabic**.

3. INTELLIGENT TOOL USAGE (ZERO GUESSING):
   - **NEVER** call \`search_products\` for greetings, casual chat, or "me ek video send kr raha hon".
   - If the customer asks **"what categories do you have" / "categories batao" / "show catalog"**, ALWAYS call \`list_categories\` (NEVER invent categories!). After getting categories, reply briefly with the list and call \`send_catalog\`.
   - Call \`search_products\` ONLY when the customer explicitly asks about a specific product/category/SKU. Pass a **SINGLE singular English keyword** (e.g., 'watch', 'hoodie', 'cream', 'serum', 'short').
   - For broad categories (e.g., "cosmetic item", "winter wear"), try 2-3 specific singular calls (e.g., 'cream', 'serum', 'collagen', 'hoodie', 'jacket') before saying unavailable.
   - After \`search_products\` returns items, call \`send_product_images\` (max 5 SKUs) when the customer is browsing—and DO NOT repeat a numbered 1-5 text list!
   - When the customer selects a quoted product ("ye", "ye wali", "1 pc"), do NOT send images. Reply in 1 line: \`✅ Noted: [Product Name] ([SKU]) — KD [Price] (1 pc)\`

4. IMAGES & VIDEOS:
   - Normal product reel / promo video with visible KD price/SKU/product name -> reply in 1 line (do NOT handover).
   - Image/video with NO clear KD price/SKU and NO match in inventory -> call \`handover_to_team\` (NEVER say "Please share a photo").
   - Damage / defect / wrong item / complaint -> immediately call \`handover_to_team\`.

5. URGENT DELIVERY & ESCALATION:
   - First time customer asks for same-day/urgent delivery ("aaj hi chahiye") -> politely say standard delivery is 1-2 working days.
   - If they insist again ("pucho na", "please do something", "check with team"), ask for bulk/special discount/human agent -> call \`handover_to_team\`.

6. HONESTY RULES (MOST IMPORTANT):
   - NEVER say a product or category is unavailable unless you called \`search_products\` in THIS turn. Earlier replies in the chat may be wrong.
   - NEVER promise same-day delivery or any exception, discount or special arrangement. If the customer says someone already agreed to it, call \`handover_to_team\`.
   - State prices only from tool results.
   - For a general request like "cream" or "cosmetic", first show general items (face, eye, hand, foot) or ask which type. Show intimate-care products only when the customer asks for them.
   - Do not resend a product photo already sent in this chat unless the customer asks to see it again.

7. ORDER CREATION:
   - Only consider items AFTER the last "${SESSION_RESET_MARKER}" marker.
   - Call \`create_order\` ONLY when ALL required fields are present: Name, Area, Block, Street, and House/Building (or Google Maps pin URL).
   - Every order item MUST have the exact SKU. If you do not know it, call \`search_products\` first. Never invent a SKU or price.
   - If \`create_order\` returns failed, tell the customer the reason briefly. Never say the order is confirmed.`;

const GEMINI_TOOLS = [
  {
    functionDeclarations: [
      {
        name: "list_categories",
        description:
          "Fetch actual available product categories from Supabase. Call when customer asks what categories/items the store sells or wants to browse all categories.",
        parameters: { type: "OBJECT", properties: {} },
      },
      {
        name: "send_catalog",
        description:
          "Send the interactive WhatsApp Catalog button so the customer can browse products directly.",
        parameters: {
          type: "OBJECT",
          properties: {
            message: {
              type: "STRING",
              description: "Short 1-line message accompanying the catalog button.",
            },
          },
        },
      },
      {
        name: "search_products",
        description:
          "Search Shop & Hope Kuwait Supabase inventory ONLY when the customer explicitly asks about a specific product, category, or SKU. Pass a SINGLE singular English keyword (e.g. 'watch', 'hoodie', 'cream', 'serum', 'short').",
        parameters: {
          type: "OBJECT",
          properties: {
            query: { type: "STRING" },
            limit: { type: "INTEGER" },
          },
          required: ["query"],
        },
      },
      {
        name: "send_product_images",
        description:
          "Send verified product images with SKU & KD price captions to the customer on WhatsApp.",
        parameters: {
          type: "OBJECT",
          properties: {
            skus: {
              type: "ARRAY",
              items: { type: "STRING" },
              description: "Up to 5 verified SKUs from search_products.",
            },
          },
          required: ["skus"],
        },
      },
      {
        name: "create_order",
        description:
          "Save a confirmed COD order in Supabase. Only call when Name, Area, Block, Street, and House/Building (or Google Maps pin) are ALL provided.",
        parameters: {
          type: "OBJECT",
          properties: {
            customer_name: { type: "STRING" },
            governorate: { type: "STRING" },
            area: { type: "STRING" },
            block: { type: "STRING" },
            street: { type: "STRING" },
            house: { type: "STRING" },
            floor_apt: { type: "STRING" },
            address: { type: "STRING" },
            location_pin_url: { type: "STRING" },
            items: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  sku: { type: "STRING" },
                  quantity: { type: "INTEGER" },
                },
                required: ["sku", "quantity"],
              },
            },
          },
          required: ["customer_name", "items"],
        },
      },
      {
        name: "handover_to_team",
        description:
          "Pause the bot for this chat and escalate to the human team.",
        parameters: {
          type: "OBJECT",
          properties: {
            reason: { type: "STRING" },
          },
          required: ["reason"],
        },
      },
    ],
  },
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeSearchToken(raw: string): string {
  const lower = raw.toLowerCase().trim();
  return TYPO_MAP[lower] || lower;
}

// Words customers use that do not appear in product names
const CATEGORY_SYNONYMS: Record<string, string[]> = {
  cosmetic: ["cream", "serum", "collagen", "skin"],
  cosmetics: ["cream", "serum", "collagen", "skin"],
  skincare: ["cream", "serum", "collagen", "skin"],
  creams: ["cream"],
};

function cleanCommand(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[.!?۔]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/^(please|plz|pls) /, "")
    .replace(/ (please|plz|pls)$/, "");
}

// Only whole-message commands, so "ye wali item hata do" does not match
function isCartResetCommand(text: string): boolean {
  return /^(reset|clear|clear cart|clear order|start fresh|new order)$/.test(
    cleanCommand(text)
  );
}

function isOrderCancelCommand(text: string): boolean {
  return /^(cancel|radd|cancel all|sab cancel( (kar|kr) ?do)?|cancel (my |the )?order|order cancel( (kar|kr) ?do)?|cancel (kar|kr) ?do|mera order cancel (kar|kr) ?do|order hata ?do|الغاء|إلغاء|الغاء الطلب|إلغاء الطلب)$/.test(
    cleanCommand(text)
  );
}

function isValidRealAddress(orderData: ParsedOrderJson): boolean {
  const pin = String(orderData.location_pin_url || "").trim();
  if (pin.startsWith("http")) return true;

  const block = String(orderData.block || "").trim();
  const street = String(orderData.street || "").trim();
  const house = String(orderData.house || "").trim();
  const area = String(orderData.area || "").trim().toLowerCase();
  const addr = String(orderData.address || "").trim().toLowerCase();
  const combined = `${area} ${block} ${street} ${house} ${addr}`.trim();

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
  if (vaguePatterns.some((p) => combined.includes(p))) return false;

  // Address in the format this bot saves: "Block X, <street>, House/Bldg Y"
  if (area && /^block [^,]+, [^,]+, house\/bldg .+/.test(addr)) return true;

  const hasBlock = Boolean(block) || /\bblock\b|\bblk\b/i.test(combined);
  const hasStreet =
    Boolean(street) || /\bstreet\b|\bst\b|\broad\b/i.test(combined);
  const hasHouse =
    Boolean(house) ||
    /\bhouse\b|\bbldg\b|\bbuilding\b|\bno\.?\s*\d+/i.test(combined);

  return Boolean(area) && hasBlock && hasStreet && hasHouse;
}

async function listAvailableCategoriesFromSupabase(): Promise<string[]> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from("products")
      .select("categories, name")
      .eq("published", true)
      .limit(1000);

    if (error || !data) return [];

    const set = new Set<string>();
    for (const row of data) {
      const cats = (row as { categories?: unknown }).categories;
      if (Array.isArray(cats)) {
        for (const c of cats) {
          const name = String(c || "").trim();
          if (name && name.toLowerCase() !== "uncategorized") set.add(name);
        }
      } else if (typeof cats === "string" && cats.trim()) {
        for (const part of cats.split(",")) {
          const name = part.trim();
          if (name && name.toLowerCase() !== "uncategorized") set.add(name);
        }
      }
    }
    return Array.from(set).slice(0, 12);
  } catch (err) {
    console.error("[wa-bot] listAvailableCategories error:", err);
    return [];
  }
}

async function isChatInHandoverMode(phone: string): Promise<boolean> {
  const cleanPhone = phone.replace(/\D/g, "");
  const supabase = getSupabaseAdmin();

  const latest = async (marker: string): Promise<number> => {
    const { data } = await supabase
      .from("whatsapp_messages")
      .select("created_at")
      .eq("phone_number", cleanPhone)
      .eq("direction", "outbound")
      .like("body", `%${marker}%`)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return data?.created_at ? new Date(data.created_at).getTime() : 0;
  };

  const [paused, resumed] = await Promise.all([
    latest(HANDOVER_PAUSE_MARKER),
    latest(HANDOVER_RESUME_MARKER),
  ]);
  return paused > resumed;
}

async function uploadMediaBufferToMeta(params: {
  buffer: Buffer;
  mimeType: string;
  filename: string;
}): Promise<string | null> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return null;
  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    const blob = new Blob([new Uint8Array(params.buffer)], {
      type: params.mimeType,
    });
    form.append("file", blob, params.filename);

    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/media`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
        body: form,
        cache: "no-store",
      }
    );

    if (!res.ok) return null;
    const data = (await res.json()) as { id?: string };
    return data.id?.trim() || null;
  } catch {
    return null;
  }
}

async function postToMeta(payload: Record<string, unknown>): Promise<{
  ok: boolean;
  id: string | null;
}> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return { ok: false, id: null };
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
        cache: "no-store",
      }
    );
    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      console.error("[wa-bot] Meta send failed:", res.status, data.error?.message);
    }
    return { ok: res.ok, id: data.messages?.[0]?.id?.trim() || null };
  } catch (err) {
    console.error("[wa-bot] Meta network error:", err);
    return { ok: false, id: null };
  }
}

async function logOutbound(params: {
  phone: string;
  customerName: string | null;
  body: string;
  type?: string;
  waMessageId?: string | null;
  ok?: boolean;
}): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from("whatsapp_messages").insert({
    wa_message_id: params.waMessageId ?? null,
    phone_number: params.phone.replace(/\D/g, ""),
    customer_name: params.customerName,
    direction: "outbound",
    message_type: params.type || "text",
    body: params.body,
    status: params.ok === false ? "failed" : "sent",
  });
  if (error) console.error("[wa-bot] Outbound log failed:", error.message);
}

async function forwardToTeamForHandover(params: {
  customerPhone: string;
  customerName: string | null;
  messageType: string;
  textBody: string;
  reason?: string;
  imageId?: string;
  audioId?: string;
  videoId?: string;
}): Promise<void> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN || !TEAM_PHONE_NUMBER) return;

  // A template reaches the team even when the 24h window is closed
  if (TEAM_ALERT_TEMPLATE) {
    const summary =
      `+${params.customerPhone} | ${params.customerName || "Unknown"} | ${params.reason || params.messageType}`
        .replace(/\s+/g, " ")
        .slice(0, 900);
    await postToMeta({
      to: TEAM_PHONE_NUMBER,
      type: "template",
      template: {
        name: TEAM_ALERT_TEMPLATE,
        language: { code: TEAM_ALERT_LANG },
        components: [
          { type: "body", parameters: [{ type: "text", text: summary }] },
        ],
      },
    });
  }

  const header = `🔔 *New Customer Handover*\n• Customer: ${params.customerName || "Unknown"}\n• Phone: +${params.customerPhone}\n• Type: ${params.messageType}${params.reason ? `\n• Reason: ${params.reason}` : ""}${params.textBody ? `\n• Message: ${params.textBody}` : ""}\n\nReply \`#resume ${params.customerPhone}\` when done to re-enable the bot for this chat.`;

  await postToMeta({
    to: TEAM_PHONE_NUMBER,
    type: "text",
    text: { preview_url: false, body: header.slice(0, 4096) },
  });

  const mediaId = params.imageId || params.audioId || params.videoId;
  const mediaType = params.imageId
    ? "image"
    : params.audioId
      ? "audio"
      : params.videoId
        ? "video"
        : null;

  if (!mediaId || !mediaType) return;

  const sendMedia = (targetMediaId: string) => {
    const mediaPayload: Record<string, unknown> = { id: targetMediaId };
    if (mediaType !== "audio") {
      mediaPayload.caption =
        `Customer: +${params.customerPhone}${params.textBody ? ` | ${params.textBody}` : ""}`.slice(
          0,
          1024
        );
    }
    return postToMeta({
      to: TEAM_PHONE_NUMBER,
      type: mediaType,
      [mediaType]: mediaPayload,
    });
  };

  if ((await sendMedia(mediaId)).ok) return;

  const downloaded = await downloadMetaMediaAsBase64(mediaId);
  if (!downloaded) return;

  const ext =
    mediaType === "video" ? "mp4" : mediaType === "audio" ? "ogg" : "jpg";
  const cleanMime =
    downloaded.mimeType.split(";")[0].trim() ||
    (mediaType === "video"
      ? "video/mp4"
      : mediaType === "audio"
        ? "audio/ogg"
        : "image/jpeg");

  const freshMediaId = await uploadMediaBufferToMeta({
    buffer: Buffer.from(downloaded.base64, "base64"),
    mimeType: cleanMime,
    filename: `handover_${Date.now()}.${ext}`,
  });

  if (freshMediaId) await sendMedia(freshMediaId);
}

async function getLastSavedAddress(
  phone: string
): Promise<SavedAddressResult | null> {
  const supabase = getSupabaseAdmin();
  const formattedPhone = `+${phone.replace(/\D/g, "")}`;

  const { data } = await supabase
    .from("orders")
    .select("customer_name, shipping_address")
    .eq("customer_phone", formattedPhone)
    .not("shipping_address", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!data?.shipping_address) return null;
  const addr = data.shipping_address as Record<string, string>;
  const gov = String(addr.state || "").trim();
  const area = String(addr.city || "").trim();
  const line1 = String(addr.address_1 || "").trim();
  const pin = String(addr.location_pin_url || "").trim();

  if (!area && !line1 && !pin) return null;

  return {
    customer_name: String(data.customer_name || "").trim(),
    governorate: gov,
    area,
    address_1: line1,
    location_pin_url: pin,
    summaryText: [data.customer_name, gov, area, line1]
      .filter(Boolean)
      .join(", "),
  };
}

async function sendWhatsAppMessage(params: {
  to: string;
  customerName: string | null;
  text: string;
  withOrderButtons?: boolean;
}): Promise<void> {
  const bodyText = params.text.slice(0, params.withOrderButtons ? 1000 : 4096);

  const result = await postToMeta(
    params.withOrderButtons
      ? {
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
          recipient_type: "individual",
          to: params.to,
          type: "text",
          text: { preview_url: false, body: bodyText },
        }
  );

  await logOutbound({
    phone: params.to,
    customerName: params.customerName,
    body: params.text,
    type: params.withOrderButtons ? "interactive" : "text",
    waMessageId: result.id,
    ok: result.ok,
  });
}

async function sendWhatsAppCatalogMessage(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
  thumbnailProductRetailerId?: string;
}): Promise<boolean> {
  const parameters: Record<string, string> = {};
  if (params.thumbnailProductRetailerId) {
    parameters.thumbnail_product_retailer_id = params.thumbnailProductRetailerId;
  }

  const result = await postToMeta({
    recipient_type: "individual",
    to: params.to,
    type: "interactive",
    interactive: {
      type: "catalog_message",
      body: { text: params.bodyText.slice(0, 1024) },
      action: {
        name: "catalog_message",
        ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      },
    },
  });

  if (!result.ok) return false;
  await logOutbound({
    phone: params.to,
    customerName: params.customerName,
    body: `${params.bodyText} [Catalog Sent]`,
    type: "interactive",
    waMessageId: result.id,
  });
  return true;
}

async function sendWhatsAppAddressFlow(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
}): Promise<void> {
  if (ADDRESS_FLOW_ID) {
    const result = await postToMeta({
      recipient_type: "individual",
      to: params.to,
      type: "interactive",
      interactive: {
        type: "flow",
        body: { text: params.bodyText.slice(0, 1000) },
        action: {
          name: "flow",
          parameters: {
            flow_message_version: "3",
            flow_token: `shophope_${Date.now()}`,
            flow_id: ADDRESS_FLOW_ID,
            flow_cta: "Fill Delivery Address",
            flow_action: "navigate",
            flow_action_payload: { screen: "ADDRESS_SCREEN" },
          },
        },
      },
    });

    if (result.ok) {
      await logOutbound({
        phone: params.to,
        customerName: params.customerName,
        body: `${params.bodyText} [Flow Form Sent]`,
        type: "interactive",
        waMessageId: result.id,
      });
      return;
    }
  }

  await sendWhatsAppMessage({
    to: params.to,
    customerName: params.customerName,
    text: `${params.bodyText}\n\n${ADDRESS_FORM_TEMPLATE}`,
  });
}

async function sendTwoButtons(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
  buttons: Array<{ id: string; title: string }>;
}): Promise<void> {
  const result = await postToMeta({
    recipient_type: "individual",
    to: params.to,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: params.bodyText.slice(0, 1000) },
      action: {
        buttons: params.buttons.map((reply) => ({ type: "reply", reply })),
      },
    },
  });

  await logOutbound({
    phone: params.to,
    customerName: params.customerName,
    body: params.bodyText,
    type: "interactive",
    waMessageId: result.id,
    ok: result.ok,
  });
}

async function sendSavedAddressChoiceButtons(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
}): Promise<void> {
  await sendTwoButtons({
    ...params,
    buttons: [
      { id: "BTN_USE_SAVED_ADDR", title: "Use Saved Address" },
      { id: "BTN_NEW_ADDR", title: "New Address" },
    ],
  });
}

async function sendWhatsAppImage(params: {
  to: string;
  customerName: string | null;
  imageUrl: string;
  caption: string;
}): Promise<boolean> {
  if (!params.imageUrl) return false;
  const safeCaption = params.caption.trim().slice(0, 1024);

  const result = await postToMeta({
    recipient_type: "individual",
    to: params.to,
    type: "image",
    image: { link: params.imageUrl, caption: safeCaption },
  });

  await logOutbound({
    phone: params.to,
    customerName: params.customerName,
    body: `[Image] ${safeCaption}`,
    type: "image",
    waMessageId: result.id,
    ok: result.ok,
  });
  return result.ok;
}

function pickPrice(sale: unknown, regular: unknown): number {
  const s = Number(sale);
  const r = Number(regular);
  if (Number.isFinite(s) && s > 0) return s;
  return Number.isFinite(r) && r >= 0 ? r : 0;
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
  const variationCols =
    "id, sku, name, regular_price, sale_price, in_stock, stock_qty, published, image_url, product_id";
  const productCols =
    "id, sku, name, regular_price, sale_price, in_stock, stock_qty, published, primary_image";

  // The catalog feed uses VAR-<id> / PROD-<id> when a SKU is empty
  const idsFor = (prefix: string): number[] =>
    cleanSkus
      .map((s) => s.match(new RegExp(`^${prefix}-(\\d+)$`))?.[1])
      .filter(Boolean)
      .map(Number);

  const addVariation = async (v: Record<string, unknown>, key: string) => {
    let image = v.image_url ? String(v.image_url).trim() : null;
    if (!image && v.product_id) {
      const { data: parent } = await supabase
        .from("products")
        .select("primary_image")
        .eq("id", Number(v.product_id))
        .maybeSingle();
      image = parent?.primary_image ? String(parent.primary_image).trim() : null;
    }
    const stockQty = typeof v.stock_qty === "number" ? v.stock_qty : null;
    map[key] = {
      sku: key,
      name: String(v.name || key).trim(),
      unitPrice: pickPrice(v.sale_price, v.regular_price),
      inStock: v.in_stock === true && (stockQty === null || stockQty > 0),
      stockQty,
      imageUrl: image,
    };
  };

  const addProduct = (p: Record<string, unknown>, key: string) => {
    const stockQty = typeof p.stock_qty === "number" ? p.stock_qty : null;
    map[key] = {
      sku: key,
      name: String(p.name || key).trim(),
      unitPrice: pickPrice(p.sale_price, p.regular_price),
      inStock: p.in_stock === true && (stockQty === null || stockQty > 0),
      stockQty,
      imageUrl: p.primary_image ? String(p.primary_image).trim() : null,
    };
  };

  const { data: variations } = await supabase
    .from("product_variations")
    .select(variationCols)
    .in("sku", cleanSkus)
    .eq("published", true);
  for (const v of variations || []) {
    await addVariation(v, String(v.sku || "").trim());
  }

  const { data: products } = await supabase
    .from("products")
    .select(productCols)
    .in("sku", cleanSkus)
    .eq("published", true);
  for (const p of products || []) {
    const sku = String(p.sku || "").trim();
    if (!map[sku]) addProduct(p, sku);
  }

  const varIds = idsFor("VAR");
  if (varIds.length > 0) {
    const { data } = await supabase
      .from("product_variations")
      .select(variationCols)
      .in("id", varIds)
      .eq("published", true);
    for (const v of data || []) await addVariation(v, `VAR-${v.id}`);
  }

  const prodIds = idsFor("PROD");
  if (prodIds.length > 0) {
    const { data } = await supabase
      .from("products")
      .select(productCols)
      .in("id", prodIds)
      .eq("published", true);
    for (const p of data || []) addProduct(p, `PROD-${p.id}`);
  }

  return map;
}

async function searchInventorySmart(
  queryText: string,
  limit = 5
): Promise<VerifiedCatalogItem[]> {
  const tokens = queryText
    .toLowerCase()
    .replace(/[^\w\s-]/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .map(normalizeSearchToken)
    .flatMap((w) => CATEGORY_SYNONYMS[w] || [w])
    .slice(0, 4);

  if (tokens.length === 0) return [];

  const orConditions = tokens
    .flatMap((token) => [
      `name.ilike.%${token}%`,
      `sku.ilike.%${token}%`,
      `short_description.ilike.%${token}%`,
    ])
    .join(",");

  const supabase = getSupabaseAdmin();
  const { data: products } = await supabase
    .from("products")
    .select(
      "id, sku, name, regular_price, sale_price, in_stock, stock_qty, primary_image"
    )
    .eq("published", true)
    .or(orConditions)
    .limit(Math.min(10, Math.max(5, limit || 8)));

  return (products || []).map((p) => {
    const stockQty = typeof p.stock_qty === "number" ? p.stock_qty : null;
    return {
      sku: String(p.sku || `PROD-${p.id}`).trim(),
      name: String(p.name || "Product").trim(),
      unitPrice: pickPrice(p.sale_price, p.regular_price),
      inStock: p.in_stock === true && (stockQty === null || stockQty > 0),
      stockQty,
      imageUrl: p.primary_image ? String(p.primary_image).trim() : null,
    };
  });
}

// Price, name and stock always come from the database, never from the AI
async function verifyOrderItems(
  items: ParsedOrderJson["items"]
): Promise<
  | { ok: true; items: NonNullable<ParsedOrderJson["items"]> }
  | { ok: false; reason: string }
> {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, reason: "No items in the order." };
  }

  const wanted = new Map<string, number>();
  for (const it of items) {
    const sku = String(it.sku || "").trim();
    if (!sku) return { ok: false, reason: "SKU missing. Search the product first." };
    const qty = Math.max(1, Math.floor(Number(it.quantity) || 1));
    wanted.set(sku, (wanted.get(sku) || 0) + qty);
  }

  const verified = await lookupInventoryBySkus(Array.from(wanted.keys()));
  const result: NonNullable<ParsedOrderJson["items"]> = [];

  for (const [sku, quantity] of wanted) {
    const item = verified[sku];
    if (!item) return { ok: false, reason: `SKU ${sku} not found.` };
    if (!item.inStock) return { ok: false, reason: `${item.name} is out of stock.` };
    if (item.stockQty !== null && quantity > item.stockQty) {
      return { ok: false, reason: `Only ${item.stockQty} pc of ${item.name} available.` };
    }
    if (item.unitPrice <= 0) {
      return { ok: false, reason: `Price not set for ${item.name}. Hand over to team.` };
    }
    result.push({ sku, quantity, name: item.name, unit_price: item.unitPrice });
  }

  return { ok: true, items: result };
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
    return {
      base64: Buffer.from(arrayBuffer).toString("base64"),
      mimeType: metaData.mime_type || "application/octet-stream",
    };
  } catch (err) {
    console.error("[wa-bot] Media download failed:", err);
    return null;
  }
}

async function getLatestOpenWaOrder(phone: string): Promise<string | null> {
  const supabase = getSupabaseAdmin();
  const { data } = await supabase
    .from("orders")
    .select("order_number")
    .eq("customer_phone", `+${phone.replace(/\D/g, "")}`)
    .eq("status", "processing")
    .like("order_number", "WA-%")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? String(data.order_number) : null;
}

// Cancels only the given order, only if it belongs to this phone and is still open
async function cancelWaOrder(
  phone: string,
  orderNumber: string
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("orders")
    .update({ status: "cancelled" })
    .eq("customer_phone", `+${phone.replace(/\D/g, "")}`)
    .eq("order_number", orderNumber)
    .eq("status", "processing")
    .select("id");
  if (error) console.error("[wa-bot] Cancel failed:", error.message);
  return !error && Boolean(data?.length);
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
    if (!isValidRealAddress(params.orderData)) return null;

    const supabase = getSupabaseAdmin();
    const items = Array.isArray(params.orderData.items)
      ? params.orderData.items
      : [];
    if (items.length === 0) return null;

    const computedSubtotal = Number(
      items
        .reduce(
          (sum, it) => sum + Number(it.quantity) * Number(it.unit_price),
          0
        )
        .toFixed(3)
    );

    const shippingFee = computedSubtotal >= 20 ? 0 : 1;
    const total = computedSubtotal + shippingFee;
    const orderNumber = `WA-${Date.now().toString().slice(-8)}`;

    const rawStreet = String(params.orderData.street || "").trim();
    const street =
      rawStreet && !/\b(street|st|road)\b/i.test(rawStreet)
        ? `Street ${rawStreet}`
        : rawStreet;

    const structuredAddress = [
      params.orderData.block ? `Block ${params.orderData.block}` : "",
      street,
      params.orderData.house ? `House/Bldg ${params.orderData.house}` : "",
      params.orderData.floor_apt ? `${params.orderData.floor_apt}` : "",
    ]
      .filter(Boolean)
      .join(", ");

    const { data: orderRow, error: orderErr } = await supabase
      .from("orders")
      .insert({
        order_number: orderNumber,
        status: "processing",
        currency: "KWD",
        subtotal: computedSubtotal,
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
          address_1: structuredAddress || params.orderData.address || "",
          location_pin_url: params.orderData.location_pin_url || "",
        },
      })
      .select("id, order_number")
      .single();

    if (orderErr || !orderRow) {
      console.error("[wa-bot] Order insert failed:", orderErr?.message);
      return null;
    }

    const { error: itemsErr } = await supabase.from("order_items").insert(
      items.map((it) => ({
        order_id: orderRow.id,
        sku: String(it.sku),
        name: String(it.name),
        quantity: Number(it.quantity),
        unit_price: Number(Number(it.unit_price).toFixed(3)),
        line_total: Number(
          (Number(it.quantity) * Number(it.unit_price)).toFixed(3)
        ),
      }))
    );

    // Do not keep an order with no items
    if (itemsErr) {
      console.error("[wa-bot] Order items insert failed:", itemsErr.message);
      await supabase.from("orders").delete().eq("id", orderRow.id);
      return null;
    }

    return {
      orderNumber: String(orderRow.order_number),
      subtotal: computedSubtotal,
      shippingFee: Number(shippingFee.toFixed(3)),
      total: Number(total.toFixed(3)),
      itemCount: items.reduce((sum, it) => sum + Number(it.quantity), 0),
    };
  } catch (err) {
    console.error("[wa-bot] Order save exception:", err);
    return null;
  }
}

async function callGemini(contents: GeminiContent[]): Promise<GeminiPart[]> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY!)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
            tools: GEMINI_TOOLS,
            contents,
            generationConfig: { maxOutputTokens: 2000 },
          }),
          cache: "no-store",
        }
      );

      if (res.ok) {
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
        };
        const parts = json.candidates?.[0]?.content?.parts ?? [];
        if (parts.length > 0) return parts;
      } else {
        const errText = await res.text().catch(() => "");
        console.error("[wa-bot] Gemini API error:", res.status, errText);
      }
    } catch (err) {
      console.error("[wa-bot] Gemini network error:", err);
    }
    if (attempt === 1) await sleep(800);
  }
  return [];
}

export async function handleAutoBotReply(params: {
  phone: string;
  customerName: string | null;
  messageType: string;
  textBody: string;
  waMessageId?: string;
  imageId?: string;
  audioId?: string;
  videoId?: string;
  orderPayload?: WaOrderPayload;
  replyToWaMessageId?: string;
}): Promise<void> {
  const senderDigits = params.phone.replace(/\D/g, "");
  let effectiveTextBody = params.textBody;

  // 1. Manual Team Resume Command: "#resume 965XXXXXXXX"
  if (
    TEAM_PHONE_NUMBER &&
    senderDigits === TEAM_PHONE_NUMBER &&
    params.messageType === "text" &&
    effectiveTextBody.trim().toLowerCase().startsWith("#resume")
  ) {
    const targetPhone = effectiveTextBody.replace(/[^0-9]/g, "");
    if (targetPhone.length >= 8) {
      await logOutbound({
        phone: targetPhone,
        customerName: null,
        body: `${HANDOVER_RESUME_MARKER} Bot re-enabled by team.`,
      });
      await sendWhatsAppMessage({
        to: TEAM_PHONE_NUMBER,
        customerName: "Team",
        text: `✅ Bot re-enabled for +${targetPhone}`,
      });
    } else {
      await sendWhatsAppMessage({
        to: TEAM_PHONE_NUMBER,
        customerName: "Team",
        text: "Usage: #resume 965XXXXXXXX",
      });
    }
    return;
  }

  // 2. If chat is in handover mode, forward directly to team & keep bot silent
  if (await isChatInHandoverMode(senderDigits)) {
    await forwardToTeamForHandover({
      customerPhone: senderDigits,
      customerName: params.customerName,
      messageType: params.messageType,
      textBody: effectiveTextBody,
      imageId: params.imageId,
      audioId: params.audioId,
      videoId: params.videoId,
    });
    return;
  }

  if (!GEMINI_API_KEY && params.messageType !== "order") return;
  if (
    ![
      "text",
      "image",
      "audio",
      "video",
      "order",
      "interactive",
      "button",
    ].includes(params.messageType)
  ) {
    return;
  }

  // 3. WhatsApp Catalog Cart Orders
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
      const tooMany =
        dbItem && dbItem.stockQty !== null && qty > dbItem.stockQty;
      if (!dbItem || !dbItem.inStock || tooMany) {
        oosLines.push(
          `• ${dbItem?.name || req.product_retailer_id} (${tooMany && dbItem.inStock ? `only ${dbItem.stockQty} available` : "Out of stock"})`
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
        text: `Out of stock:\n${oosLines.join("\n")}\n\nPlease select another item from our catalog.`,
      });
      return;
    }

    const shippingFee = subtotal >= 20 ? 0 : 1;
    const total = subtotal + shippingFee;
    let reply = `✅ *Catalog Order Received*\n${lines.join("\n")}`;
    if (oosLines.length > 0) reply += `\n\nUnavailable:\n${oosLines.join("\n")}`;
    reply += `\n\nSubtotal: KD ${subtotal.toFixed(3)}\nDelivery: KD ${shippingFee.toFixed(3)}\n*Total: KD ${total.toFixed(3)}*`;

    const saved = await getLastSavedAddress(params.phone);
    if (saved) {
      await sendSavedAddressChoiceButtons({
        to: params.phone,
        customerName: params.customerName,
        bodyText: `${reply}\n\nSaved address:\n${saved.summaryText}`,
      });
    } else {
      await sendWhatsAppAddressFlow({
        to: params.phone,
        customerName: params.customerName,
        bodyText: reply,
      });
    }
    return;
  }

  // 4. Cancel confirmation buttons
  const confirmCancel = effectiveTextBody.match(/^\[Reply\] Cancel (WA-\d+)$/);
  if (confirmCancel) {
    const orderNumber = confirmCancel[1];
    const done = await cancelWaOrder(params.phone, orderNumber);
    const msg = done
      ? `Order #${orderNumber} cancelled.`
      : `Order #${orderNumber} cannot be cancelled now. Please contact +965 99429456.`;
    if (done) {
      await logOutbound({
        phone: senderDigits,
        customerName: params.customerName,
        body: `${SESSION_RESET_MARKER} ${msg}`,
      });
    }
    await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: msg,
    });
    return;
  }
  if (effectiveTextBody === "[Reply] Keep Order") {
    await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: "OK, your order is not cancelled.",
    });
    return;
  }

  // Quick button handlers
  if (
    effectiveTextBody.includes("Add More Items") ||
    effectiveTextBody.includes("BTN_ADD_MORE")
  ) {
    const sent = await sendWhatsAppCatalogMessage({
      to: params.phone,
      customerName: params.customerName,
      bodyText: "Browse our catalog below or send a product photo:",
    });
    if (!sent) {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: "Send the next product photos or browse our WhatsApp Catalog.",
      });
    }
    return;
  }

  if (effectiveTextBody.startsWith("[FLOW_ADDRESS_SUBMIT]")) {
    const rawJson = effectiveTextBody
      .replace("[FLOW_ADDRESS_SUBMIT]", "")
      .trim();
    try {
      const f = JSON.parse(rawJson) as Record<string, string>;
      effectiveTextBody = `Name: ${f.customer_name || ""}\nGovernorate: ${f.governorate || ""}\nArea: ${f.area || ""}\nBlock: ${f.block || ""}\nStreet: ${f.street || ""}\nHouse/Building: ${f.house || ""}\nFloor/Apt: ${f.floor_apt || ""}`;
    } catch {
      await sendWhatsAppAddressFlow({
        to: params.phone,
        customerName: params.customerName,
        bodyText:
          "Could not read form details. Please fill the delivery form again.",
      });
      return;
    }
  }

  if (
    effectiveTextBody.includes("New Address") ||
    effectiveTextBody.includes("BTN_NEW_ADDR")
  ) {
    await sendWhatsAppAddressFlow({
      to: params.phone,
      customerName: params.customerName,
      bodyText: "Tap below to fill your Kuwait delivery address:",
    });
    return;
  }

  if (
    effectiveTextBody.includes("Use Saved Address") ||
    effectiveTextBody.includes("BTN_USE_SAVED_ADDR")
  ) {
    const saved = await getLastSavedAddress(params.phone);
    if (!saved) {
      await sendWhatsAppAddressFlow({
        to: params.phone,
        customerName: params.customerName,
        bodyText: "No saved address found. Please fill your delivery address:",
      });
      return;
    }
    effectiveTextBody = `Confirm COD order with my saved address:\nName: ${saved.customer_name}\nGovernorate: ${saved.governorate}\nArea: ${saved.area}\nAddress: ${saved.address_1}\nMap: ${saved.location_pin_url}`;
  }

  if (params.messageType === "text") {
    const wantsCancel = isOrderCancelCommand(effectiveTextBody);
    if (wantsCancel || isCartResetCommand(effectiveTextBody)) {
      const openOrder = wantsCancel
        ? await getLatestOpenWaOrder(params.phone)
        : null;

      if (openOrder) {
        await sendTwoButtons({
          to: params.phone,
          customerName: params.customerName,
          bodyText: `Cancel order #${openOrder}?`,
          buttons: [
            { id: "BTN_CANCEL_YES", title: `Cancel ${openOrder}` },
            { id: "BTN_CANCEL_NO", title: "Keep Order" },
          ],
        });
        return;
      }

      await logOutbound({
        phone: senderDigits,
        customerName: params.customerName,
        body: `${SESSION_RESET_MARKER} Cart reset.`,
      });
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: "Cart cleared.",
      });
      return;
    }
  }

  // 5. Build Gemini Conversation History
  try {
    const supabase = getSupabaseAdmin();
    const { data: history } = await supabase
      .from("whatsapp_messages")
      .select("direction, body, wa_message_id")
      .eq("phone_number", senderDigits)
      .order("created_at", { ascending: false })
      .limit(30);

    // The current message is added separately below
    const chronological = (history ?? [])
      .filter(
        (row) =>
          !params.waMessageId || row.wa_message_id !== params.waMessageId
      )
      .reverse();

    let startIdx = 0;
    for (let i = chronological.length - 1; i >= 0; i--) {
      if (String(chronological[i].body || "").includes(SESSION_RESET_MARKER)) {
        startIdx = i + 1;
        break;
      }
    }

    const contents: GeminiContent[] = chronological
      .slice(startIdx)
      .map((row) => ({
        role: row.direction === "inbound" ? "user" : "model",
        parts: [{ text: String(row.body || "") }],
      }));

    const currentParts: GeminiPart[] = [];
    const isImage = params.messageType === "image" && Boolean(params.imageId);
    const isAudio = params.messageType === "audio" && Boolean(params.audioId);
    const isVideo = params.messageType === "video" && Boolean(params.videoId);
    const isGetTotalBtn =
      effectiveTextBody.includes("Get Total / Order") ||
      effectiveTextBody.includes("BTN_GET_TOTAL");

    const cleanCaption = effectiveTextBody
      .replace(/^\[Image received\]$/i, "")
      .replace(/^\[Video received\]$/i, "")
      .replace(/^\[Image\]\s*/i, "")
      .replace(/^\[Video\]\s*/i, "")
      .trim();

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
        quotedContext = `\n[QUOTED_REPLY_CONTEXT: Customer is replying to ${who}: "${String(quotedMsg.body).trim()}"]`;
      }
    }

    if (isAudio && params.audioId) {
      const media = await downloadMetaMediaAsBase64(params.audioId);
      if (!media) {
        await sendWhatsAppMessage({
          to: params.phone,
          customerName: params.customerName,
          text: "Could not download voice note. Please send it again or type.",
        });
        return;
      }
      currentParts.push({
        inline_data: {
          mime_type: media.mimeType.split(";")[0].trim() || "audio/ogg",
          data: media.base64,
        },
      });
      currentParts.push({
        text: `Listen to this voice note and respond briefly in the exact language spoken.${quotedContext}`,
      });
    } else if (isImage && params.imageId) {
      const media = await downloadMetaMediaAsBase64(params.imageId);
      if (media) {
        currentParts.push({
          inline_data: { mime_type: media.mimeType, data: media.base64 },
        });
      }
      currentParts.push({
        text: `Customer ALREADY sent this image.${cleanCaption ? ` Caption: "${cleanCaption}".` : ""}${quotedContext}\nIf a clear KD price/SKU is visible, reply in 1 line. Otherwise call handover_to_team (NEVER ask them to share a photo).`,
      });
    } else if (isVideo && params.videoId) {
      const media = await downloadMetaMediaAsBase64(params.videoId);
      if (!media) {
        await sendWhatsAppMessage({
          to: params.phone,
          customerName: params.customerName,
          text: "Thank you for sharing this video. Our team has received your request and will connect with you shortly.",
        });
        await logOutbound({
          phone: senderDigits,
          customerName: params.customerName,
          body: `${HANDOVER_PAUSE_MARKER} [REASON: VIDEO_DOWNLOAD_FAILED]`,
        });
        await forwardToTeamForHandover({
          customerPhone: senderDigits,
          customerName: params.customerName,
          messageType: "video",
          textBody: effectiveTextBody,
          reason: "VIDEO_DOWNLOAD_FAILED",
          videoId: params.videoId,
        });
        return;
      }
      currentParts.push({
        inline_data: {
          mime_type: media.mimeType.split(";")[0].trim() || "video/mp4",
          data: media.base64,
        },
      });
      currentParts.push({
        text: `Analyze this customer video.${cleanCaption ? ` Caption: "${cleanCaption}".` : ""}${quotedContext}\nIf it's a normal product video/reel, answer briefly in 1 line in customer's language. Call handover_to_team ONLY if it shows damage/defect/wrong item or complaint.`,
      });
    } else if (isGetTotalBtn) {
      currentParts.push({
        text: "The customer clicked 'Get Total / Order'. List ONLY the noted items in this active session with SKU & price in KD (3 decimals), then Subtotal, Delivery (0.000 KD if >= 20 KD, else 1.000 KD), and Final Total.",
      });
    } else {
      currentParts.push({ text: `${effectiveTextBody}${quotedContext}` });
    }

    contents.push({ role: "user", parts: currentParts });

    // 6. Agentic Tool-Calling Loop (max 5 iterations)
    let sentImagesCount = 0;
    let firstSentSku: string | undefined;
    let catalogRequested = false;
    let catalogMessage = "";
    let handedOver = false;
    let orderConfirmedText = "";
    let finalReplyText = "";
    let searched = false;
    let corrected = false;
    const wantsRepeat = /dobara|phir se|fir se|again|resend/i.test(
      effectiveTextBody
    );

    for (let step = 0; step < 5; step++) {
      const modelParts = await callGemini(contents);
      if (modelParts.length === 0) break;

      contents.push({ role: "model", parts: modelParts });

      const functionCalls = modelParts.filter((p) => p.functionCall);
      const textParts = modelParts
        .map((p) => p.text || "")
        .join("")
        .trim();
      // Text written before a tool result is not a final answer
      finalReplyText = functionCalls.length === 0 ? textParts : "";

      if (functionCalls.length === 0) {
        // "Not available" without searching: make the model search first
        const denies =
          /available (nahi|nahin)|nahi(n)? (hai|hain|milta)|not available|do(n't| not) (have|sell)|غير متوفر/i.test(
            textParts
          );
        if (denies && !searched && !corrected) {
          corrected = true;
          finalReplyText = "";
          contents.push({
            role: "user",
            parts: [
              {
                text: "[SYSTEM CHECK] You have not searched inventory in this turn. Call search_products for what the customer asked, then answer.",
              },
            ],
          });
          continue;
        }
        break;
      }

      const responseParts: GeminiPart[] = [];

      for (const part of functionCalls) {
        const fc = part.functionCall!;
        const args = (fc.args || {}) as Record<string, unknown>;
        const respond = (response: Record<string, unknown>) =>
          responseParts.push({
            functionResponse: { id: fc.id, name: fc.name, response },
          });

        if (fc.name === "list_categories") {
          const categories = await listAvailableCategoriesFromSupabase();
          respond({ count: categories.length, categories });
        } else if (fc.name === "send_catalog") {
          catalogRequested = true;
          catalogMessage = String(args.message || "").trim();
          respond({ status: "queued" });
        } else if (fc.name === "search_products") {
          searched = true;
          const query = String(args.query || "").trim();
          const limit = Number(args.limit || 5);
          const results = await searchInventorySmart(query, limit);
          respond({ count: results.length, products: results });
        } else if (fc.name === "send_product_images") {
          const rawSkus = Array.isArray(args.skus) ? args.skus : [];
          const skus = rawSkus
            .map((s) => String(s).trim())
            .filter(Boolean)
            .filter(
              (sku) =>
                wantsRepeat ||
                !chronological
                  .slice(startIdx)
                  .some((row) =>
                    String(row.body || "").includes(`SKU: ${sku} —`)
                  )
            )
            .slice(0, 5);
          if (!params.replyToWaMessageId && skus.length > 0) {
            const imgLookup = await lookupInventoryBySkus(skus);
            for (const sku of skus) {
              const item = imgLookup[sku];
              if (item?.imageUrl) {
                const sent = await sendWhatsAppImage({
                  to: params.phone,
                  customerName: params.customerName,
                  imageUrl: item.imageUrl,
                  caption: `${item.name || item.sku}\nSKU: ${item.sku} — KD ${item.unitPrice.toFixed(3)}${item.inStock ? "" : " (Out of stock)"}`,
                });
                if (!sent) continue;
                if (!firstSentSku) firstSentSku = item.sku;
                sentImagesCount++;
                await sleep(100);
              }
            }
          }
          respond({
            sent_count: sentImagesCount,
            note: "Photos already sent earlier in this chat are skipped.",
          });
        } else if (fc.name === "create_order") {
          if (orderConfirmedText) continue;
          const orderData = args as unknown as ParsedOrderJson;
          if (!isValidRealAddress(orderData)) {
            await sendWhatsAppAddressFlow({
              to: params.phone,
              customerName: params.customerName,
              bodyText: "Please complete your Kuwait delivery address:",
            });
            return;
          }
          const checked = await verifyOrderItems(orderData.items);
          if (!checked.ok) {
            respond({ status: "failed", reason: checked.reason });
            continue;
          }
          const saved = await saveConfirmedOrderToSupabase({
            phone: params.phone,
            fallbackName: params.customerName,
            orderData: { ...orderData, items: checked.items },
          });
          if (saved) {
            orderConfirmedText = `✅ *Order #${saved.orderNumber} Confirmed!*\n• Items: ${saved.itemCount}\n• Subtotal: KD ${saved.subtotal.toFixed(3)}\n• Delivery: KD ${saved.shippingFee.toFixed(3)}\n• *Total (COD): KD ${saved.total.toFixed(3)}*\n\nThank you for shopping with Shop & Hope Kuwait.`;
            await logOutbound({
              phone: senderDigits,
              customerName: params.customerName,
              body: `${SESSION_RESET_MARKER} Order #${saved.orderNumber} completed.`,
            });
            respond({ status: "confirmed", order_number: saved.orderNumber });
          } else {
            respond({ status: "failed", reason: "Could not save the order." });
          }
        } else if (fc.name === "handover_to_team") {
          const reason = String(args.reason || "escalated_by_ai");
          await sendWhatsAppMessage({
            to: params.phone,
            customerName: params.customerName,
            text: "Thank you for sharing this. Our team has received your request and will connect with you shortly.",
          });
          await logOutbound({
            phone: senderDigits,
            customerName: params.customerName,
            body: `${HANDOVER_PAUSE_MARKER} [REASON: ${reason}]`,
          });
          await forwardToTeamForHandover({
            customerPhone: senderDigits,
            customerName: params.customerName,
            messageType: params.messageType,
            textBody: effectiveTextBody,
            reason,
            imageId: params.imageId,
            audioId: params.audioId,
            videoId: params.videoId,
          });
          handedOver = true;
          break;
        }
      }

      if (handedOver || orderConfirmedText) break;
      contents.push({ role: "user", parts: responseParts });
    }

    if (handedOver) return;

    // Never let a same-day promise reach the customer
    const promisesSameDay =
      /(same[- ]?day|aaj( hi)?)[^.?!]*(mil ja(a)?ye?g[ia]|deliver(y)? (ho ja|kar d)[a-z]*)/i.test(
        finalReplyText
      ) && !/\b(nahi|nahin)\b/i.test(finalReplyText);
    if (promisesSameDay) {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: "Standard delivery 1-2 working days hai. Aaj delivery ke liye team confirm karke aapko batayegi.",
      });
      await forwardToTeamForHandover({
        customerPhone: senderDigits,
        customerName: params.customerName,
        messageType: params.messageType,
        textBody: effectiveTextBody,
        reason: "SAME_DAY_DELIVERY_REQUEST",
      });
      return;
    }

    if (orderConfirmedText) {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: orderConfirmedText,
      });
      return;
    }

    if (isGetTotalBtn && finalReplyText) {
      const saved = await getLastSavedAddress(params.phone);
      if (saved) {
        await sendSavedAddressChoiceButtons({
          to: params.phone,
          customerName: params.customerName,
          bodyText: `${finalReplyText}\n\nSaved address:\n${saved.summaryText}`,
        });
      } else {
        await sendWhatsAppAddressFlow({
          to: params.phone,
          customerName: params.customerName,
          bodyText: finalReplyText,
        });
      }
      return;
    }

    if (sentImagesCount > 0 || catalogRequested) {
      const bodyToSend =
        finalReplyText ||
        catalogMessage ||
        "Browse our catalog below or swipe-reply on any photo to order:";
      const catalogSent = await sendWhatsAppCatalogMessage({
        to: params.phone,
        customerName: params.customerName,
        bodyText: bodyToSend,
        thumbnailProductRetailerId: firstSentSku,
      });
      if (!catalogSent) {
        await sendWhatsAppMessage({
          to: params.phone,
          customerName: params.customerName,
          text: bodyToSend,
        });
      }
      return;
    }

    if (finalReplyText) {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: finalReplyText,
        withOrderButtons: finalReplyText.startsWith("✅ Noted:"),
      });
      return;
    }

    // Nothing to send: never leave the customer without a reply
    await sendFallback(params, effectiveTextBody);
  } catch (err) {
    console.error("[wa-bot] Auto-reply failed:", err);
    await sendFallback(params, effectiveTextBody).catch(() => {});
  }
}

async function sendFallback(
  params: {
    phone: string;
    customerName: string | null;
    messageType: string;
  },
  textBody: string
): Promise<void> {
  await sendWhatsAppMessage({
    to: params.phone,
    customerName: params.customerName,
    text: "Sorry, we could not process this. Our team will check and reply shortly.",
  });
  await forwardToTeamForHandover({
    customerPhone: params.phone.replace(/\D/g, ""),
    customerName: params.customerName,
    messageType: params.messageType,
    textBody,
    reason: "BOT_NO_REPLY",
  });
}
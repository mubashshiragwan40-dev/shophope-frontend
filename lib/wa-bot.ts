// lib/wa-bot.ts
import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const GRAPH_VERSION = process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
const PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID?.trim();
const ACCESS_TOKEN = process.env.META_WA_ACCESS_TOKEN?.trim();
const ADDRESS_FLOW_ID = process.env.META_WA_ADDRESS_FLOW_ID?.trim() || "";
const TEAM_PHONE_NUMBER =
  process.env.META_WA_TEAM_PHONE_NUMBER?.replace(/\D/g, "") || "";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL =
  process.env.GEMINI_WA_MODEL?.trim() || "gemini-2.5-flash";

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
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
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

6. ORDER CREATION:
   - Only consider items AFTER the last "${SESSION_RESET_MARKER}" marker.
   - Call \`create_order\` ONLY when ALL required fields are present: Name, Area, Block, Street, and House/Building (or Google Maps pin URL).`;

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
                  name: { type: "STRING" },
                  sku: { type: "STRING" },
                  quantity: { type: "INTEGER" },
                  unit_price: { type: "NUMBER" },
                },
                required: ["name", "quantity", "unit_price"],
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
    lower.includes("order hata")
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
      .limit(200);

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
  const { data } = await supabase
    .from("whatsapp_messages")
    .select("body, direction")
    .eq("phone_number", cleanPhone)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(15);

  if (!data || data.length === 0) return false;
  for (const row of data) {
    const b = String(row.body || "");
    if (b.includes(HANDOVER_RESUME_MARKER)) return false;
    if (b.includes(HANDOVER_PAUSE_MARKER)) return true;
  }
  return false;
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

  const header = `🔔 *New Customer Handover*\n• Customer: ${params.customerName || "Unknown"}\n• Phone: +${params.customerPhone}\n• Type: ${params.messageType}${params.reason ? `\n• Reason: ${params.reason}` : ""}${params.textBody ? `\n• Message: ${params.textBody}` : ""}\n\nReply \`#resume ${params.customerPhone}\` when done to re-enable the bot for this chat.`;

  await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: TEAM_PHONE_NUMBER,
        type: "text",
        text: { preview_url: false, body: header.slice(0, 4096) },
      }),
      cache: "no-store",
    }
  ).catch((err) => console.error("[wa-bot] Team text forward failed:", err));

  const mediaId = params.imageId || params.audioId || params.videoId;
  const mediaType = params.imageId
    ? "image"
    : params.audioId
      ? "audio"
      : params.videoId
        ? "video"
        : null;

  if (!mediaId || !mediaType) return;

  const sendMedia = async (targetMediaId: string) => {
    const mediaPayload: Record<string, unknown> = { id: targetMediaId };
    if (mediaType !== "audio") {
      mediaPayload.caption =
        `Customer: +${params.customerPhone}${params.textBody ? ` | ${params.textBody}` : ""}`.slice(
          0,
          1024
        );
    }
    return fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: TEAM_PHONE_NUMBER,
          type: mediaType,
          [mediaType]: mediaPayload,
        }),
        cache: "no-store",
      }
    );
  };

  let mediaRes = await sendMedia(mediaId);
  if (mediaRes.ok) return;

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

  if (!freshMediaId) return;
  mediaRes = await sendMedia(freshMediaId);
  if (!mediaRes.ok) {
    console.error("[wa-bot] Re-uploaded team media forward failed:", mediaRes.status);
  }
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
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return;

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

  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: data.messages?.[0]?.id?.trim() || null,
    phone_number: params.to,
    customer_name: params.customerName,
    direction: "outbound",
    message_type: params.withOrderButtons ? "interactive" : "text",
    body: params.text,
    status: res.ok ? "sent" : "failed",
  });
}

async function sendWhatsAppCatalogMessage(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
  thumbnailProductRetailerId?: string;
}): Promise<boolean> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return false;

  const parameters: Record<string, string> = {};
  if (params.thumbnailProductRetailerId) {
    parameters.thumbnail_product_retailer_id = params.thumbnailProductRetailerId;
  }

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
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
      }),
      cache: "no-store",
    }
  );

  if (!res.ok) return false;
  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
  };
  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: data.messages?.[0]?.id?.trim() || null,
    phone_number: params.to,
    customer_name: params.customerName,
    direction: "outbound",
    message_type: "interactive",
    body: `${params.bodyText} [Catalog Sent]`,
    status: "sent",
  });
  return true;
}

async function sendWhatsAppAddressFlow(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
}): Promise<void> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN || !ADDRESS_FLOW_ID) {
    await sendWhatsAppMessage({
      to: params.to,
      customerName: params.customerName,
      text: `${params.bodyText}\n\n${ADDRESS_FORM_TEMPLATE}`,
    });
    return;
  }

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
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
      }),
      cache: "no-store",
    }
  );

  if (!res.ok) {
    await sendWhatsAppMessage({
      to: params.to,
      customerName: params.customerName,
      text: `${params.bodyText}\n\n${ADDRESS_FORM_TEMPLATE}`,
    });
    return;
  }

  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
  };
  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: data.messages?.[0]?.id?.trim() || null,
    phone_number: params.to,
    customer_name: params.customerName,
    direction: "outbound",
    message_type: "interactive",
    body: `${params.bodyText} [Flow Form Sent]`,
    status: "sent",
  });
}

async function sendSavedAddressChoiceButtons(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
}): Promise<void> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return;

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: params.to,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: params.bodyText.slice(0, 1000) },
          action: {
            buttons: [
              {
                type: "reply",
                reply: { id: "BTN_USE_SAVED_ADDR", title: "Use Saved Address" },
              },
              {
                type: "reply",
                reply: { id: "BTN_NEW_ADDR", title: "New Address" },
              },
            ],
          },
        },
      }),
      cache: "no-store",
    }
  );

  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
  };
  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: data.messages?.[0]?.id?.trim() || null,
    phone_number: params.to,
    customer_name: params.customerName,
    direction: "outbound",
    message_type: "interactive",
    body: params.bodyText,
    status: res.ok ? "sent" : "failed",
  });
}

async function sendWhatsAppImage(params: {
  to: string;
  customerName: string | null;
  imageUrl: string;
  caption: string;
}): Promise<void> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN || !params.imageUrl) return;
  const safeCaption = params.caption.trim().slice(0, 1024);

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: params.to,
        type: "image",
        image: { link: params.imageUrl, caption: safeCaption },
      }),
      cache: "no-store",
    }
  );

  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
  };
  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: data.messages?.[0]?.id?.trim() || null,
    phone_number: params.to,
    customer_name: params.customerName,
    direction: "outbound",
    message_type: "image",
    body: `[Image] ${safeCaption}`,
    status: res.ok ? "sent" : "failed",
  });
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
    map[sku] = {
      sku,
      name: String(v.name || sku).trim(),
      unitPrice,
      inStock: v.in_stock === true && (stockQty === null || stockQty > 0),
      stockQty,
      imageUrl:
        (v.image_url ? String(v.image_url).trim() : null) ||
        parentImages.get(Number(v.product_id)) ||
        null,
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
      map[sku] = {
        sku,
        name: String(p.name || sku).trim(),
        unitPrice,
        inStock: p.in_stock === true && (stockQty === null || stockQty > 0),
        stockQty,
        imageUrl: p.primary_image ? String(p.primary_image).trim() : null,
      };
    }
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
    .slice(0, 3);

  if (tokens.length === 0) return [];

  const orConditions = tokens
    .flatMap((token) => [`name.ilike.%${token}%`, `sku.ilike.%${token}%`])
    .join(",");

  const supabase = getSupabaseAdmin();
  const { data: products } = await supabase
    .from("products")
    .select(
      "sku, name, regular_price, sale_price, in_stock, stock_qty, primary_image"
    )
    .eq("published", true)
    .or(orConditions)
    .limit(Math.min(5, Math.max(1, limit)));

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
    return {
      base64: Buffer.from(arrayBuffer).toString("base64"),
      mimeType: metaData.mime_type || "application/octet-stream",
    };
  } catch (err) {
    console.error("[wa-bot] Media download failed:", err);
    return null;
  }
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
    if (!isValidRealAddress(params.orderData)) return null;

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

    const structuredAddress = [
      params.orderData.block ? `Block ${params.orderData.block}` : "",
      params.orderData.street ? `${params.orderData.street}` : "",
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
          address_1: structuredAddress || params.orderData.address || "",
          location_pin_url: params.orderData.location_pin_url || "",
        },
      })
      .select("id, order_number")
      .single();

    if (orderErr || !orderRow) return null;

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

    await supabase.from("order_items").insert(orderItems);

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

async function callGemini(contents: GeminiContent[]): Promise<GeminiPart[]> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY!)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        tools: GEMINI_TOOLS,
        contents,
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 800,
        },
      }),
      cache: "no-store",
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error("[wa-bot] Gemini API error:", res.status, errText);
    return [];
  }

  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
  };

  return json.candidates?.[0]?.content?.parts ?? [];
}

export async function handleAutoBotReply(params: {
  phone: string;
  customerName: string | null;
  messageType: string;
  textBody: string;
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
      const supabase = getSupabaseAdmin();
      await supabase.from("whatsapp_messages").insert({
        wa_message_id: null,
        phone_number: targetPhone,
        customer_name: null,
        direction: "outbound",
        message_type: "text",
        body: `${HANDOVER_RESUME_MARKER} Bot re-enabled by team.`,
        status: "sent",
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
  const inHandover = await isChatInHandoverMode(senderDigits);
  if (inHandover && !isCancelCommand(effectiveTextBody)) {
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
    params.messageType !== "text" &&
    params.messageType !== "image" &&
    params.messageType !== "audio" &&
    params.messageType !== "video" &&
    params.messageType !== "order" &&
    params.messageType !== "interactive" &&
    params.messageType !== "button"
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

  // 4. Quick button handlers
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

  if (params.messageType === "text" && isCancelCommand(effectiveTextBody)) {
    const supabase = getSupabaseAdmin();
    const cancelledOrderNum = await cancelLatestWaOrderInSupabase(params.phone);
    const resetMsg = cancelledOrderNum
      ? `Order #${cancelledOrderNum} cancelled. Cart cleared.`
      : "Cart cleared.";

    await supabase.from("whatsapp_messages").insert({
      wa_message_id: null,
      phone_number: senderDigits,
      customer_name: params.customerName,
      direction: "outbound",
      message_type: "text",
      body: `${SESSION_RESET_MARKER} ${HANDOVER_RESUME_MARKER} ${resetMsg}`,
      status: "sent",
    });

    await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: resetMsg,
    });
    return;
  }

  // 5. Build Gemini Conversation History
  try {
    const supabase = getSupabaseAdmin();
    const { data: history } = await supabase
      .from("whatsapp_messages")
      .select("direction, body")
      .eq("phone_number", senderDigits)
      .order("created_at", { ascending: false })
      .limit(20);

    const chronological = (history ?? []).reverse();
    let startIdx = 0;
    for (let i = chronological.length - 1; i >= 0; i--) {
      if (String(chronological[i].body || "").includes(SESSION_RESET_MARKER)) {
        startIdx = i + 1;
        break;
      }
    }
    const activeHistory = chronological.slice(startIdx);

    const contents: GeminiContent[] = activeHistory.map((row) => ({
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
      .replace(/^\[Image\]\s*/i, "")
      .replace(/^\[Image received\]$/i, "")
      .replace(/^\[Video\]\s*/i, "")
      .replace(/^\[Video received\]$/i, "")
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
        await supabase.from("whatsapp_messages").insert({
          wa_message_id: null,
          phone_number: senderDigits,
          customer_name: params.customerName,
          direction: "outbound",
          message_type: "text",
          body: `${HANDOVER_PAUSE_MARKER} [REASON: VIDEO_DOWNLOAD_FAILED]`,
          status: "sent",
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

    // 6. Agentic Tool-Calling Loop (max 3 iterations)
    let sentImagesCount = 0;
    let firstSentSku: string | undefined;
    let catalogRequested = false;
    let catalogMessage = "";
    let handedOver = false;
    let orderConfirmedText = "";
    let finalReplyText = "";

    for (let step = 0; step < 3; step++) {
      const modelParts = await callGemini(contents);
      if (modelParts.length === 0) break;

      contents.push({ role: "model", parts: modelParts });

      const functionCalls = modelParts.filter((p) => p.functionCall);
      const textParts = modelParts
        .map((p) => p.text || "")
        .join("")
        .trim();
      if (textParts) finalReplyText = textParts;

      if (functionCalls.length === 0) break;

      const responseParts: GeminiPart[] = [];

      for (const part of functionCalls) {
        const fc = part.functionCall!;
        const args = (fc.args || {}) as Record<string, unknown>;

        if (fc.name === "list_categories") {
          const categories = await listAvailableCategoriesFromSupabase();
          responseParts.push({
            functionResponse: {
              name: "list_categories",
              response: { count: categories.length, categories },
            },
          });
        } else if (fc.name === "send_catalog") {
          catalogRequested = true;
          catalogMessage = String(args.message || "").trim();
          responseParts.push({
            functionResponse: {
              name: "send_catalog",
              response: { status: "queued" },
            },
          });
        } else if (fc.name === "search_products") {
          const query = String(args.query || "").trim();
          const limit = Number(args.limit || 5);
          const results = await searchInventorySmart(query, limit);
          responseParts.push({
            functionResponse: {
              name: "search_products",
              response: { count: results.length, products: results },
            },
          });
        } else if (fc.name === "send_product_images") {
          const rawSkus = Array.isArray(args.skus) ? args.skus : [];
          const skus = rawSkus.map((s) => String(s).trim()).filter(Boolean).slice(0, 5);
          if (!params.replyToWaMessageId && skus.length > 0) {
            const imgLookup = await lookupInventoryBySkus(skus);
            for (const sku of skus) {
              const item = imgLookup[sku];
              if (item?.imageUrl) {
                await sendWhatsAppImage({
                  to: params.phone,
                  customerName: params.customerName,
                  imageUrl: item.imageUrl,
                  caption: `${item.name || item.sku}\nSKU: ${item.sku} — KD ${item.unitPrice.toFixed(3)}${item.inStock ? "" : " (Out of stock)"}`,
                });
                if (!firstSentSku) firstSentSku = item.sku;
                sentImagesCount++;
                await sleep(100);
              }
            }
          }
          responseParts.push({
            functionResponse: {
              name: "send_product_images",
              response: { sent_count: sentImagesCount },
            },
          });
        } else if (fc.name === "create_order") {
          const orderData = args as unknown as ParsedOrderJson;
          if (!isValidRealAddress(orderData)) {
            await sendWhatsAppAddressFlow({
              to: params.phone,
              customerName: params.customerName,
              bodyText: "Please complete your Kuwait delivery address:",
            });
            return;
          }
          const saved = await saveConfirmedOrderToSupabase({
            phone: params.phone,
            fallbackName: params.customerName,
            orderData,
          });
          if (saved) {
            orderConfirmedText = `✅ *Order #${saved.orderNumber} Confirmed!*\n• Items: ${saved.itemCount}\n• Subtotal: KD ${saved.subtotal.toFixed(3)}\n• Delivery: KD ${saved.shippingFee.toFixed(3)}\n• *Total (COD): KD ${saved.total.toFixed(3)}*\n\nThank you for shopping with Shop & Hope Kuwait.`;
            await supabase.from("whatsapp_messages").insert({
              wa_message_id: null,
              phone_number: senderDigits,
              customer_name: params.customerName,
              direction: "outbound",
              message_type: "text",
              body: `${SESSION_RESET_MARKER} Order #${saved.orderNumber} completed.`,
              status: "sent",
            });
            responseParts.push({
              functionResponse: {
                name: "create_order",
                response: { status: "confirmed", order_number: saved.orderNumber },
              },
            });
          } else {
            responseParts.push({
              functionResponse: {
                name: "create_order",
                response: { status: "failed" },
              },
            });
          }
        } else if (fc.name === "handover_to_team") {
          const reason = String(args.reason || "escalated_by_ai");
          await sendWhatsAppMessage({
            to: params.phone,
            customerName: params.customerName,
            text: "Thank you for sharing this. Our team has received your request and will connect with you shortly.",
            withOrderButtons: false,
          });
          await supabase.from("whatsapp_messages").insert({
            wa_message_id: null,
            phone_number: senderDigits,
            customer_name: params.customerName,
            direction: "outbound",
            message_type: "text",
            body: `${HANDOVER_PAUSE_MARKER} [REASON: ${reason}]`,
            status: "sent",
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

    if (orderConfirmedText) {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: orderConfirmedText,
        withOrderButtons: false,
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
          withOrderButtons: false,
        });
      }
      return;
    }

    if (finalReplyText) {
      const isNotedConfirmation = finalReplyText.startsWith("✅ Noted:");
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: finalReplyText,
        withOrderButtons: isNotedConfirmation,
      });
    }
  } catch (err) {
    console.error("[wa-bot] Auto-reply failed:", err);
  }
}
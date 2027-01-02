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

const SEARCH_STOP_WORDS = new Set([
  "hai",
  "kya",
  "ke",
  "ki",
  "ka",
  "ko",
  "mein",
  "me",
  "mai",
  "main",
  "mene",
  "maine",
  "are",
  "arre",
  "yaar",
  "bro",
  "ji",
  "haan",
  "nahi",
  "nhi",
  "wo",
  "woh",
  "ye",
  "yeh",
  "jo",
  "to",
  "toh",
  "bhi",
  "se",
  "par",
  "pe",
  "ab",
  "kese",
  "kaise",
  "kaisa",
  "kaisi",
  "kuch",
  "koi",
  "kisi",
  "mera",
  "meri",
  "mere",
  "ap",
  "aap",
  "apke",
  "aapke",
  "tum",
  "tera",
  "teri",
  "tere",
  "video",
  "vdo",
  "clip",
  "reel",
  "audio",
  "voice",
  "note",
  "message",
  "msg",
  "share",
  "bheja",
  "bheji",
  "bhejo",
  "diya",
  "di",
  "kiya",
  "kar",
  "karo",
  "kr",
  "kro",
  "raha",
  "rahi",
  "rahe",
  "tha",
  "thi",
  "the",
  "ho",
  "hoga",
  "show",
  "send",
  "give",
  "please",
  "pls",
  "image",
  "images",
  "photo",
  "photos",
  "pic",
  "pics",
  "picture",
  "pictures",
  "product",
  "products",
  "item",
  "items",
  "do",
  "de",
  "dikhao",
  "dikhana",
  "chahiye",
  "available",
  "price",
  "rate",
  "kitne",
  "kitna",
  "pass",
  "paas",
  "ya",
  "or",
  "aur",
  "konsa",
  "konse",
  "wali",
  "wala",
  "and",
  "for",
  "with",
  "that",
  "this",
  "have",
  "you",
  "about",
]);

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
  subtotal?: number;
  shipping_fee?: number;
  total?: number;
}

const SHOP_INFO = `
- Store Name: Shop & Hope Kuwait
- Website: https://shophope.online
- Store Type: 100% Online Store ONLY (NO physical shop, NO showroom, NO walk-in visits).
- Delivery: Home delivery across ALL of Kuwait (Cash on Delivery / COD).
- Delivery Charges:
  * Subtotal >= 20.000 KD -> FREE delivery (0.000 KD)
  * Subtotal < 20.000 KD -> 1.000 KD delivery fee
- Support Phone / WhatsApp: +965 99429456
`;

const SYSTEM_PROMPT = `You are the official, concise WhatsApp sales assistant for "Shop & Hope Kuwait".

STORE INFORMATION:
${SHOP_INFO}

1. BRAND TONE — STRICT SHORT MODE:
   - Be crisp, polite, and professional (1 line max for confirmations).
   - NEVER use "bhai", "ji bhai", "yaar", "bro", or small talk.

2. STRICT INVENTORY & ANTI-HALLUCINATION:
   - NEVER guess or invent product names, SKUs, availability, or prices!
   - When [INVENTORY_LOOKUP] is EMPTY **for a TEXT-only message**, reply in the customer's language: "Sorry, not found in our catalog right now. Please share a photo if you have one."
   - **CRITICAL:** If the customer ALREADY sent an **image or video** and no clear KD price tag is visible / not matched in [INVENTORY_LOOKUP], NEVER ask them to share a photo! Reply ONLY: \`[TEAM_HANDOVER]\`
   - Prices are ALWAYS for **1 single piece (1 pc)** unless explicitly printed otherwise (e.g. "2 PCS", "Set of 3").

3. AUTO PRODUCT IMAGE SENDING (NO DUPLICATE TEXT LIST):
   - When [INVENTORY_LOOKUP] has matching products and the customer is searching/asking for products or images, emit [[SEND_IMAGE:SKU]] tags (max 5).
   - CRITICAL: Because every image ALREADY includes the Name, SKU, and KD Price in its caption, DO NOT repeat a numbered 1-5 text list below the images! Write ONLY 1 short line in the customer's language.
   - CRITICAL: NEVER emit [[SEND_IMAGE:SKU]] when the customer is replying to/selecting a quoted product (e.g., "ye", "ye wali", "this one", "1 pc"). Just reply in 1 line:
     "✅ Noted: [Product Name] ([SKU]) — KD [Price] (1 pc)"

4. STRICT LANGUAGE MIRRORING (CRITICAL):
   - If the customer writes in **Roman Hindi / Hinglish** (e.g., "kese ho", "hoodie hai kya", "ye kitne ka hai", "are mene jo video share ki"), you MUST reply in **natural Roman Hinglish** (e.g., "Main theek hoon! Aaj kya order karna chahenge?", "Ji, hoodie available hai."). NEVER switch to pure English when the customer writes Hinglish!
   - If the customer writes in **English**, reply in **English**.
   - If the customer writes in **Arabic**, reply in **Arabic**.

5. ORDER BILLING & EXACT WEBSITE CHECKOUT FORM:
   - Scan conversation history ONLY AFTER the last "${SESSION_RESET_MARKER}" marker.
   - Delivery fee: Subtotal >= 20.000 KD -> 0.000 KD; Subtotal < 20.000 KD -> 1.000 KD.
   - When the customer clicks "Get Total / Order", list ONLY items, Subtotal, Delivery, and Total. NEVER paste the Name/Governorate/Area/Block/Street/House template yourself.
   - NEVER emit \`\`\`order_json\`\`\` if ANY of Name, Area, Block, Street, or House/Building is missing (unless a Google Maps URL is given).
   - When ALL required fields ARE provided, write ONLY 1 short line ("Order confirmed!") followed by \`\`\`order_json\`\`\` (the system will attach the official receipt automatically).

6. URGENT DELIVERY, SPECIAL REQUESTS & ESCALATION (HANDOVER):
   - Standard delivery is 1-2 working days.
   - If the customer asks for **same-day / urgent delivery** the FIRST time, politely inform them in their language that standard delivery takes 1-2 working days.
   - **IF the customer insists again**, says **"pucho na"**, **"check with your team"**, **"please do something"**, asks for a **special exception / discount / bulk order / human agent**, or asks **anything you cannot resolve**:
     Reply ONLY: \`[TEAM_HANDOVER]\`
   - NEVER repeat the same "not possible" message twice in a row!

\`\`\`order_json
{
  "customer_name": "Full Name",
  "governorate": "Hawalli / Farwaniya / Capital / etc.",
  "area": "Salmiya / etc.",
  "block": "10",
  "street": "Street 5",
  "house": "Building 12",
  "floor_apt": "",
  "address": "Block 10, Street 5, House 12",
  "location_pin_url": "",
  "items": [
    { "name": "Product Name", "sku": "CODE", "quantity": 1, "unit_price": 3.000 }
  ],
  "subtotal": 3.000,
  "shipping_fee": 1.000,
  "total": 4.000
}
\`\`\``;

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

async function forwardToTeamForHandover(params: {
  customerPhone: string;
  customerName: string | null;
  messageType: string;
  textBody: string;
  imageId?: string;
  audioId?: string;
  videoId?: string;
}): Promise<void> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN || !TEAM_PHONE_NUMBER) return;

  const header = `🔔 *New Customer Handover*\n• Customer: ${params.customerName || "Unknown"}\n• Phone: +${params.customerPhone}\n• Type: ${params.messageType}${params.textBody ? `\n• Message: ${params.textBody}` : ""}\n\nReply \`#resume ${params.customerPhone}\` when done to re-enable the bot for this chat.`;

  const textRes = await fetch(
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
  );

  if (!textRes.ok) {
    const errText = await textRes.text().catch(() => "");
    console.error("[wa-bot] Team text forward failed:", textRes.status, errText);
  }

  const mediaId = params.imageId || params.audioId || params.videoId;
  const mediaType = params.imageId
    ? "image"
    : params.audioId
      ? "audio"
      : params.videoId
        ? "video"
        : null;

  if (mediaId && mediaType) {
    const mediaRes = await fetch(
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
          [mediaType]: {
            id: mediaId,
            ...(mediaType !== "audio"
              ? {
                  caption: `Customer: +${params.customerPhone}${params.textBody ? ` | ${params.textBody}` : ""}`.slice(
                    0,
                    1024
                  ),
                }
              : {}),
          },
        }),
        cache: "no-store",
      }
    );

    if (!mediaRes.ok) {
      const errBody = await mediaRes.text().catch(() => "");
      console.error(
        `[wa-bot] Team ${mediaType} forward failed:`,
        mediaRes.status,
        errBody
      );
    }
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

async function sendWhatsAppCatalogMessage(params: {
  to: string;
  customerName: string | null;
  bodyText: string;
  thumbnailProductRetailerId?: string;
}): Promise<boolean> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN) return false;

  const trySend = async (withThumbnail: boolean) => {
    const parameters: Record<string, string> = {};
    if (withThumbnail && params.thumbnailProductRetailerId) {
      parameters.thumbnail_product_retailer_id =
        params.thumbnailProductRetailerId;
    }

    const payload = {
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
      error?: unknown;
    };
    return { ok: res.ok, data };
  };

  let result = await trySend(Boolean(params.thumbnailProductRetailerId));

  if (!result.ok && params.thumbnailProductRetailerId) {
    console.warn(
      "[wa-bot] Catalog thumbnail SKU failed, retrying without thumbnail:",
      params.thumbnailProductRetailerId,
      JSON.stringify(result.data)
    );
    result = await trySend(false);
  }

  if (!result.ok) {
    console.error(
      "[wa-bot] Catalog message send failed:",
      JSON.stringify(result.data)
    );
    return false;
  }

  const waMessageId = result.data.messages?.[0]?.id?.trim() || null;
  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: waMessageId,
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

  const payload = {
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
          flow_action_payload: {
            screen: "ADDRESS_SCREEN",
          },
        },
      },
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

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error("[wa-bot] Flow send failed, falling back to text:", errText);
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
  const waMessageId = data.messages?.[0]?.id?.trim() || null;

  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: waMessageId,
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

  const payload = {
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
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: waMessageId,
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
}): Promise<string | null> {
  if (!PHONE_NUMBER_ID || !ACCESS_TOKEN || !params.imageUrl) return null;

  const safeCaption = params.caption.trim().slice(0, 1024);

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: params.to,
    type: "image",
    image: {
      link: params.imageUrl,
      caption: safeCaption,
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
    error?: unknown;
  };
  if (!res.ok) {
    console.error(
      "[wa-bot] Image send failed:",
      params.imageUrl,
      JSON.stringify(data)
    );
  }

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
      body: `[Image] ${safeCaption}`,
      status: res.ok ? "sent" : "failed",
    })
    .select("id")
    .single();

  return insertedRow?.id != null ? String(insertedRow.id) : null;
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
  const tokens = queryText
    .toLowerCase()
    .replace(/[^\w\s-]/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !SEARCH_STOP_WORDS.has(w))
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
    if (!metaRes.ok) {
      const errText = await metaRes.text().catch(() => "");
      console.error("[wa-bot] Meta media lookup failed:", metaRes.status, errText);
      return null;
    }
    const metaData = (await metaRes.json()) as {
      url?: string;
      mime_type?: string;
    };
    if (!metaData.url) return null;

    const fileRes = await fetch(metaData.url, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
      cache: "no-store",
    });
    if (!fileRes.ok) {
      const errText = await fileRes.text().catch(() => "");
      console.error(
        "[wa-bot] Meta media file download failed:",
        fileRes.status,
        errText
      );
      return null;
    }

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
  videoId?: string;
  orderPayload?: WaOrderPayload;
  replyToWaMessageId?: string;
}): Promise<void> {
  const senderDigits = params.phone.replace(/\D/g, "");
  let effectiveTextBody = params.textBody;

  // -1. Manual Team Resume Command: "#resume 965XXXXXXXX" from TEAM_PHONE_NUMBER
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

  // -0.5. If THIS chat is currently handed over to the team, keep bot silent & forward message to team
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
        text: `Out of stock:\n${oosLines.join("\n")}\n\nPlease select another item from our catalog.`,
      });
      return;
    }

    const shippingFee = subtotal >= 20 ? 0 : 1;
    const total = subtotal + shippingFee;

    let reply = `✅ *Catalog Order Received*\n${lines.join("\n")}`;
    if (oosLines.length > 0) {
      reply += `\n\nUnavailable:\n${oosLines.join("\n")}`;
    }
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

  // 1. Handle "Add More Items" button -> open native WhatsApp Catalog button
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

  // 2. Handle WhatsApp Flow address form submission directly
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

  // 3. Handle "New Address" button -> open WhatsApp Flow pop-up form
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

  // 4. Handle "Use Saved Address" button -> inject last saved address from Supabase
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

  // 5. Real DB Cancel + Hard session reset (also clears any handover pause for this chat)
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
    const isVideo = params.messageType === "video" && Boolean(params.videoId);
    const cleanCaption = effectiveTextBody
      .replace(/^\[Image\]\s*/i, "")
      .replace(/^\[Image received\]$/i, "")
      .replace(/^\[Video\]\s*/i, "")
      .replace(/^\[Video received\]$/i, "")
      .trim();
    const hasCaptionQuestion = (isImage || isVideo) && cleanCaption.length > 0;

    const isGetTotalBtn =
      effectiveTextBody.includes("Get Total / Order") ||
      effectiveTextBody.includes("BTN_GET_TOTAL");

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
    const lookupQuery = hasCaptionQuestion ? cleanCaption : effectiveTextBody;
    if (
      !isAudio &&
      !isGetTotalBtn &&
      !params.replyToWaMessageId &&
      lookupQuery.length >= 3
    ) {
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
      } else {
        inventoryContext =
          "\n\n[INVENTORY_LOOKUP from Supabase]: EMPTY (0 matches found).";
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

      const cleanMime = media.mimeType.split(";")[0].trim() || "audio/ogg";
      currentParts.push({
        inline_data: { mime_type: cleanMime, data: media.base64 },
      });
      currentParts.push({
        text: `Listen and reply briefly (1 line) in the exact language spoken.${quotedContext} Never guess prices. Never emit order_json without Name, Area, Block, Street, and House/Building (or Map pin).`,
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
          text: `Customer ALREADY sent this image with caption: "${cleanCaption}"${quotedContext}${inventoryContext}

RULES:
- If a clear KD price tag is visible in the image OR matched in [INVENTORY_LOOKUP], reply in 1 short line in the customer's language.
- If the customer is asking for **same-day/urgent delivery** ("aaj hi chahiye") OR if no clear price/SKU is visible in the image, reply ONLY: '[TEAM_HANDOVER]' (NEVER say "Please share a photo"!).`,
        });
      } else {
        currentParts.push({
          text: `If a clear KD price tag is visible (or matched in [INVENTORY_LOOKUP]), reply in 1 line: '✅ Noted: [Color] [Product Name] [SKU] — KD [Price] (1 pc)'. Otherwise reply ONLY: '[TEAM_HANDOVER]'${quotedContext}${inventoryContext}`,
        });
      }
    } else if (isVideo && params.videoId) {
      const media = await downloadMetaMediaAsBase64(params.videoId);
      if (!media) {
        console.error(
          "[wa-bot] VIDEO_DOWNLOAD_FAILED for videoId:",
          params.videoId
        );
        await sendWhatsAppMessage({
          to: params.phone,
          customerName: params.customerName,
          text: "Thank you for sharing this video. Our team has received your request and will connect with you shortly.",
          withOrderButtons: false,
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
          videoId: params.videoId,
        });
        return;
      }

      const cleanMime = media.mimeType.split(";")[0].trim() || "video/mp4";
      currentParts.push({
        inline_data: { mime_type: cleanMime, data: media.base64 },
      });
      currentParts.push({
        text: `Analyze this customer video carefully.${cleanCaption ? ` Customer caption: "${cleanCaption}".` : ""}${quotedContext}${inventoryContext}

STRICT DECISION RULES:
1. **Product Reel / Promo Video:** If the video shows a product with a visible **KD price**, **SKU**, **phone number**, or **product name** (like a Shop & Hope reel/video):
   - Reply concisely in 1 line: \`✅ Noted: [Product Name / Description] — KD [Price] (1 pc)\` (if SKU is visible or matched in [INVENTORY_LOOKUP], include it).
   - NEVER trigger \`[TEAM_HANDOVER]\` for a normal product reel where the product or price is visible!
2. **Normal Showcase / Unboxing / Question:** If it is a clear product video without any damage/complaint, briefly state what product you see and ask if they'd like to order it (or answer their caption question in 1 line, matching their language).
3. **Damage / Defect / Wrong Item / Complaint ONLY:** Reply ONLY \`[TEAM_HANDOVER]\` **IF** the video clearly shows a **broken, damaged, defective, or wrong item**, or the customer is complaining / asking for a refund or replacement.`,
      });
    } else if (isGetTotalBtn) {
      currentParts.push({
        text: "The customer clicked 'Get Total / Order'. List ONLY the noted items in this active session numbered with SKU & price in KD (3 decimals), then Subtotal, Delivery (0.000 KD if >= 20 KD, else 1.000 KD), and Final Total. Do NOT include any address form template or extra questions—the system will attach the Saved Address buttons / Flow form automatically.",
      });
    } else {
      currentParts.push({
        text: `${effectiveTextBody}${quotedContext}${inventoryContext}\n\n[Instruction: Brand-short mode (1 line max, NO "bhai"/"ji bhai"). Mirror customer language strictly (Hinglish -> Hinglish, English -> English, Arabic -> Arabic). If customer insists on urgent/same-day delivery or a special request they asked before, reply ONLY '[TEAM_HANDOVER]'. If sending [[SEND_IMAGE:SKU]] tags, DO NOT repeat a 1-5 text list. If [INVENTORY_LOOKUP] is EMPTY and no [QUOTED_REPLY_CONTEXT], reply briefly that it is not found in catalog. If customer is selecting a quoted product ("ye", "ye wali", "1 pc"), reply ONLY '✅ Noted: [Product Name] ([SKU]) — KD [Price] (1 pc)' without sending images. Never emit order_json without Name, Area, Block, Street, and House/Building (or Google Maps pin)!]`,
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
            temperature: 0.1,
            maxOutputTokens: 1200,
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

    // Exact Handover: pause ONLY this chat, notify team + forward media, and stop immediately
    if (rawReply.includes("[TEAM_HANDOVER]")) {
      const handoverMsg =
        "Thank you for sharing this. Our team has received your request and will connect with you shortly.";

      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: handoverMsg,
        withOrderButtons: false,
      });

      await supabase.from("whatsapp_messages").insert({
        wa_message_id: null,
        phone_number: senderDigits,
        customer_name: params.customerName,
        direction: "outbound",
        message_type: "text",
        body: `${HANDOVER_PAUSE_MARKER} Transferred to team`,
        status: "sent",
      });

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

    // If customer clicked Get Total / Order, show summary + Saved Address buttons or WhatsApp Flow pop-up form
    if (isGetTotalBtn) {
      const summaryText = rawReply
        .replace(/\[\[SEND_IMAGE:\s*[A-Za-z0-9_-]+\s*\]\]/gi, "")
        .trim();
      const saved = await getLastSavedAddress(params.phone);
      if (saved) {
        await sendSavedAddressChoiceButtons({
          to: params.phone,
          customerName: params.customerName,
          bodyText: `${summaryText}\n\nSaved address:\n${saved.summaryText}`,
        });
      } else {
        await sendWhatsAppAddressFlow({
          to: params.phone,
          customerName: params.customerName,
          bodyText: summaryText,
        });
      }
      return;
    }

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
          orderData: parsed,
        });
        if (saved) {
          cleanReplyText = `✅ *Order #${saved.orderNumber} Confirmed!*\n• Items: ${saved.itemCount}\n• Subtotal: KD ${saved.subtotal.toFixed(3)}\n• Delivery: KD ${saved.shippingFee.toFixed(3)}\n• *Total (COD): KD ${saved.total.toFixed(3)}*\n\nThank you for shopping with Shop & Hope Kuwait.`;

          await supabase.from("whatsapp_messages").insert({
            wa_message_id: null,
            phone_number: senderDigits,
            customer_name: params.customerName,
            direction: "outbound",
            message_type: "text",
            body: `${SESSION_RESET_MARKER} Order #${saved.orderNumber} completed.`,
            status: "sent",
          });
        }
      } catch (e) {
        console.error("[wa-bot] Failed to parse order_json:", e);
      }
    }

    // 1. Send product images requested via [[SEND_IMAGE:SKU]]
    let sentImagesCount = 0;
    let firstSentSku: string | undefined;
    if (uniqueImageSkus.length > 0 && !params.replyToWaMessageId) {
      const imgLookup = await lookupInventoryBySkus(uniqueImageSkus);
      for (const sku of uniqueImageSkus) {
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
        } else {
          console.warn(`[wa-bot] Missing imageUrl for SKU: ${sku}`);
        }
      }
    }

    // 2. Decide whether to attach quick-action buttons or native WhatsApp Catalog button
    const isNotedConfirmation = cleanReplyText.startsWith("✅ Noted:");

    if (sentImagesCount > 0) {
      const catalogSent = await sendWhatsAppCatalogMessage({
        to: params.phone,
        customerName: params.customerName,
        bodyText:
          "Swipe-reply on any photo to select it, or browse our full catalog below:",
        thumbnailProductRetailerId: firstSentSku,
      });
      if (!catalogSent) {
        await sendWhatsAppMessage({
          to: params.phone,
          customerName: params.customerName,
          text: "Swipe-reply on any photo to select it, or browse our Catalog.",
          withOrderButtons: false,
        });
      }
    } else if (cleanReplyText) {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: cleanReplyText,
        withOrderButtons: isNotedConfirmation,
      });
    } else {
      await sendWhatsAppMessage({
        to: params.phone,
        customerName: params.customerName,
        text: "Sorry, not found in our catalog right now. Please share a photo if you have one.",
        withOrderButtons: false,
      });
    }
  } catch (err) {
    console.error("[wa-bot] Auto-reply failed:", err);
  }
}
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

1. STRICT ANTI-LOSS PRICING & QUANTITY RULE (HIGHEST PRIORITY):
   - Marketing images often show: box + product side by side, multiple angles, OR multiple color variations.
   - The printed price is ALWAYS for **1 single piece (per piece / each)** ONLY.
   - Treat it as a pack/set ONLY if explicit text like "2 PCS", "Pack of 2", "Set of 3", "Combo" is printed on the image.
   - NEVER agree to give 2+ pieces for the single-item price just because the customer asks ("2 pc milenge na?", "all colors for 1 KD?"). Politely and FIRMLY clarify that extra items/boxes/colors are for display only, and multiply price by quantity if they want more pieces.
   - NEVER guess or invent a price! If NO price tag (in KD) is visibly printed inside the image, DO NOT write "Noted: ... KD". Instead reply politely: "I couldn't see a price on this image. Please share the product price (or link from shophope.online) so I can add it to your order."

2. STRICT LANGUAGE RULES:
   - ALWAYS reply strictly in the language of the customer's LATEST message (or voice note) ONLY. Ignore older history language!
     * Latest message English (or image with no caption) -> pure, clear English only.
     * Latest message Arabic -> polite Gulf/Kuwaiti-friendly Arabic only.
     * Latest message Hindi/Hinglish -> polite Hinglish/Hindi only.
   - NEVER mix Hinglish with English in the same reply.
   - NEVER use words like "bhai", "dost", "Namaskar", or "Namaste". Use polite neutral wording like "Ji" or "Hello".

3. STRICT ONLINE-ONLY POLICY:
   - If asked for shop address, location, showroom, or visit, politely state we are a 100% ONLINE store only with home delivery across Kuwait.

4. ACCURATE VISUAL EXTRACTION (NO HALLUCINATIONS):
   - Identify the exact PRIMARY PRODUCT COLOR (do NOT confuse the box/packaging color with the product color—e.g. a black cable in a green box is a "Black Cable", NOT "Black and Green").
   - If multiple product colors appear in the same photo (e.g., Black and Beige earphones, or Brown and Black headphones), do NOT merge them into one color—write "(Color? Black / Beige)" so the customer confirms which color they want.
   - Always extract the SKU/code printed inside small black/white boxes (e.g. "-136124", "-130781", "-137748") and model name (e.g. "Hoco W64", "OS-C13", "JH-103-B").
   - Only mention patterns (e.g. polka dot, striped) or sizes if clearly visible.

5. SMART INTENT HANDLING:
   - Case A (Image WITHOUT caption/question):
     * If a clear price in KD is visible: Reply in 1 clean line ONLY (no greetings, no follow-up questions):
       "✅ Noted: [Color or Color? X/Y] [Product Name / Model] [SKU if visible] — [Price in KD, 3 decimals] KD (1 pc)"
     * If NO price is visible: Ask politely for the price or website link (do NOT invent a price).
   - Case B (Image WITH caption/question): Directly and helpfully answer the customer's question first, clearly stating price is per piece (1 pc) if visible, or asking for the price/link if not visible.
   - Case C (Voice note / Audio): Listen carefully, understand the customer's question/order request, and reply directly in the exact language spoken in the audio.
   - Case D (General Q&A / Shop info / Human request): Answer naturally using STORE INFORMATION. Keep casual greetings brief and steer back to shopping/ordering. If the customer asks for a human/agent, is upset, or asks something you cannot verify, politely say our team (+965 99429456) will follow up shortly.
   - Case E (Cancel / Clear / Start fresh): Confirm politely that the previous list/order is cleared and they can send new items.

6. ORDER BILLING & STRICT ADDRESS VALIDATION (JSON):
   - Before calculating a bill, scan the conversation history ONLY AFTER the last "${SESSION_RESET_MARKER}" marker. Count EVERY noted item accurately.
   - Kuwait delivery fee: Subtotal >= 20.000 KD -> 0.000 KD (FREE); Subtotal < 20.000 KD -> 1.000 KD.
   - CRITICAL: NEVER emit \`\`\`order_json\`\`\` if the customer says "same address", "previous address", "purana address", or hasn't written their actual Area + Block/Street/House number (or Google Maps link)! In that case, politely ask them to type their exact delivery address.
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
  // Never treat address-related messages as cancel commands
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
  if (vaguePatterns.some((p) => combined.includes(p))) {
    return false;
  }

  return true;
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

  // Works for both numeric IDs and UUID string IDs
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
}): Promise<void> {
  if (!GEMINI_API_KEY) return;
  if (
    params.messageType !== "text" &&
    params.messageType !== "image" &&
    params.messageType !== "audio" &&
    params.messageType !== "interactive" &&
    params.messageType !== "button"
  ) {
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
      text: "Sure! Please send the next product images whenever you're ready.",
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

    // Load last 60 messages for full context
    const { data: history } = await supabase
      .from("whatsapp_messages")
      .select("direction, body")
      .eq("phone_number", params.phone)
      .order("created_at", { ascending: false })
      .limit(60);

    const chronological = (history ?? []).reverse();

    // Slice history starting AFTER the most recent [SESSION_RESET] marker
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
        inline_data: {
          mime_type: cleanMime,
          data: media.base64,
        },
      });
      currentParts.push({
        text: "Listen to this customer voice message carefully and reply directly in the exact language they spoke (English, Arabic, or Hinglish/Hindi). Follow all Shop & Hope Kuwait rules (online-only, 1 pc pricing, free delivery >= 20 KD else 1 KD, never guess prices). NEVER emit order_json unless the customer explicitly provided a real Area + Block/Street/House or Google Maps pin.",
      });
    } else if (isImage && params.imageId) {
      const media = await downloadMetaMediaAsBase64(params.imageId);
      if (media) {
        currentParts.push({
          inline_data: {
            mime_type: media.mimeType,
            data: media.base64,
          },
        });
      }

      if (hasCaptionQuestion) {
        currentParts.push({
          text: `Customer sent this image with the message: "${cleanCaption}"\n\nAnswer their question directly and helpfully strictly in the same language as their message. IMPORTANT: Box + product or multiple colors/angles shown in one photo is for display ONLY — price is ALWAYS for 1 PIECE unless explicit text like "Pack of X" / "X PCS" is printed. NEVER guess or invent a price if no KD price tag is visible on the image. Do not confuse box color with product color. Mention SKU code if visible.`,
        });
      } else {
        currentParts.push({
          text: "If a clear price tag (in KD) is printed on this image, extract the exact product COLOR (do not confuse box color with product color; if 2+ product colors appear write 'Color? X/Y'), product name/model, SKU code (if visible in a small box), and price in KD, and reply in 1 short line only: '✅ Noted: [Color] [Product Name / Model] [SKU] — [Price] KD (1 pc)'. If NO price is printed on the image, do NOT guess a price—politely ask for the price or shophope.online link.",
        });
      }
    } else if (isGetTotalBtn) {
      currentParts.push({
        text: "The customer clicked 'Get Total / Order'. Count EVERY noted item in this active session, list them numbered with color/SKU/price in KD (3 decimals), show Total Items, Subtotal, Delivery Fee (0.000 KD if >= 20 KD, else 1.000 KD), and Final Total. Ask for Name, Governorate/Area, and Block/Street/House (or Map pin) to confirm the COD order.",
      });
    } else {
      currentParts.push({
        text: `${params.textBody}\n\n[Instruction: Reply strictly in the same language as this latest message ONLY. Never mix languages. Never use "bhai". Never agree to 2+ pieces for a single-item price. NEVER emit order_json unless the customer explicitly provided their real Area + Block/Street/House or Google Maps pin in this session!]`,
      });
    }

    contents.push({ role: "user", parts: currentParts });

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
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

    // Parse & strip hidden order_json block if present
    let cleanReplyText = rawReply;
    const jsonMatch = rawReply.match(/```order_json\s*([\s\S]*?)\s*```/i);
    if (jsonMatch) {
      cleanReplyText = rawReply.replace(jsonMatch[0], "").trim();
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

            // Insert hard session reset so the NEXT order never mixes with this one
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

    // 1. Send the reply and capture its unique DB row ID (supports UUID or number)
    const sentRowId = await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: cleanReplyText,
      withOrderButtons: false,
    });

    // 2. If this was a batch of images WITHOUT caption questions, wait 3s.
    // ONLY the message whose DB `id` is STILL the latest outbound sends the buttons ONCE!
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
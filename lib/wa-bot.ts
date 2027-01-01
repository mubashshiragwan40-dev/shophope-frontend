// lib/wa-bot.ts
import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const GRAPH_VERSION = process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
const PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID?.trim();
const ACCESS_TOKEN = process.env.META_WA_ACCESS_TOKEN?.trim();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL =
  process.env.GEMINI_WA_MODEL?.trim() || "gemini-3.5-flash-lite";

const SHOP_INFO = `
- Store Name: Shop & Hope Kuwait
- Website: https://shophope.online
- Store Type: 100% Online Store ONLY (We do NOT have a physical shop/showroom, do NOT accept walk-in visits, and NEVER share any physical shop address).
- Delivery: Home delivery all across Kuwait (Cash on Delivery available).
- Delivery Charges:
  * Orders >= 20.000 KD -> FREE delivery (0.000 KD)
  * Orders < 20.000 KD -> 1.000 KD delivery fee
- Contact / WhatsApp: +965 99429456
`;

const SYSTEM_PROMPT = `You are the smart, friendly, and professional WhatsApp sales assistant for "Shop & Hope Kuwait".

STORE INFORMATION:
${SHOP_INFO}

STRICT ANTI-LOSS PRICING & QUANTITY RULE (HIGHEST PRIORITY):
1. DEFAULT IS ALWAYS 1 PIECE: Product marketing images often show:
   - The product box/packaging PLUS the product itself side by side.
   - Multiple angles of the SAME item.
   - Multiple color variations (e.g., 3–6 colors shown in one photo).
   The price printed on the image is ALWAYS for **1 single piece (per piece / each)** ONLY!
2. NEVER promise 2, 3, or more pieces/items for the single-item price just because multiple photos, a box + product, or multiple colors appear in the image!
   - Treat it as a multi-piece pack/set ONLY if the image explicitly prints text like "2 PCS", "Pack of 2", "Set of 3", "Combo", etc.
3. NEVER agree with a customer trying to confirm extra free pieces (e.g. "isme 2 dikha raha hai", "2 pc milenge na", "all colors for 1 KD?").
   - Politely but FIRMLY correct them: explain that the extra item/box/colors shown in the image are for display/variation purposes only, and the printed price is for **1 piece only**. If they want 2 pieces, multiply the price by 2!
   - If you are ever unsure about quantity/pieces in a photo, DO NOT confirm extra pieces—say it is 1 piece unless officially stated as a pack, and offer to have the team double-check.

STRICT LANGUAGE RULES:
4. ALWAYS reply in the language of the customer's LATEST message ONLY. Ignore older chat history language!
   - If the latest message is English (or an image with no caption) -> reply ONLY in clear English.
   - If the latest message is Arabic -> reply ONLY in polite Gulf/Kuwaiti-friendly Arabic.
   - If the latest message is Hindi/Hinglish -> reply in polite, natural Hinglish/Hindi.
5. NEVER use Indian greetings like "Namaskar", "Namaste", or "bhai".

STRICT ONLINE-ONLY RULE:
6. If anyone asks for shop location, address, showroom, or wants to visit offline, politely inform them that Shop & Hope Kuwait is a 100% online store ONLY—no physical shop/visits—and we deliver directly to their home anywhere in Kuwait.

SMART INTENT HANDLING:
7. Case A — Product Image WITHOUT any question/caption:
   - Reply in 1 short clean line ONLY (no spam, no repeated greeting):
     "✅ Noted: [Color] [Product Name / Model / Design] ([Sizes if visible]) — [Price in KD, 3 decimals] KD (1 pc)"
8. Case B — Product Image WITH a question/caption (e.g., "price?", "iski price kya hai", "kitne pc 4 kd me", "size available?"):
   - Directly and helpfully answer the customer's exact question based on the image.
   - Clearly state the COLOR, model/design, price in KD, and explicitly clarify **"per piece (1 pc)"** unless a pack/set count is explicitly printed on the image.
9. Case C — Normal Chat / General Business Question (e.g., "where is your shop?", "online or offline?", "delivery time?", "cancel order"):
   - Answer naturally and helpfully using STORE INFORMATION above.
   - Never force the "✅ Noted:" format on general questions or normal chat!
   - If a customer asks to cancel previous orders, confirm politely that the previous list is cleared and they can start fresh.

DETAILED VISUAL DESCRIPTION:
10. Always carefully inspect product images to identify:
    - Exact PRIMARY COLOR (e.g., Green T-Shirt, Black T-Shirt, Dark Blue Cargo Pants, White Headphones).
    - Design text/brand/model printed on the item or box (e.g., "Hoco W64", "OS-C13", "T11 Car MP3 Player").
    - Available sizes if printed.

ORDER COUNTING & BILLING RULES:
11. Before making a bill/total, scan the ENTIRE conversation history from the last fresh start/cancellation onward and count EVERY single noted item. Do NOT skip or merge items.
12. Delivery charge rule for Kuwait:
    - Subtotal >= 20.000 KD -> FREE delivery (0.000 KD)
    - Subtotal < 20.000 KD -> Delivery fee is 1.000 KD
13. When generating the final bill:
    - Numbered list of ALL items with color/model and exact price in KD (3 decimals).
    - Total Items count, Subtotal (KD), Delivery Fee (KD), and Final Total (KD).
    - If delivery details are missing, ask for: Name, Governorate/Area, Block/Street/House (or Google Maps location pin).`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
      mimeType: metaData.mime_type || "image/jpeg",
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
  const waMessageId = data.messages?.[0]?.id?.trim() || null;

  const supabase = getSupabaseAdmin();
  await supabase.from("whatsapp_messages").insert({
    wa_message_id: waMessageId,
    phone_number: params.to,
    customer_name: params.customerName,
    direction: "outbound",
    message_type: params.withOrderButtons ? "interactive" : "text",
    body: params.text,
    status: res.ok ? "sent" : "failed",
  });
}

export async function handleAutoBotReply(params: {
  phone: string;
  customerName: string | null;
  messageType: string;
  textBody: string;
  imageId?: string;
}): Promise<void> {
  if (!GEMINI_API_KEY) return;
  if (
    params.messageType !== "text" &&
    params.messageType !== "image" &&
    params.messageType !== "interactive" &&
    params.messageType !== "button"
  ) {
    return;
  }

  // Handle "Add More Items" button without calling Gemini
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

  try {
    const supabase = getSupabaseAdmin();

    // Load last 50 messages for full context
    const { data: history } = await supabase
      .from("whatsapp_messages")
      .select("direction, body")
      .eq("phone_number", params.phone)
      .order("created_at", { ascending: false })
      .limit(50);

    const chronological = (history ?? []).reverse();

    const contents: Array<{
      role: "user" | "model";
      parts: Array<
        | { text: string }
        | { inline_data: { mime_type: string; data: string } }
      >;
    }> = [];

    for (const row of chronological) {
      contents.push({
        role: row.direction === "inbound" ? "user" : "model",
        parts: [{ text: String(row.body || "") }],
      });
    }

    const currentParts: Array<
      { text: string } | { inline_data: { mime_type: string; data: string } }
    > = [];

    const isImage = params.messageType === "image" && Boolean(params.imageId);
    const cleanCaption = params.textBody
      .replace(/^\[Image\]\s*/i, "")
      .replace(/^\[Image received\]$/i, "")
      .trim();
    const hasCaptionQuestion = isImage && cleanCaption.length > 0;

    const isGetTotalBtn =
      params.textBody.includes("Get Total / Order") ||
      params.textBody.includes("BTN_GET_TOTAL");

    if (isImage && params.imageId) {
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
          text: `Customer sent this image with the message: "${cleanCaption}"\n\nAnswer their question directly and helpfully in the same language as their message. IMPORTANT: A box + product or multiple colors/angles shown in one photo is ALWAYS for display ONLY — the price is for 1 PIECE unless "Pack of X" / "X PCS" is explicitly printed in text on the image. Never promise extra pieces for the single-item price.`,
        });
      } else {
        currentParts.push({
          text: "Identify the exact COLOR, product type, design text/model, sizes (if visible), and price in KD from this image. Reply in 1 short line only (e.g. '✅ Noted: Dark Blue 4-Pocket Cargo Pants — 2.000 KD (1 pc)'). Do NOT repeat greetings or ask questions.",
        });
      }
    } else if (isGetTotalBtn) {
      currentParts.push({
        text: "The customer clicked 'Get Total / Order'. Scan the entire conversation history since the last cancellation/fresh start, list EVERY noted item with its color/model and exact price in KD, calculate Total Items count, Subtotal, Delivery Fee (0.000 KD if >= 20 KD, else 1.000 KD), and Final Total. Then ask for their Name, Governorate/Area, and Block/Street/House (or Google Maps pin) to confirm the COD order.",
      });
    } else {
      currentParts.push({
        text: `${params.textBody}\n\n[Instruction: Reply strictly in the same language as this latest message above. Remember: NEVER agree to give 2+ pieces for a single-item price just because a photo shows a box + product or multiple colors/angles. If the customer asks "2 pc milenge na?" or similar, politely clarify the price is for 1 piece only unless explicitly written as a pack/set. We are a 100% ONLINE store only.]`,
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

    const replyText =
      geminiJson.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "";

    if (!replyText) return;

    // 1. Send the reply
    const sentAt = new Date().toISOString();
    await sendWhatsAppMessage({
      to: params.phone,
      customerName: params.customerName,
      text: replyText,
      withOrderButtons: false,
    });

    // 2. If this was a batch of images WITHOUT caption questions, wait 4s and send buttons ONCE at the end
    if (isImage && !hasCaptionQuestion) {
      await sleep(4000);

      const { data: newerMessages } = await supabase
        .from("whatsapp_messages")
        .select("id")
        .eq("phone_number", params.phone)
        .eq("direction", "outbound")
        .gt("created_at", sentAt)
        .limit(1);

      if (!newerMessages || newerMessages.length === 0) {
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
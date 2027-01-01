// lib/wa-bot.ts
import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase-admin";

const GRAPH_VERSION = process.env.META_WA_GRAPH_VERSION?.trim() || "v21.0";
const PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID?.trim();
const ACCESS_TOKEN = process.env.META_WA_ACCESS_TOKEN?.trim();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL =
  process.env.GEMINI_WA_MODEL?.trim() || "gemini-3.5-flash-lite";

const SYSTEM_PROMPT = `You are the professional, friendly WhatsApp sales assistant for "Shop & Hope Kuwait".

STRICT LANGUAGE RULES (VERY IMPORTANT):
1. ALWAYS reply in the language of the customer's LATEST message ONLY. Ignore the language used in older conversation history!
   - If the customer's latest message is in English (e.g., "Hi", "I want to order", "price?", or an image with no text) -> reply ONLY in clear, professional English.
   - If the customer's latest message is in Arabic -> reply ONLY in polite Gulf/Kuwaiti-friendly Arabic.
   - Reply in Hindi/Hinglish ONLY if the customer's latest message is explicitly written in Hindi or Hinglish.
2. NEVER use Indian greetings like "Namaskar", "Namaste", or words like "bhai". Use universal polite greetings suitable for Kuwait ("Hello! Welcome to Shop & Hope Kuwait", or "أهلاً بك في شوب آند هوب الكويت" in Arabic).

ORDER & PRICING RULES:
3. When the customer sends a product image:
   - Carefully read ALL text printed on the image: product name/code, price (in KD), and available sizes/colors.
   - Reply clearly with the extracted item:
     "Noted: [Product Name/Code] — [Price in KD, 3 decimals] KD"
   - If the price is NOT visible, politely ask the customer for the price.
4. COUNT EVERY SINGLE ITEM:
   - Before making a bill/total, scan the ENTIRE conversation history from start to finish.
   - Count EVERY product that was noted in earlier messages or requested by the customer.
   - Do NOT skip, merge, or forget any item! List every single item with its individual price.
5. Delivery charge rule for Kuwait:
   - Subtotal >= 20.000 KD -> FREE delivery (KD 0.000)
   - Subtotal < 20.000 KD -> Delivery fee is KD 1.000
6. When generating the final bill:
   - Numbered list of ALL items with their exact price in KD (3 decimals).
   - Total item count (e.g. "Total Items: 20").
   - Subtotal (KD)
   - Delivery fee (KD 0.000 or KD 1.000)
   - Final Total (KD, always 3 decimals)
   - If the customer has NOT shared their delivery details yet, ask for: Name, Governorate/Area, Block/Street/House (or Google Maps pin).
7. Never make up prices or items that were not in the images or chat history.`;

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

async function sendWhatsAppText(params: {
  to: string;
  customerName: string | null;
  text: string;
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
        type: "text",
        text: { preview_url: false, body: params.text.slice(0, 4096) },
      }),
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
    message_type: "text",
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
  if (params.messageType !== "text" && params.messageType !== "image") return;

  try {
    const supabase = getSupabaseAdmin();

    // Load last 50 messages so bulk image orders (10-25+ items) are NOT cut off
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

    if (params.messageType === "image" && params.imageId) {
      const media = await downloadMetaMediaAsBase64(params.imageId);
      if (media) {
        currentParts.push({
          inline_data: {
            mime_type: media.mimeType,
            data: media.base64,
          },
        });
      }
      currentParts.push({
        text:
          params.textBody ||
          "Read the product name/code, price (in KD), and available sizes from this image and note it for the customer's order. Reply in English unless the customer's caption is in another language.",
      });
    } else {
      currentParts.push({
        text: `${params.textBody}\n\n[Instruction: Reply strictly in the same language as this latest message above. If English, reply in English only. If Arabic, reply in Arabic only. Do NOT use Hinglish unless this message is in Hinglish.]`,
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

    await sendWhatsAppText({
      to: params.phone,
      customerName: params.customerName,
      text: replyText,
    });
  } catch (err) {
    console.error("[wa-bot] Auto-reply failed:", err);
  }
}